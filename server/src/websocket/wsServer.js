import http from 'node:http';
import mongoose from 'mongoose';
import { WebSocket, WebSocketServer } from 'ws';
import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import User from '../models/User.js';
import { formatUser, verifyAccessToken } from '../services/authService.js';
import { AppError } from '../utils/AppError.js';

const WS_PATH = '/ws';
const MATCH_ID_REGEX = /^[a-z0-9-]+$/;
const NON_NEGATIVE_INT_REGEX = /^\d+$/;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB backpressure limit
const MAX_LIVE_BUFFER_MESSAGES = 1000;
export const DEFAULT_REPLAY_CHUNK_SIZE = 100;
export const MAX_REPLAY_BALLS = DEFAULT_REPLAY_CHUNK_SIZE;
const DEFAULT_REPLAY_DRAIN_TIMEOUT_MS = 5000;
const REPLAY_DRAIN_POLL_MS = 20;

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

function rejectUpgrade(socket, statusCode, message) {
  if (socket.destroyed) return;
  const statusText = http.STATUS_CODES[statusCode] || 'Error';
  const body = JSON.stringify({ error: { message } });
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      'Content-Type: application/json\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n' +
      '\r\n' +
      body
  );
  socket.destroy();
}

function parseUpgradeParams(url) {
  const matchIdValues = url.searchParams.getAll('matchId');
  if (matchIdValues.length !== 1) {
    throw new AppError(400, 'matchId query parameter is required');
  }

  const matchId = matchIdValues[0].trim().toLowerCase();
  if (!matchId || matchId.length > 64 || !MATCH_ID_REGEX.test(matchId)) {
    throw new AppError(400, 'Invalid matchId query parameter');
  }

  const sinceValues = url.searchParams.getAll('since');
  let since = 0;
  if (sinceValues.length > 1) {
    throw new AppError(400, 'since query parameter must be provided only once');
  } else if (sinceValues.length === 1) {
    const rawSince = sinceValues[0];
    if (
      !NON_NEGATIVE_INT_REGEX.test(rawSince) ||
      !Number.isSafeInteger(Number(rawSince))
    ) {
      throw new AppError(400, 'since query parameter must be a non-negative integer');
    }
    since = Number(rawSince);
  }

  return { matchId, since };
}

function extractToken(req, url) {
  const authHeader = req.headers.authorization;
  if (authHeader !== undefined) {
    if (typeof authHeader !== 'string') {
      throw new AppError(401, 'Authorization header must use Bearer token format');
    }
    const parts = authHeader.trim().split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
      throw new AppError(401, 'Authorization header must use Bearer token format');
    }
    return parts[1];
  }

  const tokenValues = url.searchParams.getAll('token');
  if (tokenValues.length === 1 && tokenValues[0].trim()) {
    return tokenValues[0].trim();
  }
  if (tokenValues.length > 1) {
    throw new AppError(401, 'Invalid authentication token');
  }

  throw new AppError(401, 'Authentication token is required');
}

async function authenticateUpgrade(req, url) {
  const token = extractToken(req, url);
  const payload = verifyAccessToken(token);

  if (
    typeof payload?.sub !== 'string' ||
    !mongoose.Types.ObjectId.isValid(payload.sub)
  ) {
    throw new AppError(401, 'Invalid authentication token');
  }

  const user = await User.findById(payload.sub);
  if (!user) {
    throw new AppError(401, 'Invalid authentication token');
  }

  return formatUser(user);
}

function serializeBall(ballDoc) {
  const plain =
    typeof ballDoc?.toJSON === 'function' ? ballDoc.toJSON() : { ...ballDoc };
  delete plain.__v;
  return plain;
}

function formatBallMessage(ballDoc) {
  const ball = serializeBall(ballDoc);
  return {
    seq: ball.seq,
    payload: JSON.stringify({
      type: 'ball',
      seq: ball.seq,
      ball,
    }),
  };
}

function formatChatMessage(chatPayload) {
  return JSON.stringify({
    type: 'chat',
    chat: chatPayload,
  });
}

function formatCommentaryMessage(seq, commentary) {
  return JSON.stringify({
    type: 'commentary',
    seq,
    commentary,
  });
}

