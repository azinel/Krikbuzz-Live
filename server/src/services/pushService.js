import * as webPush from 'web-push';
import Match from '../models/Match.js';
import PushSubscription from '../models/PushSubscription.js';
import WicketEvent from '../models/WicketEvent.js';
import { AppError } from '../utils/AppError.js';

const MAX_SENT_WICKET_KEYS = 5000;
const sentWicketKeys = new Set();

let customWebPushClient = null;
let configuredKeySignature = '';

export function setWebPushClient(client) {
  customWebPushClient = client || null;
}

export function resetPushCache() {
  sentWicketKeys.clear();
  configuredKeySignature = '';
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

function normalizeMatchId(rawId) {
  return typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
}

function trackSentKey(key) {
  if (sentWicketKeys.size >= MAX_SENT_WICKET_KEYS) {
    const oldest = sentWicketKeys.values().next().value;
    if (oldest !== undefined) {
      sentWicketKeys.delete(oldest);
    }
  }
  sentWicketKeys.add(key);
}

export function getVapidConfig() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject =
    (process.env.VAPID_SUBJECT || '').trim() || 'mailto:alerts@krikbuzz-live.local';
  const configured = Boolean(publicKey && privateKey);
  return { publicKey, privateKey, subject, configured };
}

export function getPublicVapidKeyResponse() {
  const { publicKey, configured } = getVapidConfig();
  return {
    enabled: configured,
    publicKey: configured ? publicKey : null,
  };
}

function getConfiguredWebPush(overrideClient) {
  if (overrideClient) return overrideClient;
  if (customWebPushClient) return customWebPushClient;

  const { publicKey, privateKey, subject, configured } = getVapidConfig();
  if (!configured) {
    return null;
  }

  const sig = `${subject}:${publicKey}`;
  if (configuredKeySignature !== sig) {
    webPush.setVapidDetails(subject, publicKey, privateKey);
    configuredKeySignature = sig;
  }
  return webPush;
}

function isValidEndpointUrl(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return false;
  if (endpoint.length > 2048) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol === 'https:') return true;
    return (
      url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function validateSubscriptionPayload(body) {
  const sub = body?.subscription ?? body;
  if (!sub || typeof sub !== 'object') {
    throw new AppError(400, 'Validation failed', [
      { field: 'subscription', message: 'Push subscription object is required' },
    ]);
  }

  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  if (!isValidEndpointUrl(endpoint)) {
    throw new AppError(400, 'Validation failed', [
      {
        field: 'endpoint',
        message: 'A valid HTTPS push endpoint URL is required',
      },
    ]);
  }

  const p256dh = typeof sub.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
  const auth = typeof sub.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
  if (!p256dh || p256dh.length > 512) {
    throw new AppError(400, 'Validation failed', [
      { field: 'keys.p256dh', message: 'Valid p256dh key is required' },
    ]);
  }
  if (!auth || auth.length > 256) {
    throw new AppError(400, 'Validation failed', [
      { field: 'keys.auth', message: 'Valid auth key is required' },
    ]);
  }

  let expirationTime = null;
  if (sub.expirationTime !== undefined && sub.expirationTime !== null) {
    const parsed = Number(sub.expirationTime);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new AppError(400, 'Validation failed', [
        { field: 'expirationTime', message: 'expirationTime must be null or a valid number' },
      ]);
    }
    expirationTime = parsed;
  }

  return {
    endpoint,
    keys: { p256dh, auth },
    expirationTime,
  };
}

function formatSubscription(doc) {
  return {
    id: doc._id.toString(),
    matchId: doc.matchId,
    endpoint: doc.endpoint,
    expirationTime: doc.expirationTime ?? null,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
  };
}

export async function getUserPushStatus(userId, rawMatchId) {
  const matchId = normalizeMatchId(rawMatchId);
  const match = await Match.findOne({ matchId }).select('_id matchId').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const subs = await PushSubscription.find({
    user: userId,
    matchId: match.matchId,
  })
    .select('_id matchId endpoint expirationTime createdAt')
    .sort({ createdAt: -1 })
    .lean();

  return {
    matchId: match.matchId,
    enabled: getVapidConfig().configured,
    subscribed: subs.length > 0,
    subscriptions: subs.map(formatSubscription),
  };
}

