import crypto from 'node:crypto';
import { createClient } from 'redis';

export const BALL_EVENTS_CHANNEL = 'krikbuzz:events:ball';
export const CHAT_EVENTS_CHANNEL = 'krikbuzz:events:chat';
export const COMMENTARY_EVENTS_CHANNEL = 'krikbuzz:events:commentary';
export const SUMMARY_EVENTS_CHANNEL = 'krikbuzz:events:innings_summary';
export const WICKET_EVENTS_CHANNEL = 'krikbuzz:events:wicket';
export const DEFAULT_LEADER_LEASE_MS = 10_000;
const MAX_RECONNECT_DELAY_MS = 5000;
const MAX_SEEN_EVENT_IDS = 5000;
const MAX_SEEN_DELIVERY_KEYS = 5000;

const RENEW_LEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_LEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

function redactRedisUrl(text) {
  if (typeof text !== 'string') return '';
  return text.replace(
    /(rediss?:\/\/)([^:@\s]*):([^@\s]+)@/gi,
    '$1***:***@'
  );
}

function logEvent(level, event, details = {}) {
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...details,
  };
  const output = JSON.stringify(payload);
  if (level === 'error') {
    console.error(output);
  } else {
    console.log(output);
  }
}

function serializeBall(ballDoc) {
  const plain =
    typeof ballDoc?.toJSON === 'function' ? ballDoc.toJSON() : { ...ballDoc };
  delete plain.__v;
  return plain;
}

function isValidBallEnvelope(envelope) {
  return Boolean(
    envelope &&
      typeof envelope === 'object' &&
      envelope.type === 'ball' &&
      typeof envelope.eventId === 'string' &&
      typeof envelope.originInstanceId === 'string' &&
      typeof envelope.matchId === 'string' &&
      Number.isInteger(envelope.seq) &&
      envelope.ball &&
      typeof envelope.ball === 'object' &&
      envelope.ball.seq === envelope.seq
  );
}

function isValidChatEnvelope(envelope) {
  return Boolean(
    envelope &&
      typeof envelope === 'object' &&
      envelope.type === 'chat' &&
      typeof envelope.eventId === 'string' &&
      typeof envelope.originInstanceId === 'string' &&
      typeof envelope.matchId === 'string' &&
      envelope.chat &&
      typeof envelope.chat === 'object' &&
      typeof envelope.chat.id === 'string' &&
      envelope.chat.id.length > 0 &&
      typeof envelope.chat.text === 'string' &&
      envelope.chat.text.length > 0 &&
      envelope.chat.moderationStatus === 'visible' &&
      envelope.chat.user &&
      typeof envelope.chat.user === 'object' &&
      typeof envelope.chat.user.id === 'string' &&
      typeof envelope.chat.user.name === 'string'
  );
}

function isValidCommentaryEnvelope(envelope) {
  return Boolean(
    envelope &&
      typeof envelope === 'object' &&
      envelope.type === 'commentary' &&
      typeof envelope.eventId === 'string' &&
      typeof envelope.originInstanceId === 'string' &&
      typeof envelope.matchId === 'string' &&
      Number.isInteger(envelope.seq) &&
      envelope.seq >= 1 &&
      typeof envelope.commentary === 'string' &&
      envelope.commentary.trim().length > 0
  );
}

function isValidInningsSummaryEnvelope(envelope) {
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.type !== 'innings_summary' ||
    typeof envelope.eventId !== 'string' ||
    typeof envelope.originInstanceId !== 'string' ||
    typeof envelope.matchId !== 'string' ||
    !envelope.summary ||
    typeof envelope.summary !== 'object'
  ) {
    return false;
  }
  const s = envelope.summary;
  if (
    !Number.isInteger(s.cycleStartSeq) ||
    s.cycleStartSeq < 0 ||
    !Number.isInteger(s.innings) ||
    s.innings < 1 ||
    s.innings > 4 ||
    (s.status !== 'pending' && s.status !== 'completed' && s.status !== 'failed')
  ) {
    return false;
  }
  if (s.status === 'completed') {
    if (
      typeof s.overview !== 'string' ||
      !s.overview.trim() ||
      !Array.isArray(s.highlights) ||
      s.highlights.length !== 3 ||
      s.highlights.some((h) => typeof h !== 'string' || !h.trim())
    ) {
      return false;
    }
  }
  return true;
}

function inningsSummaryDeliveryKey(matchId, cycleStartSeq, innings, status) {
  return `summary:${matchId}:${cycleStartSeq}:${innings}:${status}`;
}

