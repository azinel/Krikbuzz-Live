import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import WebSocket from 'ws';

import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import User from '../src/models/User.js';
import {
  DEFAULT_BALLS_LIMIT,
  MAX_BALLS_LIMIT,
  getMatchBallsSince,
} from '../src/services/matchService.js';
import {
  MAX_REPLAY_BALLS,
  attachWebSocketServer,
} from '../src/websocket/wsServer.js';
import {
  queueBallCommentary,
  resetCommentaryCache,
  setCommentaryReadyHandler,
  shouldGenerateCommentary,
} from '../src/services/commentaryService.js';

function makeQueryChain(docs) {
  const state = {
    sortSpec: null,
    limitCount: null,
    selected: null,
  };
  const chain = {
    sort(spec) {
      state.sortSpec = spec;
      return chain;
    },
    limit(n) {
      state.limitCount = n;
      return chain;
    },
    select(fields) {
      state.selected = fields;
      return chain;
    },
    async lean() {
      let result = [...docs];
      if (state.sortSpec?.seq === 1) {
        result.sort((a, b) => a.seq - b.seq);
      } else if (state.sortSpec?.seq === -1) {
        result.sort((a, b) => b.seq - a.seq);
      }
      if (typeof state.limitCount === 'number') {
        result = result.slice(0, state.limitCount);
      }
      return result;
    },
    state,
  };
  return chain;
}

function makeFakeBalls(matchId, startSeq, endSeq) {
  const list = [];
  for (let seq = startSeq; seq <= endSeq; seq++) {
    list.push({
      _id: new mongoose.Types.ObjectId(),
      match: matchId,
      seq,
      innings: 1,
      over: Math.floor((seq - 1) / 6),
      ball: ((seq - 1) % 6) + 1,
      runs: seq % 5,
      extras: { type: 'none', runs: 0 },
      wicket: { isWicket: false, kind: 'none', playerOut: '' },
      commentary: `Ball ${seq}`,
      timestamp: new Date(1700000000000 + seq * 1000),
    });
  }
  return list;
}

function filterBallsByQuery(allBalls, filter) {
  return allBalls.filter((b) => {
    if (filter.match && String(b.match) !== String(filter.match)) return false;
    if (filter.seq && typeof filter.seq === 'object') {
      if (filter.seq.$gt !== undefined && !(b.seq > filter.seq.$gt)) return false;
      if (filter.seq.$gte !== undefined && !(b.seq >= filter.seq.$gte)) return false;
      if (filter.seq.$lt !== undefined && !(b.seq < filter.seq.$lt)) return false;
      if (filter.seq.$lte !== undefined && !(b.seq <= filter.seq.$lte)) return false;
    }
    return true;
  });
}