export async function registerPushSubscription({
  userId,
  matchId: rawMatchId,
  body,
  userAgent = '',
}) {
  const matchId = normalizeMatchId(rawMatchId);
  const match = await Match.findOne({ matchId }).select('_id matchId').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const payload = validateSubscriptionPayload(body);
  const safeUserAgent =
    typeof userAgent === 'string' ? userAgent.trim().slice(0, 300) : '';

  const existing = await PushSubscription.findOne({
    endpoint: payload.endpoint,
    matchId: match.matchId,
  });

  if (existing) {
    if (existing.user.toString() !== userId.toString()) {
      throw new AppError(
        409,
        'This push subscription is already registered to another account'
      );
    }
    existing.keys = payload.keys;
    existing.expirationTime = payload.expirationTime;
    if (safeUserAgent) {
      existing.userAgent = safeUserAgent;
    }
    await existing.save();
    return {
      created: false,
      subscription: formatSubscription(existing),
    };
  }

  try {
    const created = await PushSubscription.create({
      user: userId,
      matchId: match.matchId,
      endpoint: payload.endpoint,
      keys: payload.keys,
      expirationTime: payload.expirationTime,
      userAgent: safeUserAgent,
    });
    return {
      created: true,
      subscription: formatSubscription(created),
    };
  } catch (error) {
    if (error?.code === 11000) {
      const winner = await PushSubscription.findOne({
        endpoint: payload.endpoint,
        matchId: match.matchId,
      });
      if (winner && winner.user.toString() === userId.toString()) {
        return {
          created: false,
          subscription: formatSubscription(winner),
        };
      }
      throw new AppError(
        409,
        'This push subscription is already registered to another account'
      );
    }
    throw error;
  }
}

export async function removePushSubscription({
  userId,
  matchId: rawMatchId,
  endpoint: rawEndpoint,
}) {
  const matchId = normalizeMatchId(rawMatchId);
  const match = await Match.findOne({ matchId }).select('_id matchId').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const endpoint = typeof rawEndpoint === 'string' ? rawEndpoint.trim() : '';
  if (!endpoint) {
    throw new AppError(400, 'Validation failed', [
      { field: 'endpoint', message: 'endpoint is required' },
    ]);
  }

  // Strictly enforce ownership: a user can only delete their own subscription.
  const deleted = await PushSubscription.findOneAndDelete({
    user: userId,
    matchId: match.matchId,
    endpoint,
  });

  if (!deleted) {
    throw new AppError(404, 'Push subscription not found');
  }

  const remainingForEndpoint = await PushSubscription.countDocuments({
    user: userId,
    endpoint,
  });

  return {
    removed: true,
    matchId: match.matchId,
    remainingForEndpoint,
  };
}

export function buildWicketEvent(matchSnapshot, ballDoc) {
  if (!ballDoc?.wicket?.isWicket || !Number.isInteger(ballDoc.seq)) {
    return null;
  }
  const matchId = normalizeMatchId(matchSnapshot?.matchId);
  if (!matchId) return null;

  const sb = matchSnapshot?.scoreboard || {};
  const battingTeam = sb.battingTeam || matchSnapshot?.teams?.home?.shortName || '';
  const runs = sb.runs ?? 0;
  const wickets = sb.wickets ?? 0;
  const over = ballDoc.over ?? 0;
  const ball = ballDoc.ball ?? 1;
  const kind =
    typeof ballDoc.wicket?.kind === 'string' && ballDoc.wicket.kind !== 'none'
      ? ballDoc.wicket.kind.replace(/_/g, ' ')
      : '';
  const playerOut =
    typeof ballDoc.wicket?.playerOut === 'string'
      ? ballDoc.wicket.playerOut.trim()
      : '';

  const title = battingTeam
    ? `WICKET! ${battingTeam} ${runs}/${wickets}`
    : `WICKET! ${runs}/${wickets}`;

  const detail = playerOut
    ? `${playerOut}${kind ? ` (${kind})` : ''} at ${over}.${ball}.`
    : `Wicket fell${kind ? ` (${kind})` : ''} at ${over}.${ball}.`;

  return {
    matchId,
    seq: ballDoc.seq,
    innings: ballDoc.innings ?? 1,
    over,
    ball,
    notification: {
      title,
      body: detail,
      tag: `wicket-${matchId}-${ballDoc.seq}`,
      data: {
        matchId,
        seq: ballDoc.seq,
        url: `/#/matches/${encodeURIComponent(matchId)}`,
      },
    },
  };
}