function isValidWicketEnvelope(envelope) {
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.type !== 'wicket' ||
    typeof envelope.eventId !== 'string' ||
    typeof envelope.originInstanceId !== 'string' ||
    typeof envelope.matchId !== 'string' ||
    !Number.isInteger(envelope.seq) ||
    envelope.seq < 1 ||
    !envelope.wicket ||
    typeof envelope.wicket !== 'object'
  ) {
    return false;
  }
  const n = envelope.wicket.notification;
  return Boolean(
    n &&
      typeof n === 'object' &&
      typeof n.title === 'string' &&
      n.title.trim() &&
      typeof n.body === 'string' &&
      n.body.trim()
  );
}

function wicketDeliveryKey(matchId, seq) {
  return `wicket:${matchId}:${seq}`;
}

function trackBounded(set, key, maxSize) {
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
  set.add(key);
}

function normalizeMatchId(rawMatchId) {
  return typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
}

function chatDeliveryKey(chatId) {
  return `chat:${chatId}`;
}

function commentaryDeliveryKey(matchId, seq) {
  return `commentary:${matchId}:${seq}`;
}

function leaderKey(matchId) {
  return `krikbuzz:sim:leader:${matchId}`;
}

export function createRedisHub(options = {}) {
  const redisUrl = (options.redisUrl ?? process.env.REDIS_URL)?.trim() || '';
  const instanceId =
    (options.instanceId ?? process.env.INSTANCE_ID)?.trim() ||
    crypto.randomUUID();
  const ballChannel = options.channel || options.ballChannel || BALL_EVENTS_CHANNEL;
  const chatChannel = options.chatChannel || CHAT_EVENTS_CHANNEL;
  const commentaryChannel = options.commentaryChannel || COMMENTARY_EVENTS_CHANNEL;
  const summaryChannel = options.summaryChannel || SUMMARY_EVENTS_CHANNEL;
  const wicketChannel = options.wicketChannel || WICKET_EVENTS_CHANNEL;
  const channels = [
    ballChannel,
    chatChannel,
    commentaryChannel,
    summaryChannel,
    wicketChannel,
  ];
  const leaseMs = options.leaseMs ?? DEFAULT_LEADER_LEASE_MS;
  const clientFactory = options.clientFactory ?? createClient;

  const seenEventIds = new Set();
  const seenDeliveryKeys = new Set();
  const heldLeases = new Set();

  let pubClient = null;
  let subClient = null;
  let pubReady = false;
  let subReady = false;
  let subscribed = false;
  let subscribing = false;
  let hasConnectedOnce = false;
  let closing = false;
  let ballMessageHandler = null;
  let chatMessageHandler = null;
  let commentaryMessageHandler = null;
  let summaryMessageHandler = null;
  let wicketMessageHandler = null;

  function trackEventId(eventId) {
    trackBounded(seenEventIds, eventId, MAX_SEEN_EVENT_IDS);
  }

  function trackDeliveryKey(key) {
    trackBounded(seenDeliveryKeys, key, MAX_SEEN_DELIVERY_KEYS);
  }

  function isConnected() {
    return Boolean(redisUrl && pubReady && subReady && subscribed && !closing);
  }

  function getStatus() {
    const configured = Boolean(redisUrl);
    const connected = isConnected();
    return {
      mode: configured ? 'redis' : 'single-instance',
      configured,
      connected,
      multiInstanceReady: configured && connected,
      instanceId,
    };
  }

  function setBallEventHandler(handler) {
    ballMessageHandler = typeof handler === 'function' ? handler : null;
  }

  function setChatEventHandler(handler) {
    chatMessageHandler = typeof handler === 'function' ? handler : null;
  }

  function setCommentaryEventHandler(handler) {
    commentaryMessageHandler = typeof handler === 'function' ? handler : null;
  }

  function setInningsSummaryEventHandler(handler) {
    summaryMessageHandler = typeof handler === 'function' ? handler : null;
  }

  function setWicketEventHandler(handler) {
    wicketMessageHandler = typeof handler === 'function' ? handler : null;
  }

  function parseAndDedupeEnvelope(rawMessage, targetChannel, validator, getDeliveryKey) {
    let envelope;
    try {
      envelope = JSON.parse(rawMessage);
    } catch {
      logEvent('error', 'redis_invalid_event_payload', {
        instanceId,
        channel: targetChannel,
        reason: 'invalid_json',
      });
      return null;
    }

    if (!validator(envelope)) {
      logEvent('error', 'redis_invalid_event_payload', {
        instanceId,
        channel: targetChannel,
        reason: 'schema_mismatch',
      });
      return null;
    }

    // Prevent origin-instance echo and duplicate delivery across retries/redeliveries.
    if (envelope.originInstanceId === instanceId) {
      return null;
    }
    if (seenEventIds.has(envelope.eventId)) {
      return null;
    }
    const deliveryKey = getDeliveryKey ? getDeliveryKey(envelope) : null;
    if (deliveryKey && seenDeliveryKeys.has(deliveryKey)) {
      return null;
    }

    trackEventId(envelope.eventId);
    if (deliveryKey) {
      trackDeliveryKey(deliveryKey);
    }
    return envelope;
  }

  function handleIncomingBallMessage(rawMessage) {
    if (closing || !ballMessageHandler) return;

    const envelope = parseAndDedupeEnvelope(
      rawMessage,
      ballChannel,
      isValidBallEnvelope
    );
    if (!envelope) return;

    try {
      ballMessageHandler(envelope.matchId, envelope.ball);
    } catch (error) {
      logEvent('error', 'redis_event_handler_failed', {
        instanceId,
        eventType: 'ball',
        matchId: envelope.matchId,
        seq: envelope.seq,
        name: error?.name,
        message: error?.message,
      });
    }
  }

  function handleIncomingChatMessage(rawMessage) {
    if (closing || !chatMessageHandler) return;

    const envelope = parseAndDedupeEnvelope(
      rawMessage,
      chatChannel,
      isValidChatEnvelope,
      (env) => chatDeliveryKey(env.chat.id)
    );
    if (!envelope) return;

    try {
      chatMessageHandler(envelope.matchId, envelope.chat);
    } catch (error) {
      logEvent('error', 'redis_event_handler_failed', {
        instanceId,
        eventType: 'chat',
        matchId: envelope.matchId,
        chatId: envelope.chat.id,
        name: error?.name,
        message: error?.message,
      });
    }
  }

  function handleIncomingCommentaryMessage(rawMessage) {
    if (closing || !commentaryMessageHandler) return;

    const envelope = parseAndDedupeEnvelope(
      rawMessage,
      commentaryChannel,
      isValidCommentaryEnvelope,
      (env) => commentaryDeliveryKey(env.matchId, env.seq)
    );
    if (!envelope) return;

    try {
      commentaryMessageHandler(envelope.matchId, envelope.seq, envelope.commentary);
    } catch (error) {
      logEvent('error', 'redis_event_handler_failed', {
        instanceId,
        eventType: 'commentary',
        matchId: envelope.matchId,
        seq: envelope.seq,
        name: error?.name,
        message: error?.message,
      });
    }
  }

  function handleIncomingInningsSummaryMessage(rawMessage) {
    if (closing || !summaryMessageHandler) return;

    const envelope = parseAndDedupeEnvelope(
      rawMessage,
      summaryChannel,
      isValidInningsSummaryEnvelope,
      (env) =>
        inningsSummaryDeliveryKey(
          env.matchId,
          env.summary.cycleStartSeq,
          env.summary.innings,
          env.summary.status
        )
    );
    if (!envelope) return;

    try {
      summaryMessageHandler(envelope.matchId, envelope.summary);
    } catch (error) {
      logEvent('error', 'redis_event_handler_failed', {
        instanceId,
        eventType: 'innings_summary',
        matchId: envelope.matchId,
        innings: envelope.summary.innings,
        cycleStartSeq: envelope.summary.cycleStartSeq,
        name: error?.name,
        message: error?.message,
      });
    }
  }

  function handleIncomingWicketMessage(rawMessage) {
    if (closing || !wicketMessageHandler) return;

    const envelope = parseAndDedupeEnvelope(
      rawMessage,
      wicketChannel,
      isValidWicketEnvelope,
      (env) => wicketDeliveryKey(env.matchId, env.seq)
    );
    if (!envelope) return;

    try {
      wicketMessageHandler(envelope.matchId, envelope.wicket);
    } catch (error) {
      logEvent('error', 'redis_event_handler_failed', {
        instanceId,
        eventType: 'wicket',
        matchId: envelope.matchId,
        seq: envelope.seq,
        name: error?.name,
        message: error?.message,
      });
    }
  }

  async function subscribeToEvents() {
    if (!subClient || closing || subscribed || subscribing) return;
    subscribing = true;
    try {
      await subClient.subscribe(ballChannel, (rawMessage) => {
        handleIncomingBallMessage(rawMessage);
      });
      await subClient.subscribe(chatChannel, (rawMessage) => {
        handleIncomingChatMessage(rawMessage);
      });
      await subClient.subscribe(commentaryChannel, (rawMessage) => {
        handleIncomingCommentaryMessage(rawMessage);
      });
      await subClient.subscribe(summaryChannel, (rawMessage) => {
        handleIncomingInningsSummaryMessage(rawMessage);
      });
      await subClient.subscribe(wicketChannel, (rawMessage) => {
        handleIncomingWicketMessage(rawMessage);
      });
      subscribed = true;
      logEvent('info', 'redis_subscribed', { instanceId, channels });
    } finally {
      subscribing = false;
    }
  }

  function attachClientListeners(client, role) {
    client.on('ready', () => {
      if (role === 'pub') pubReady = true;
      if (role === 'sub') subReady = true;
      logEvent('info', 'redis_client_ready', {
        instanceId,
        role,
        multiInstanceReady: isConnected(),
      });
    });

    client.on('end', () => {
      if (role === 'pub') pubReady = false;
      if (role === 'sub') {
        subReady = false;
        subscribed = false;
      }
      logEvent('info', 'redis_client_closed', {
        instanceId,
        role,
        multiInstanceReady: false,
      });
    });

    client.on('reconnecting', () => {
      if (role === 'pub') pubReady = false;
      if (role === 'sub') {
        subReady = false;
        subscribed = false;
      }
      logEvent('info', 'redis_reconnecting', {
        instanceId,
        role,
        multiInstanceReady: false,
      });
    });

    client.on('error', (error) => {
      logEvent('error', 'redis_error', {
        instanceId,
        role,
        name: error?.name,
        code: error?.code,
        message: redactRedisUrl(error?.message),
        multiInstanceReady: false,
      });
    });
  }

  async function connect() {
    if (!redisUrl) {
      logEvent('info', 'redis_disabled_single_instance', {
        instanceId,
        multiInstanceReady: false,
      });
      return getStatus();
    }

    const reconnectStrategy = (retries) => {
      if (closing) return false;
      return Math.min(MAX_RECONNECT_DELAY_MS, 250 * 2 ** Math.min(retries, 5));
    };

    pubClient = clientFactory({
      url: redisUrl,
      socket: {
        connectTimeout: options.connectTimeoutMs ?? 5000,
        reconnectStrategy,
      },
    });
    subClient = pubClient.duplicate();

    attachClientListeners(pubClient, 'pub');
    attachClientListeners(subClient, 'sub');

    // Re-subscribe cleanly when subClient reconnects after an outage.
    subClient.on('ready', () => {
      if (hasConnectedOnce && !subscribed && !closing) {
        void subscribeToEvents().catch((error) => {
          logEvent('error', 'redis_resubscribe_failed', {
            instanceId,
            channels,
            name: error?.name,
            message: redactRedisUrl(error?.message),
          });
        });
      }
    });

    const connectTimeoutMs = options.connectTimeoutMs ?? 5000;
    const connectWork = (async () => {
      await Promise.all([pubClient.connect(), subClient.connect()]);
      hasConnectedOnce = true;
      await subscribeToEvents();
    })();

    try {
      if (options.allowDisconnectedStart) {
        let timerId;
        const timeoutPromise = new Promise((_resolve, reject) => {
          timerId = setTimeout(() => {
            const err = new Error('Redis initial connect timed out');
            err.code = 'REDIS_CONNECT_TIMEOUT';
            reject(err);
          }, connectTimeoutMs);
        });
        try {
          await Promise.race([connectWork, timeoutPromise]);
        } finally {
          clearTimeout(timerId);
        }
        // Attach catch so background connect rejection cannot become unhandled.
        connectWork.catch(() => {});
      } else {
        await connectWork;
      }
    } catch (error) {
      logEvent('error', 'redis_initial_connect_failed', {
        instanceId,
        name: error?.name,
        code: error?.code,
        message: redactRedisUrl(error?.message),
        multiInstanceReady: false,
      });
      if (!options.allowDisconnectedStart) {
        throw error;
      }
    }

    return getStatus();
  }

  async function publishEnvelope({
    targetChannel,
    eventType,
    matchId,
    fields,
    deliveryKey = null,
    logDetails = {},
  }) {
    if (!redisUrl || closing) {
      return { published: false, reason: 'not_configured' };
    }

    if (!pubClient || !pubReady) {
      logEvent('error', 'redis_publish_skipped_disconnected', {
        instanceId,
        eventType,
        matchId,
        ...logDetails,
        multiInstanceReady: false,
      });
      return { published: false, reason: 'disconnected' };
    }

    if (deliveryKey && seenDeliveryKeys.has(deliveryKey)) {
      return { published: false, reason: 'duplicate' };
    }

    const eventId = crypto.randomUUID();
    const envelope = {
      eventId,
      originInstanceId: instanceId,
      type: eventType,
      matchId,
      ...fields,
      publishedAt: new Date().toISOString(),
    };

    trackEventId(eventId);
    if (deliveryKey) {
      trackDeliveryKey(deliveryKey);
    }

    try {
      await pubClient.publish(targetChannel, JSON.stringify(envelope));
      return { published: true, eventId };
    } catch (error) {
      if (deliveryKey) {
        seenDeliveryKeys.delete(deliveryKey);
      }
      logEvent('error', 'redis_publish_failed', {
        instanceId,
        eventType,
        matchId,
        ...logDetails,
        name: error?.name,
        code: error?.code,
        message: redactRedisUrl(error?.message),
      });
      return { published: false, reason: 'publish_error' };
    }
  }

  async function publishBallEvent(rawMatchId, ballDoc) {
    if (!ballDoc) {
      return { published: false, reason: 'invalid_payload' };
    }
    const matchId = normalizeMatchId(rawMatchId);
    const ball = serializeBall(ballDoc);
    return publishEnvelope({
      targetChannel: ballChannel,
      eventType: 'ball',
      matchId,
      fields: { seq: ball.seq, ball },
      logDetails: { seq: ball.seq },
    });
  }

  async function publishChatEvent(rawMatchId, chatPayload) {
    if (!chatPayload || typeof chatPayload !== 'object') {
      return { published: false, reason: 'invalid_payload' };
    }
    const matchId = normalizeMatchId(rawMatchId);
    // Defense-in-depth: never distribute rejected or unmoderated chat messages.
    if (chatPayload.moderationStatus !== 'visible') {
      logEvent('error', 'redis_chat_publish_blocked', {
        instanceId,
        matchId,
        chatId: chatPayload.id,
        reason: 'not_visible',
      });
      return { published: false, reason: 'unmoderated_or_rejected' };
    }
    if (!chatPayload.id || !chatPayload.text || !chatPayload.user?.id) {
      return { published: false, reason: 'invalid_payload' };
    }
    return publishEnvelope({
      targetChannel: chatChannel,
      eventType: 'chat',
      matchId,
      fields: { chat: chatPayload },
      deliveryKey: chatDeliveryKey(chatPayload.id),
      logDetails: { chatId: chatPayload.id },
    });
  }

  async function publishCommentaryEvent(rawMatchId, seq, commentary) {
    const matchId = normalizeMatchId(rawMatchId);
    if (
      !matchId ||
      !Number.isInteger(seq) ||
      seq < 1 ||
      typeof commentary !== 'string' ||
      !commentary.trim()
    ) {
      return { published: false, reason: 'invalid_payload' };
    }
    return publishEnvelope({
      targetChannel: commentaryChannel,
      eventType: 'commentary',
      matchId,
      fields: { seq, commentary },
      deliveryKey: commentaryDeliveryKey(matchId, seq),
      logDetails: { seq },
    });
  }

  async function publishInningsSummaryEvent(rawMatchId, summaryPayload) {
    const matchId = normalizeMatchId(rawMatchId);
    if (!matchId || !summaryPayload || typeof summaryPayload !== 'object') {
      return { published: false, reason: 'invalid_payload' };
    }
    const { cycleStartSeq, innings, status } = summaryPayload;
    if (
      !Number.isInteger(cycleStartSeq) ||
      !Number.isInteger(innings) ||
      (status !== 'pending' && status !== 'completed' && status !== 'failed')
    ) {
      return { published: false, reason: 'invalid_payload' };
    }
    return publishEnvelope({
      targetChannel: summaryChannel,
      eventType: 'innings_summary',
      matchId,
      fields: { summary: summaryPayload },
      deliveryKey: inningsSummaryDeliveryKey(matchId, cycleStartSeq, innings, status),
      logDetails: { cycleStartSeq, innings, status },
    });
  }

  async function publishWicketEvent(rawMatchId, wicketEvent) {
    const matchId = normalizeMatchId(rawMatchId);
    const seq = wicketEvent?.seq;
    if (
      !matchId ||
      !Number.isInteger(seq) ||
      seq < 1 ||
      !wicketEvent?.notification?.title ||
      !wicketEvent?.notification?.body
    ) {
      return { published: false, reason: 'invalid_payload' };
    }
    return publishEnvelope({
      targetChannel: wicketChannel,
      eventType: 'wicket',
      matchId,
      fields: { seq, wicket: wicketEvent },
      deliveryKey: wicketDeliveryKey(matchId, seq),
      logDetails: { seq },
    });
  }

  async function acquireOrRenewLeadership(rawMatchId) {
    if (!redisUrl) {
      return true;
    }

    if (!pubClient || !pubReady || closing) {
      logEvent('info', 'simulator_leader_paused_redis_unavailable', {
        instanceId,
        matchId: rawMatchId,
        multiInstanceReady: false,
      });
      return false;
    }

    const matchId =
      typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
    const key = leaderKey(matchId);

    try {
      if (heldLeases.has(matchId)) {
        const renewed = await pubClient.eval(RENEW_LEASE_SCRIPT, {
          keys: [key],
          arguments: [instanceId, String(leaseMs)],
        });
        if (Number(renewed) === 1) {
          return true;
        }
        heldLeases.delete(matchId);
      }

      const acquired = await pubClient.set(key, instanceId, {
        NX: true,
        PX: leaseMs,
      });
      if (acquired === 'OK') {
        heldLeases.add(matchId);
        logEvent('info', 'simulator_leader_acquired', {
          instanceId,
          matchId,
          leaseMs,
        });
        return true;
      }

      return false;
    } catch (error) {
      heldLeases.delete(matchId);
      logEvent('error', 'simulator_leader_check_failed', {
        instanceId,
        matchId,
        name: error?.name,
        message: redactRedisUrl(error?.message),
      });
      return false;
    }
  }

  async function releaseLeadership(rawMatchId) {
    const matchId =
      typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
    heldLeases.delete(matchId);

    if (!redisUrl || !pubClient || !pubReady) {
      return false;
    }

    try {
      const released = await pubClient.eval(RELEASE_LEASE_SCRIPT, {
        keys: [leaderKey(matchId)],
        arguments: [instanceId],
      });
      if (Number(released) === 1) {
        logEvent('info', 'simulator_leader_released', { instanceId, matchId });
        return true;
      }
      return false;
    } catch (error) {
      logEvent('error', 'simulator_leader_release_failed', {
        instanceId,
        matchId,
        name: error?.name,
        message: redactRedisUrl(error?.message),
      });
      return false;
    }
  }

  async function close() {
    if (closing) return;
    closing = true;
    ballMessageHandler = null;
    chatMessageHandler = null;
    commentaryMessageHandler = null;
    summaryMessageHandler = null;
    wicketMessageHandler = null;

    for (const matchId of Array.from(heldLeases)) {
      await releaseLeadership(matchId);
    }

    const shutdownTasks = [];
    if (subClient) {
      shutdownTasks.push(
        (async () => {
          try {
            if (subReady && subClient.isOpen) {
              if (subscribed) {
                for (const ch of channels) {
                  await subClient.unsubscribe(ch).catch(() => {});
                }
              }
              await subClient.quit().catch(() => subClient.destroy());
            } else {
              subClient.destroy();
            }
          } catch {
            subClient.destroy();
          }
        })()
      );
    }
    if (pubClient) {
      shutdownTasks.push(
        (async () => {
          try {
            if (pubReady && pubClient.isOpen) {
              await pubClient.quit().catch(() => pubClient.destroy());
            } else {
              pubClient.destroy();
            }
          } catch {
            pubClient.destroy();
          }
        })()
      );
    }

    await Promise.allSettled(shutdownTasks);
    pubReady = false;
    subReady = false;
    subscribed = false;
    seenEventIds.clear();
    seenDeliveryKeys.clear();
    logEvent('info', 'redis_hub_closed', { instanceId });
  }

  return {
    instanceId,
    isConfigured: () => Boolean(redisUrl),
    isConnected,
    getStatus,
    connect,
    setBallEventHandler,
    setChatEventHandler,
    setCommentaryEventHandler,
    setInningsSummaryEventHandler,
    setWicketEventHandler,
    publishBallEvent,
    publishChatEvent,
    publishCommentaryEvent,
    publishInningsSummaryEvent,
    publishWicketEvent,
    leaderCoordinator: {
      acquireOrRenew: acquireOrRenewLeadership,
      release: releaseLeadership,
    },
    close,
  };
}
