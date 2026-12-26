import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import WebSocket from 'ws';

import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import User from '../src/models/User.js';
import { attachWebSocketServer } from '../src/websocket/wsServer.js';

const TOTAL_CLIENTS = 50;
const DISCONNECT_COUNT = 15;
const INITIAL_HISTORY_SEQ = 5;
const TOTAL_BROADCAST_BALLS = 20; // seq 6..25
const PHASE1_BALLS = 10; // seq 6..15 (all 50 connected)
const PHASE2_BALLS = 6; // seq 16..21 (35 connected, 15 disconnected)
// Phase 3: remaining 4 balls (seq 22..25, all 50 connected after reconnect)

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))];
}

function makeBallDoc(matchObjId, seq) {
  return {
    match: matchObjId,
    seq,
    innings: 1,
    over: Math.floor((seq - 1) / 6),
    ball: ((seq - 1) % 6) + 1,
    runs: seq % 4 === 0 ? 4 : seq % 2,
    extras: { type: 'none', runs: 0 },
    wicket: { isWicket: false, kind: 'none', playerOut: '' },
    commentary: `Load test ball ${seq}`,
    timestamp: new Date(),
  };
}

function openClient({ port, matchId, since, token, clientState }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}&token=${encodeURIComponent(token)}`
    );
    clientState.socket = ws;

    const openTimer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Client ${clientState.index} timed out opening WS`));
    }, 5000);

    ws.on('open', () => {
      clearTimeout(openTimer);
      resolve(ws);
    });

    ws.on('message', (raw) => {
      const receivedAt = performance.now();
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        clientState.errors.push('invalid_json');
        return;
      }

      if (msg.type === 'ball' && Number.isInteger(msg.seq)) {
        clientState.seqs.push(msg.seq);
        if (msg.seq > clientState.lastSeq) {
          clientState.lastSeq = msg.seq;
        }
        const sendTime = clientState.pendingSendTimes.get(msg.seq);
        if (sendTime !== undefined) {
          clientState.pendingSendTimes.delete(msg.seq);
          clientState.latenciesMs.push(receivedAt - sendTime);
        }
      }
    });

    ws.on('error', (err) => {
      clearTimeout(openTimer);
      clientState.errors.push(err?.message || 'ws_error');
      if (ws.readyState === WebSocket.CONNECTING) {
        reject(err);
      }
    });

    ws.on('close', (code) => {
      if (!clientState.intentionalClose) {
        clientState.unexpectedCloses.push(code);
      }
    });
  });
}

function closeClient(clientState) {
  const ws = clientState.socket;
  if (!ws || ws.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }
  clientState.intentionalClose = true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      ws.terminate();
      resolve();
    }, 2000);
    ws.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(1000, 'test_cleanup');
    } else {
      clearTimeout(timer);
      resolve();
    }
  });
}

function waitForSeq(clientStates, targetSeq, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      const done = clientStates.every((c) => c.lastSeq >= targetSeq);
      if (done) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        const lagging = clientStates
          .filter((c) => c.lastSeq < targetSeq)
          .map((c) => `${c.index}:${c.lastSeq}`);
        reject(
          new Error(`Timed out waiting for seq ${targetSeq}; lagging clients: ${lagging.join(', ')}`)
        );
        return;
      }
      setTimeout(poll, 5);
    };
    poll();
  });
}