function formatInningsSummaryMessage(summaryPayload) {
  return JSON.stringify({
    type: 'innings_summary',
    summary: summaryPayload,
  });
}

export function attachWebSocketServer(httpServer, options = {}) {
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const maxBufferedBytes = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const maxLiveBufferMessages =
    options.maxLiveBufferMessages ?? MAX_LIVE_BUFFER_MESSAGES;
  const replayChunkSize = Math.max(
    1,
    options.replayChunkSize ?? options.maxReplayBalls ?? DEFAULT_REPLAY_CHUNK_SIZE
  );
  const replayHighWaterBytes =
    options.replayHighWaterBytes ?? Math.floor(maxBufferedBytes / 2);
  const replayDrainTimeoutMs =
    options.replayDrainTimeoutMs ?? DEFAULT_REPLAY_DRAIN_TIMEOUT_MS;

  const wss = new WebSocketServer({ noServer: true });
  const matchClients = new Map(); // matchId -> Set<client>
  const allClients = new Set();
  let closed = false;

  function removeClient(client) {
    if (client.closed) return;
    client.closed = true;
    client.liveBuffer.length = 0;
    allClients.delete(client);

    const subscribers = matchClients.get(client.matchId);
    if (subscribers) {
      subscribers.delete(client);
      if (subscribers.size === 0) {
        matchClients.delete(client.matchId);
      }
    }
  }

  function safeSend(client, payload) {
    const { ws } = client;
    if (client.closed || ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    if (ws.bufferedAmount > maxBufferedBytes) {
      logEvent('info', 'ws_slow_client_terminated', {
        matchId: client.matchId,
        userId: client.user.id,
        bufferedAmount: ws.bufferedAmount,
      });
      removeClient(client);
      ws.terminate();
      return false;
    }

    ws.send(payload, (error) => {
      if (error) {
        logEvent('error', 'ws_send_failed', {
          matchId: client.matchId,
          userId: client.user.id,
          message: error?.message,
        });
        removeClient(client);
        ws.terminate();
      }
    });

    return true;
  }

  async function waitForBufferDrain(client) {
    const { ws } = client;
    if (client.closed || closed || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (ws.bufferedAmount <= replayHighWaterBytes) {
      return true;
    }

    const deadline = Date.now() + replayDrainTimeoutMs;
    while (
      !client.closed &&
      !closed &&
      ws.readyState === WebSocket.OPEN &&
      ws.bufferedAmount > replayHighWaterBytes &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, REPLAY_DRAIN_POLL_MS));
    }

    if (client.closed || closed || ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    if (ws.bufferedAmount > maxBufferedBytes) {
      logEvent('info', 'ws_slow_client_terminated', {
        matchId: client.matchId,
        userId: client.user.id,
        bufferedAmount: ws.bufferedAmount,
      });
      removeClient(client);
      ws.terminate();
      return false;
    }

    return true;
  }

  async function replayRangeInChunks(client, afterSeq, upToSeq) {
    let cursorSeq = afterSeq;

    while (cursorSeq < upToSeq) {
      if (client.closed || closed) return false;

      const chunk = await Ball.find({
        match: client.matchObjectId,
        seq: { $gt: cursorSeq, $lte: upToSeq },
      })
        .sort({ seq: 1 })
        .limit(replayChunkSize)
        .select('-__v')
        .lean();

      if (client.closed || closed) return false;
      if (chunk.length === 0) break;

      for (const ball of chunk) {
        if (ball.seq <= client.lastSentSeq) {
          cursorSeq = Math.max(cursorSeq, ball.seq);
          continue;
        }
        const canSend = await waitForBufferDrain(client);
        if (!canSend) return false;

        const { seq, payload } = formatBallMessage(ball);
        if (!safeSend(client, payload)) {
          return false;
        }
        client.lastSentSeq = seq;
        cursorSeq = seq;
      }

      if (chunk.length < replayChunkSize) {
        break;
      }
    }

    return true;
  }

  async function replayAndGoLive(client, since) {
    try {
      // Read committed lastSeq so we replay every committed delivery across all cycles
      // without leaking uncommitted balls or truncating at cycleStartSeq.
      const matchSnapshot = await Match.findById(client.matchObjectId)
        .select('scoreboard.lastSeq')
        .lean();

      if (client.closed || closed) return;

      const committedLastSeq = matchSnapshot?.scoreboard?.lastSeq || 0;
      const replaySince = since;
      client.lastSentSeq = Math.max(client.lastSentSeq, replaySince);

      // Replay EVERY missed persisted delivery in bounded ascending chunks (no truncation).
      if (committedLastSeq > replaySince) {
        const ok = await replayRangeInChunks(client, replaySince, committedLastSeq);
        if (!ok) return;
      }

      // Drain buffered live messages only after historical replay completes.
      // Fill any seq gap between the replayed snapshot and earliest buffered live ball before going live.
      const gapFillAttempted = new Set();
      while (!client.closed && !closed) {
        const buffered = client.liveBuffer.splice(0);
        if (buffered.length === 0) {
          break;
        }
        buffered.sort((a, b) => a.seq - b.seq);

        const firstNew = buffered.find((item) => item.seq > client.lastSentSeq);
        if (
          firstNew &&
          firstNew.seq > client.lastSentSeq + 1 &&
          !gapFillAttempted.has(firstNew.seq - 1)
        ) {
          const gapEndSeq = firstNew.seq - 1;
          gapFillAttempted.add(gapEndSeq);
          // Re-queue current buffered items so they wait behind the gap fill in exact ascending order.
          client.liveBuffer.unshift(...buffered);
          const ok = await replayRangeInChunks(
            client,
            client.lastSentSeq,
            gapEndSeq
          );
          if (!ok) return;
          continue;
        }

        // Send all buffered items synchronously once contiguous with lastSentSeq.
        for (const item of buffered) {
          if (item.seq <= client.lastSentSeq) continue;
          if (!safeSend(client, item.payload)) {
            return;
          }
          client.lastSentSeq = item.seq;
        }
      }

      client.replaying = false;
    } catch (error) {
      logEvent('error', 'ws_replay_failed', {
        matchId: client.matchId,
        userId: client.user.id,
        name: error?.name,
        message: error?.message,
      });
      removeClient(client);
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(1011, 'Replay failed');
      }
    }
  }

  function broadcastBall(rawMatchId, ballDoc) {
    if (closed || !ballDoc) return 0;
    const matchId =
      typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
    const subscribers = matchClients.get(matchId);
    if (!subscribers || subscribers.size === 0) return 0;

    const message = formatBallMessage(ballDoc);
    let sentCount = 0;

    for (const client of Array.from(subscribers)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }

      if (client.replaying) {
        if (client.liveBuffer.length >= maxLiveBufferMessages) {
          logEvent('info', 'ws_slow_client_buffer_overflow', {
            matchId: client.matchId,
            userId: client.user.id,
          });
          removeClient(client);
          client.ws.close(1013, 'Client too slow');
          continue;
        }
        client.liveBuffer.push(message);
        continue;
      }

      if (message.seq <= client.lastSentSeq) {
        continue;
      }

      if (safeSend(client, message.payload)) {
        client.lastSentSeq = message.seq;
        sentCount += 1;
      }
    }

    return sentCount;
  }

  function broadcastChat(rawMatchId, chatPayload) {
    if (closed || !chatPayload) return 0;
    const matchId =
      typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
    const subscribers = matchClients.get(matchId);
    if (!subscribers || subscribers.size === 0) return 0;

    const payload = formatChatMessage(chatPayload);
    let sentCount = 0;

    for (const client of Array.from(subscribers)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }

      if (safeSend(client, payload)) {
        sentCount += 1;
      }
    }

    return sentCount;
  }

  function broadcastCommentary(rawMatchId, seq, commentary) {
    if (closed || !Number.isInteger(seq) || typeof commentary !== 'string') {
      return 0;
    }
    const matchId =
      typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
    const subscribers = matchClients.get(matchId);
    if (!subscribers || subscribers.size === 0) return 0;

    const payload = formatCommentaryMessage(seq, commentary);
    let sentCount = 0;

    for (const client of Array.from(subscribers)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }

      if (safeSend(client, payload)) {
        sentCount += 1;
      }
    }

    return sentCount;
  }

  function broadcastInningsSummary(rawMatchId, summaryPayload) {
    if (closed || !summaryPayload || typeof summaryPayload !== 'object') {
      return 0;
    }
    const matchId =
      typeof rawMatchId === 'string' ? rawMatchId.trim().toLowerCase() : '';
    const subscribers = matchClients.get(matchId);
    if (!subscribers || subscribers.size === 0) return 0;

    const payload = formatInningsSummaryMessage(summaryPayload);
    let sentCount = 0;

    for (const client of Array.from(subscribers)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }

      if (safeSend(client, payload)) {
        sentCount += 1;
      }
    }

    return sentCount;
  }

  const handleUpgrade = async (req, socket, head) => {
    if (closed) {
      rejectUpgrade(socket, 503, 'Server is shutting down');
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      rejectUpgrade(socket, 400, 'Invalid request URL');
      return;
    }

    if (url.pathname !== WS_PATH) {
      rejectUpgrade(socket, 404, 'WebSocket endpoint not found');
      return;
    }

    let params;
    let user;
    let match;
    try {
      params = parseUpgradeParams(url);
      user = await authenticateUpgrade(req, url);
      match = await Match.findOne({ matchId: params.matchId })
        .select('_id matchId')
        .lean();
      if (!match) {
        throw new AppError(404, 'Match not found');
      }
    } catch (error) {
      if (error?.isOperational) {
        rejectUpgrade(socket, error.statusCode, error.message);
        return;
      }
      logEvent('error', 'ws_upgrade_failed', {
        name: error?.name,
        message: error?.message,
      });
      rejectUpgrade(socket, 500, 'Internal server error');
      return;
    }

    if (closed || socket.destroyed) {
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const client = {
        ws,
        matchId: match.matchId,
        matchObjectId: match._id,
        user,
        replaying: true,
        lastSentSeq: params.since,
        liveBuffer: [],
        closed: false,
        isAlive: true,
      };

      // Register before replay starts so concurrent live broadcasts are buffered, never lost.
      allClients.add(client);
      if (!matchClients.has(client.matchId)) {
        matchClients.set(client.matchId, new Set());
      }
      matchClients.get(client.matchId).add(client);

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('close', () => {
        removeClient(client);
        logEvent('info', 'ws_client_disconnected', {
          matchId: client.matchId,
          userId: client.user.id,
        });
      });

      ws.on('error', (error) => {
        logEvent('error', 'ws_client_error', {
          matchId: client.matchId,
          userId: client.user.id,
          message: error?.message,
        });
        removeClient(client);
      });

      logEvent('info', 'ws_client_connected', {
        matchId: client.matchId,
        userId: client.user.id,
        since: params.since,
      });

      replayAndGoLive(client, params.since);
    });
  };

  httpServer.on('upgrade', handleUpgrade);

  const heartbeatTimer = setInterval(() => {
    for (const client of Array.from(allClients)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }
      if (!client.isAlive) {
        removeClient(client);
        client.ws.terminate();
        continue;
      }
      client.isAlive = false;
      client.ws.ping();
    }
  }, heartbeatIntervalMs);

  function getStats() {
    const byMatch = {};
    for (const [matchId, clients] of matchClients.entries()) {
      byMatch[matchId] = clients.size;
    }
    return { totalClients: allClients.size, byMatch };
  }

  async function close() {
    if (closed) return;
    closed = true;

    clearInterval(heartbeatTimer);
    httpServer.off('upgrade', handleUpgrade);

    for (const client of Array.from(allClients)) {
      const { ws } = client;
      removeClient(client);
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(1001, 'Server shutting down');
      }
    }

    matchClients.clear();
    allClients.clear();

    await new Promise((resolve) => wss.close(() => resolve()));
    logEvent('info', 'ws_server_closed');
  }

  return {
    broadcastBall,
    broadcastChat,
    broadcastCommentary,
    broadcastInningsSummary,
    getStats,
    close,
  };
}