export async function dispatchWicketNotifications(wicketEvent, options = {}) {
  const matchId = normalizeMatchId(wicketEvent?.matchId);
  const seq = wicketEvent?.seq;
  const notification = wicketEvent?.notification;

  if (!matchId || !Number.isInteger(seq) || seq < 1 || !notification) {
    return { dispatched: false, reason: 'invalid_event', sent: 0, removed: 0, failed: 0 };
  }

  const client = getConfiguredWebPush(options.webPushImpl);
  if (!client) {
    logEvent('info', 'push_dispatch_skipped_unconfigured', { matchId, seq });
    return { dispatched: false, reason: 'not_configured', sent: 0, removed: 0, failed: 0 };
  }

  const localKey = `${matchId}:${seq}`;
  if (sentWicketKeys.has(localKey)) {
    return { dispatched: false, reason: 'duplicate', sent: 0, removed: 0, failed: 0 };
  }

  // Cross-instance atomic claim in MongoDB prevents duplicate notifications
  // even when multiple backend instances receive the same wicket event.
  try {
    await WicketEvent.create({
      matchId,
      seq,
      claimedBy: options.instanceId || '',
    });
  } catch (error) {
    if (error?.code === 11000) {
      trackSentKey(localKey);
      return { dispatched: false, reason: 'duplicate', sent: 0, removed: 0, failed: 0 };
    }
    logEvent('error', 'push_wicket_claim_failed', {
      matchId,
      seq,
      name: error?.name,
      message: error?.message,
    });
    return { dispatched: false, reason: 'claim_error', sent: 0, removed: 0, failed: 0 };
  }

  trackSentKey(localKey);

  const subscriptions = await PushSubscription.find({ matchId }).lean();
  if (subscriptions.length === 0) {
    return { dispatched: true, sent: 0, removed: 0, failed: 0 };
  }

  const payloadJson = JSON.stringify(notification);
  let sent = 0;
  let removed = 0;
  let failed = 0;

  const results = await Promise.allSettled(
    subscriptions.map((sub) =>
      client.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.keys.p256dh,
            auth: sub.keys.auth,
          },
          expirationTime: sub.expirationTime ?? null,
        },
        payloadJson,
        { TTL: 60 }
      )
    )
  );

  for (let i = 0; i < results.length; i++) {
    const outcome = results[i];
    if (outcome.status === 'fulfilled') {
      sent += 1;
      continue;
    }

    const err = outcome.reason;
    const statusCode = err?.statusCode;
    if (statusCode === 404 || statusCode === 410) {
      await PushSubscription.deleteOne({ _id: subscriptions[i]._id }).catch(() => {});
      removed += 1;
      logEvent('info', 'push_subscription_expired_removed', {
        matchId,
        subscriptionId: subscriptions[i]._id.toString(),
        statusCode,
      });
    } else {
      failed += 1;
      logEvent('error', 'push_delivery_failed', {
        matchId,
        seq,
        subscriptionId: subscriptions[i]._id.toString(),
        statusCode: statusCode ?? null,
        name: err?.name,
      });
    }
  }

  logEvent('info', 'push_wicket_dispatched', {
    matchId,
    seq,
    subscribers: subscriptions.length,
    sent,
    removed,
    failed,
  });

  return { dispatched: true, sent, removed, failed };
}

export function queueWicketNotifications(wicketEvent, options = {}) {
  if (!wicketEvent) return;
  setImmediate(() => {
    void dispatchWicketNotifications(wicketEvent, options).catch((error) => {
      logEvent('error', 'push_wicket_unexpected_error', {
        matchId: wicketEvent?.matchId,
        seq: wicketEvent?.seq,
        name: error?.name,
        message: error?.message,
      });
    });
  });
}