test('WS load & reconnect: 50 simultaneous authenticated clients, 20 sequential persisted balls, 15 disconnect/reconnect with zero gaps or duplicates', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'ws-load-test-jwt-secret-at-least-32-chars!!';

  const dbName = `krikbuzz-ws-load-${crypto.randomUUID().slice(0, 8)}`;
  await mongoose.connect(`mongodb://127.0.0.1:27017/${dbName}`);

  let server = null;
  let wsManager = null;
  const clients = [];

  try {
    const matchId = 'ws-load-demo';
    const userDocs = await User.insertMany(
      Array.from({ length: TOTAL_CLIENTS }, (_, i) => ({
        name: `Load Fan ${i + 1}`,
        email: `loadfan${i + 1}@wsload.test`,
        passwordHash: 'hashed-pw-not-used-for-ws',
        role: 'fan',
      }))
    );
    const tokens = userDocs.map((u) =>
      jwt.sign({ sub: u._id.toString(), role: 'fan' }, process.env.JWT_SECRET)
    );

    const match = await Match.create({
      matchId,
      title: 'WS Load Match',
      teams: {
        home: { name: 'India', shortName: 'IND' },
        away: { name: 'Australia', shortName: 'AUS' },
      },
      status: 'live',
      format: 'T20',
      totalOvers: 20,
      currentInnings: 1,
      cycleStartSeq: 0,
      scoreboard: {
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 10,
        wickets: 0,
        overs: 0,
        balls: 5,
        target: null,
        lastSeq: INITIAL_HISTORY_SEQ,
        result: '',
      },
    });

    await Ball.insertMany(
      Array.from({ length: INITIAL_HISTORY_SEQ }, (_, i) =>
        makeBallDoc(match._id, i + 1)
      )
    );

    server = http.createServer();
    wsManager = attachWebSocketServer(server, {
      heartbeatIntervalMs: 60_000,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    for (let i = 0; i < TOTAL_CLIENTS; i++) {
      clients.push({
        index: i,
        token: tokens[i],
        socket: null,
        intentionalClose: false,
        seqs: [],
        lastSeq: INITIAL_HISTORY_SEQ,
        pendingSendTimes: new Map(),
        latenciesMs: [],
        errors: [],
        unexpectedCloses: [],
      });
    }

    // 1. Open all 50 authenticated clients simultaneously.
    await Promise.all(
      clients.map((c) =>
        openClient({
          port,
          matchId,
          since: INITIAL_HISTORY_SEQ,
          token: c.token,
          clientState: c,
        })
      )
    );
    // Allow server-side replay handoff (empty range) to complete before measuring live fanout.
    await new Promise((resolve) => setTimeout(resolve, 100));

    const persistAndBroadcast = async (seq, activeClients) => {
      const saved = await Ball.create(makeBallDoc(match._id, seq));
      await Match.updateOne(
        { _id: match._id },
        { $set: { 'scoreboard.lastSeq': seq } }
      );
      const tSend = performance.now();
      for (const c of activeClients) {
        c.pendingSendTimes.set(seq, tSend);
      }
      wsManager.broadcastBall(matchId, saved);
      await waitForSeq(activeClients, seq);
    };

    const startSeq = INITIAL_HISTORY_SEQ + 1; // 6
    const endPhase1 = INITIAL_HISTORY_SEQ + PHASE1_BALLS; // 15
    const endPhase2 = endPhase1 + PHASE2_BALLS; // 21
    const finalSeq = INITIAL_HISTORY_SEQ + TOTAL_BROADCAST_BALLS; // 25

    // 2. Phase 1: Broadcast 10 balls (seq 6..15) to all 50 clients.
    for (let seq = startSeq; seq <= endPhase1; seq++) {
      await persistAndBroadcast(seq, clients);
    }

    // 3. Disconnect 15 clients mid-stream and confirm all 15 closed cleanly.
    const disconnectedClients = clients.slice(0, DISCONNECT_COUNT);
    const stayingClients = clients.slice(DISCONNECT_COUNT);
    await Promise.all(disconnectedClients.map((c) => closeClient(c)));

    // 4. Phase 2: Broadcast 6 balls (seq 16..21) while 15 clients are disconnected.
    for (let seq = endPhase1 + 1; seq <= endPhase2; seq++) {
      await persistAndBroadcast(seq, stayingClients);
    }

    // 5. Reconnect the 15 clients from their last received sequence (seq 15).
    await Promise.all(
      disconnectedClients.map((c) => {
        c.intentionalClose = false;
        assert.equal(c.lastSeq, endPhase1);
        return openClient({
          port,
          matchId,
          since: c.lastSeq,
          token: c.token,
          clientState: c,
        });
      })
    );
    await waitForSeq(disconnectedClients, endPhase2);

    // 6. Phase 3: Broadcast final 4 balls (seq 22..25) to all 50 clients.
    for (let seq = endPhase2 + 1; seq <= finalSeq; seq++) {
      await persistAndBroadcast(seq, clients);
    }

    // Allow any stray duplicate frames to surface before asserting.
    await new Promise((resolve) => setTimeout(resolve, 60));

    // 7. Verify contiguous sequences with zero gaps or duplicates for every client.
    const expectedSeqs = Array.from(
      { length: TOTAL_BROADCAST_BALLS },
      (_, i) => startSeq + i
    );
    for (const c of clients) {
      assert.equal(
        c.errors.length,
        0,
        `Client ${c.index} errors: ${c.errors.join(', ')}`
      );
      assert.equal(
        c.unexpectedCloses.length,
        0,
        `Client ${c.index} unexpected closes: ${c.unexpectedCloses.join(', ')}`
      );
      assert.deepEqual(
        c.seqs,
        expectedSeqs,
        `Client ${c.index} sequence mismatch (got ${c.seqs.length} items)`
      );
    }

    // 8. Aggregate and report broadcast-to-receipt latency statistics.
    const allLatencies = clients
      .flatMap((c) => c.latenciesMs)
      .sort((a, b) => a - b);
    const expectedLiveSamples =
      TOTAL_CLIENTS * PHASE1_BALLS +
      stayingClients.length * PHASE2_BALLS +
      TOTAL_CLIENTS * (TOTAL_BROADCAST_BALLS - PHASE1_BALLS - PHASE2_BALLS);
    assert.equal(allLatencies.length, expectedLiveSamples);

    const metrics = {
      clients: TOTAL_CLIENTS,
      reconnectedClients: DISCONNECT_COUNT,
      broadcastBalls: TOTAL_BROADCAST_BALLS,
      liveLatencySamples: allLatencies.length,
      minMs: Number(allLatencies[0].toFixed(3)),
      p50Ms: Number(percentile(allLatencies, 50).toFixed(3)),
      p95Ms: Number(percentile(allLatencies, 95).toFixed(3)),
      p99Ms: Number(percentile(allLatencies, 99).toFixed(3)),
      maxMs: Number(allLatencies[allLatencies.length - 1].toFixed(3)),
      totalDeliveriesVerified: TOTAL_CLIENTS * TOTAL_BROADCAST_BALLS,
      gapsOrDuplicates: 0,
      errors: 0,
      unexpectedCloses: 0,
    };
    console.log(JSON.stringify({ event: 'ws_load_reconnect_metrics', ...metrics }));
  } finally {
    await Promise.allSettled(clients.map((c) => closeClient(c)));
    await wsManager?.close().catch(() => {});
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});