test('getMatchBallsSince defaults to cross-cycle replay, supports pagination and before cursor, and honors explicit cycleOnly=true', async () => {
  const origMatchFindOne = Match.findOne;
  const origBallFind = Ball.find;

  const matchObjId = new mongoose.Types.ObjectId();
  // Historical balls 1..1000 from earlier cycles + active cycle balls 1001..1250
  const allBalls = makeFakeBalls(matchObjId, 1, 1250);
  const capturedQueries = [];

  Match.findOne = () => ({
    select() {
      return {
        async lean() {
          return { _id: matchObjId, cycleStartSeq: 1000 };
        },
      };
    },
  });

  Ball.find = (filter) => {
    capturedQueries.push(filter);
    return makeQueryChain(filterBallsByQuery(allBalls, filter));
  };

  try {
    // 1. Default initial load (since=0, no cycleOnly): latest 100 across all cycles
    const defaultInitial = await getMatchBallsSince('ind-vs-aus', '0');
    assert.equal(defaultInitial.balls.length, DEFAULT_BALLS_LIMIT);
    assert.equal(defaultInitial.balls[0].seq, 1151);
    assert.equal(defaultInitial.balls[defaultInitial.balls.length - 1].seq, 1250);
    assert.equal(defaultInitial.hasMore, true);
    assert.equal(defaultInitial.nextBefore, 1151);
    assert.equal(defaultInitial.cycleStartSeq, 1000);
    assert.deepEqual(capturedQueries[0].seq, { $gt: 0 });

    // 2. Default incremental catch-up (since=50, no cycleOnly): returns balls across cycles (> 50) in ascending order
    const crossCycleCatchup = await getMatchBallsSince('ind-vs-aus', '50', {
      limit: '80',
    });
    assert.equal(crossCycleCatchup.balls.length, 80);
    assert.equal(crossCycleCatchup.balls[0].seq, 51);
    assert.equal(crossCycleCatchup.balls[crossCycleCatchup.balls.length - 1].seq, 130);
    assert.equal(crossCycleCatchup.hasMore, true);
    assert.equal(crossCycleCatchup.nextSince, 130);
    assert.deepEqual(capturedQueries[1].seq, { $gt: 50 });

    // 3. Explicit cycleOnly=true: initial load and backward pagination stay within current cycle (> 1000)
    const initial = await getMatchBallsSince('ind-vs-aus', '0', {
      cycleOnly: 'true',
    });
    assert.equal(initial.balls.length, DEFAULT_BALLS_LIMIT);
    assert.equal(initial.balls[0].seq, 1151);
    assert.equal(initial.balls[initial.balls.length - 1].seq, 1250);
    assert.equal(initial.hasMore, true);
    assert.equal(initial.nextBefore, 1151);
    assert.equal(initial.cycleStartSeq, 1000);
    assert.deepEqual(capturedQueries[2].seq, { $gt: 1000 });

    // 4. Load older page using `before` cursor with explicit cycleOnly=true
    const page2 = await getMatchBallsSince('ind-vs-aus', '0', {
      before: String(initial.nextBefore),
      limit: '100',
      cycleOnly: 'true',
    });
    assert.equal(page2.balls.length, 100);
    assert.equal(page2.balls[0].seq, 1051);
    assert.equal(page2.balls[page2.balls.length - 1].seq, 1150);
    assert.equal(page2.hasMore, true);
    assert.equal(page2.nextBefore, 1051);

    // 5. Final page in current cycle reaches cycleStartSeq cleanly
    const page3 = await getMatchBallsSince('ind-vs-aus', '0', {
      before: String(page2.nextBefore),
      limit: '100',
      cycleOnly: 'true',
    });
    assert.equal(page3.balls.length, 50);
    assert.equal(page3.balls[0].seq, 1001);
    assert.equal(page3.balls[page3.balls.length - 1].seq, 1050);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.nextBefore, null);

    // 6. Default `before` cursor crosses into previous cycles without needing cycleOnly=false
    const historical = await getMatchBallsSince('ind-vs-aus', '0', {
      before: '1001',
      limit: '50',
    });
    assert.equal(historical.balls.length, 50);
    assert.equal(historical.balls[0].seq, 951);
    assert.equal(historical.balls[historical.balls.length - 1].seq, 1000);
    assert.equal(historical.hasMore, true);

    // 7. Explicit cycleOnly=true clamps stale `since` to cycleStartSeq
    const catchup = await getMatchBallsSince('ind-vs-aus', '50', {
      limit: '80',
      cycleOnly: 'true',
    });
    assert.equal(catchup.balls.length, 80);
    assert.equal(catchup.balls[0].seq, 1001);
    assert.equal(catchup.balls[catchup.balls.length - 1].seq, 1080);
    assert.equal(catchup.hasMore, true);
    assert.equal(catchup.nextSince, 1080);
  } finally {
    Match.findOne = origMatchFindOne;
    Ball.find = origBallFind;
  }
});

test('getMatchBallsSince validates limit, before, and cycleOnly bounds', async () => {
  await assert.rejects(
    () => getMatchBallsSince('ind-vs-aus', '0', { limit: String(MAX_BALLS_LIMIT + 1) }),
    (err) => err?.statusCode === 400
  );
  await assert.rejects(
    () => getMatchBallsSince('ind-vs-aus', '0', { before: '0' }),
    (err) => err?.statusCode === 400
  );
  await assert.rejects(
    () => getMatchBallsSince('ind-vs-aus', '0', { cycleOnly: 'maybe' }),
    (err) => err?.statusCode === 400
  );
});

