import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import WebSocket from 'ws';

import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import User from '../src/models/User.js';
import {
  DEFAULT_REPLAY_CHUNK_SIZE,
  attachWebSocketServer,
} from '../src/websocket/wsServer.js';
import {
  generateBallCommentary,
  queueBallCommentary,
  resetCommentaryCache,
  setCommentaryReadyHandler,
  shouldGenerateCommentary,
} from '../src/services/commentaryService.js';

function makeBalls(matchObjId, startSeq, endSeq) {
  const docs = [];
  for (let seq = startSeq; seq <= endSeq; seq++) {
    docs.push({
      match: matchObjId,
      seq,
      innings: seq <= 120 ? 1 : 2,
      over: Math.floor(((seq - 1) % 120) / 6),
      ball: ((seq - 1) % 6) + 1,
      runs: seq % 4 === 0 ? 4 : seq % 2,
      extras: { type: 'none', runs: 0 },
      wicket: { isWicket: false, kind: 'none', playerOut: '' },
      commentary: `Ball ${seq}`,
      timestamp: new Date(1700000000000 + seq * 1000),
    });
  }
  return docs;
}

test('M3: Cross-cycle WebSocket replay recovers >200 missed deliveries across multiple simulator cycles in strict ascending order without gaps or duplicates', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'm3-test-jwt-secret-key-at-least-32-chars!!';

  const dbName = `krikbuzz-m3-test-${crypto.randomUUID().slice(0, 8)}`;
  await mongoose.connect(`mongodb://127.0.0.1:27017/${dbName}`);

  let server;
  let wsManager;
  try {
    const user = await User.create({
      name: 'Replay Fan',
      email: 'replay@m3.test',
      passwordHash: 'hashed-pw-not-used-for-ws',
      role: 'fan',
    });

    // Simulate a match now in Cycle 3 (cycleStartSeq = 200) after Cycle 1 (1..100) and Cycle 2 (101..200).
    const match = await Match.create({
      matchId: 'replay-cross-cycle',
      title: 'Cross-Cycle Replay Match',
      teams: {
        home: { name: 'India', shortName: 'IND' },
        away: { name: 'Australia', shortName: 'AUS' },
      },
      status: 'live',
      format: 'T20',
      totalOvers: 50,
      currentInnings: 1,
      cycleStartSeq: 200,
      scoreboard: {
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 70,
        wickets: 1,
        overs: 10,
        balls: 0,
        target: null,
        lastSeq: 260,
        result: '',
      },
    });

    await Ball.insertMany(makeBalls(match._id, 1, 260));
    // Pre-persist live balls 261 & 262 to verify gap-fill if 262 arrives before 261 in liveBuffer.
    const [ball261, ball262] = await Ball.insertMany(makeBalls(match._id, 261, 262));
    const ball263 = {
      ...makeBalls(match._id, 263, 263)[0],
      _id: new mongoose.Types.ObjectId(),
    };

    const origBallFind = Ball.find.bind(Ball);
    const observedLimits = [];
    Ball.find = (...args) => {
      const q = origBallFind(...args);
      const origLimit = q.limit.bind(q);
      q.limit = (n) => {
        observedLimits.push(n);
        return origLimit(n);
      };
      return q;
    };

    server = http.createServer();
    wsManager = attachWebSocketServer(server, {
      heartbeatIntervalMs: 60_000,
      replayChunkSize: DEFAULT_REPLAY_CHUNK_SIZE,
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const token = jwt.sign({ sub: user._id.toString(), role: 'fan' }, process.env.JWT_SECRET);

    const receivedSeqs = [];
    await new Promise((resolve, reject) => {
      // Client disconnected at seq 10 (inside Cycle 1), now reconnecting in Cycle 3 (cycleStartSeq = 200).
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws?matchId=replay-cross-cycle&since=10&token=${encodeURIComponent(token)}`
      );
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timed out waiting for cross-cycle replay; received ${receivedSeqs.length} msgs`));
      }, 6000);

      ws.on('open', () => {
        // Duplicate of committed 260 + out-of-order live 262 before 261.
        wsManager.broadcastBall('replay-cross-cycle', { ...makeBalls(match._id, 260, 260)[0] });
        wsManager.broadcastBall('replay-cross-cycle', ball262);
        wsManager.broadcastBall('replay-cross-cycle', ball261);
      });

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'ball') {
          receivedSeqs.push(msg.seq);
          if (msg.seq === 262) {
            wsManager.broadcastBall('replay-cross-cycle', ball263);
          }
          if (msg.seq === 263) {
            clearTimeout(timer);
            setTimeout(() => {
              ws.close();
              resolve();
            }, 80);
          }
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    Ball.find = origBallFind;

    // Must recover ALL 253 deliveries across Cycles 1, 2, and 3: 11..263 (no truncation at cycleStartSeq=200).
    const expected = [];
    for (let s = 11; s <= 263; s++) expected.push(s);
    assert.equal(receivedSeqs.length, expected.length);
    assert.deepEqual(receivedSeqs, expected);
    assert.ok(observedLimits.length >= 3, 'Expected multiple bounded chunk queries');
    assert.ok(observedLimits.every((n) => n === DEFAULT_REPLAY_CHUNK_SIZE));
  } finally {
    await wsManager?.close().catch(() => {});
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test('M6a: Controlled retries recover transient failures (429/503/malformed), bound retries, never duplicate successes, and never block subsequent balls', async () => {
  resetCommentaryCache();

  const matchSnapshot = {
    matchId: 'm6a-demo',
    title: 'IND vs AUS',
    teams: {
      home: { name: 'India', shortName: 'IND' },
      away: { name: 'Australia', shortName: 'AUS' },
    },
    scoreboard: {
      battingTeam: 'IND',
      bowlingTeam: 'AUS',
      runs: 12,
      wickets: 1,
      overs: 0,
      balls: 3,
      target: null,
      result: '',
    },
  };

  const deliveries = [
    { seq: 1, innings: 1, over: 0, ball: 1, runs: 0, extras: { type: 'none', runs: 0 }, wicket: { isWicket: false } }, // dot (succeeds first try)
    { seq: 2, innings: 1, over: 0, ball: 2, runs: 1, extras: { type: 'none', runs: 0 }, wicket: { isWicket: false } }, // single (429 -> succeeds on retry 2)
    { seq: 3, innings: 1, over: 0, ball: 3, runs: 0, extras: { type: 'wide', runs: 1 }, wicket: { isWicket: false } }, // wide (malformed JSON -> succeeds on retry 2)
    { seq: 4, innings: 1, over: 0, ball: 3, runs: 4, extras: { type: 'none', runs: 0 }, wicket: { isWicket: false } }, // four (always 503 -> stops at maxAttempts=3)
    { seq: 5, innings: 1, over: 0, ball: 4, runs: 0, extras: { type: 'none', runs: 0 }, wicket: { isWicket: true, kind: 'bowled', playerOut: 'R. Sharma' } }, // wicket (succeeds while seq 2/3/4 retry)
  ];

  for (const ball of deliveries) {
    assert.equal(shouldGenerateCommentary(matchSnapshot, ball), true);
  }

  const emitted = [];
  setCommentaryReadyHandler((matchId, seq, commentary) => {
    emitted.push({ matchId, seq, commentary });
  });

  const attemptsBySeq = new Map();
  let syncReturned = false;

  const fetchImpl = async (_url, init) => {
    assert.equal(syncReturned, true, 'queueBallCommentary must remain non-blocking');
    const body = JSON.parse(init.body);
    const facts = JSON.parse(body.contents[0].parts[0].text);
    const seq = facts.ball.seq;
    const attempt = (attemptsBySeq.get(seq) || 0) + 1;
    attemptsBySeq.set(seq, attempt);

    if (seq === 2 && attempt === 1) {
      return {
        ok: false,
        status: 429,
        headers: { get: () => null },
        async json() {
          return { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota hit' } };
        },
      };
    }

    if (seq === 3 && attempt === 1) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { candidates: [{ content: { parts: [{ text: 'not valid json' }] } }] };
        },
      };
    }

    if (seq === 4) {
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        async json() {
          return { error: { status: 'UNAVAILABLE', message: 'Service down' } };
        },
      };
    }

    return {
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ commentary: `Commentary for seq ${seq}` }) }],
              },
            },
          ],
        };
      },
    };
  };

  const opts = {
    apiKey: 'fake-key',
    fetchImpl,
    maxAttempts: 3,
    retryBaseMs: 30,
    maxRetryDelayMs: 120,
  };

  // Queue all 5 deliveries plus duplicates for seq 1 and seq 5.
  for (const ball of deliveries) {
    queueBallCommentary(matchSnapshot, ball, opts);
  }
  queueBallCommentary(matchSnapshot, deliveries[0], opts);
  queueBallCommentary(matchSnapshot, deliveries[4], opts);
  syncReturned = true;

  // Wait for fast controlled retries (30ms + 60ms) to finish.
  await new Promise((r) => setTimeout(r, 260));

  // Verify attempt counts:
  // seq 1: 1 (immediate success)
  // seq 2: 2 (429 -> retry succeeded)
  // seq 3: 2 (malformed -> retry succeeded)
  // seq 4: 3 (bounded at maxAttempts=3, does NOT retry indefinitely)
  // seq 5: 1 (processed concurrently during retries!)
  assert.equal(attemptsBySeq.get(1), 1);
  assert.equal(attemptsBySeq.get(2), 2);
  assert.equal(attemptsBySeq.get(3), 2);
  assert.equal(attemptsBySeq.get(4), 3);
  assert.equal(attemptsBySeq.get(5), 1);

  // Calling generateBallCommentary again for already-completed balls must NOT duplicate.
  await generateBallCommentary(matchSnapshot, deliveries[0], opts);
  await generateBallCommentary(matchSnapshot, deliveries[1], opts);
  assert.equal(attemptsBySeq.get(1), 1);
  assert.equal(attemptsBySeq.get(2), 2);

  // Exactly one successful commentary per available delivery (1, 2, 3, 5), exact seq association.
  const emittedSeqs = emitted.map((e) => e.seq).sort((a, b) => a - b);
  assert.deepEqual(emittedSeqs, [1, 2, 3, 5]);
  for (const item of emitted) {
    assert.equal(item.matchId, 'm6a-demo');
    assert.equal(item.commentary, `Commentary for seq ${item.seq}`);
  }

  resetCommentaryCache();
  setCommentaryReadyHandler(null);
});