test('WebSocket replayAndGoLive replays all missed deliveries across cycle boundaries in chunks without truncation, duplicates, or gaps', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-for-ws-replay-tests';

  const origMatchFindOne = Match.findOne;
  const origMatchFindById = Match.findById;
  const origBallFind = Ball.find;
  const origUserFindById = User.findById;

  const userId = new mongoose.Types.ObjectId();
  const matchObjId = new mongoose.Types.ObjectId();
  const matchId = 'ws-bounded-demo';
  const allBalls = makeFakeBalls(matchObjId, 1, 600);
  const replayLimit = 25;
  assert.ok(MAX_REPLAY_BALLS >= replayLimit);

  User.findById = async () => ({
    _id: userId,
    name: 'Test Fan',
    email: 'fan@example.com',
    role: 'user',
  });
  Match.findOne = () => ({
    select() {
      return {
        async lean() {
          return { _id: matchObjId, matchId };
        },
      };
    },
  });
  Match.findById = () => ({
    select() {
      return {
        async lean() {
          return {
            _id: matchObjId,
            cycleStartSeq: 500,
            scoreboard: { lastSeq: 598 },
          };
        },
      };
    },
  });
  Ball.find = (filter) => makeQueryChain(filterBallsByQuery(allBalls, filter));

  const server = http.createServer();
  const wsServer = attachWebSocketServer(server, {
    heartbeatIntervalMs: 60_000,
    maxReplayBalls: replayLimit,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const token = jwt.sign({ sub: userId.toString() }, process.env.JWT_SECRET);

  try {
    const receivedSeqs = [];
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws?matchId=${matchId}&since=0&token=${encodeURIComponent(token)}`
      );
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('Timed out waiting for WS replay'));
      }, 3000);

      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ball') {
          receivedSeqs.push(msg.seq);
        }
        if (msg.seq === 598) {
          // Send a concurrent duplicate (598) and a new live ball (599).
          wsServer.broadcastBall(matchId, allBalls[597]); // seq 598 duplicate
          wsServer.broadcastBall(matchId, allBalls[598]); // seq 599 new
        }
        if (msg.seq === 599) {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    // Replayed ALL 598 missed deliveries (1..598, including prior cycle <= 500) in chunks of 25 + live ball 599, zero truncation or duplicates.
    const expected = [];
    for (let s = 1; s <= 599; s++) expected.push(s);
    assert.deepEqual(receivedSeqs, expected);
  } finally {
    await wsServer.close();
    await new Promise((resolve) => server.close(resolve));
    Match.findOne = origMatchFindOne;
    Match.findById = origMatchFindById;
    Ball.find = origBallFind;
    User.findById = origUserFindById;
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});

test('shouldGenerateCommentary triggers for every persisted delivery (M6a) and queueBallCommentary stays async', async () => {
  const matchAtEndOfOver = {
    matchId: 'demo',
    scoreboard: { overs: 1, balls: 0 },
  };
  const matchMidOver = {
    matchId: 'demo',
    scoreboard: { overs: 0, balls: 3 },
  };

  assert.equal(shouldGenerateCommentary(matchMidOver, { seq: 1, runs: 4, extras: { type: 'none' }, wicket: { isWicket: false } }), true);
  assert.equal(shouldGenerateCommentary(matchMidOver, { seq: 2, runs: 6, extras: { type: 'none' }, wicket: { isWicket: false } }), true);
  assert.equal(shouldGenerateCommentary(matchMidOver, { seq: 3, runs: 0, extras: { type: 'none' }, wicket: { isWicket: true } }), true);
  assert.equal(shouldGenerateCommentary(matchAtEndOfOver, { seq: 4, runs: 1, extras: { type: 'none' }, wicket: { isWicket: false } }), true);
  assert.equal(shouldGenerateCommentary(matchMidOver, { seq: 5, runs: 1, extras: { type: 'none' }, wicket: { isWicket: false } }), true);
  assert.equal(shouldGenerateCommentary(matchAtEndOfOver, { seq: 6, runs: 0, extras: { type: 'wide' }, wicket: { isWicket: false } }), true);
  assert.equal(shouldGenerateCommentary(matchMidOver, null), false);

  resetCommentaryCache();
  let callbackCount = 0;
  let syncReturnedBeforeCallback = false;
  setCommentaryReadyHandler(() => {
    callbackCount += 1;
  });

  // Verify queueBallCommentary returns immediately without blocking synchronously.
  const ball = {
    seq: 42,
    innings: 1,
    over: 0,
    ball: 1,
    runs: 6,
    extras: { type: 'none', runs: 0 },
    wicket: { isWicket: false },
  };
  const fakeMatch = {
    matchId: 'demo',
    title: 'IND vs AUS',
    teams: {
      home: { name: 'India', shortName: 'IND' },
      away: { name: 'Australia', shortName: 'AUS' },
    },
    scoreboard: { battingTeam: 'IND', bowlingTeam: 'AUS', runs: 6, wickets: 0, overs: 0, balls: 1 },
  };
  const ret = queueBallCommentary(fakeMatch, ball, {
    apiKey: 'fake-key',
    fetchImpl: async () => {
      assert.equal(syncReturnedBeforeCallback, true);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              { content: { parts: [{ text: JSON.stringify({ commentary: 'Huge six over long-on!' }) }] } },
            ],
          };
        },
      };
    },
  });
  assert.equal(ret, undefined);
  syncReturnedBeforeCallback = true;

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(callbackCount, 1);
  setCommentaryReadyHandler(null);
});
