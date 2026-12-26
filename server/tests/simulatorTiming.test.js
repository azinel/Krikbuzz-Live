import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';

import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_OVER_BREAK_MS,
  getNextDeliveryDelayMs,
  getSimulatorStatus,
  runSimulationStep,
  setLeaderCoordinator,
  startSimulator,
  stopAllSimulators,
  stopSimulator,
} from '../src/services/simulatorService.js';

test('Simulator timing defaults are 2.5s delivery interval (<=3s) with no over break', () => {
  assert.equal(DEFAULT_INTERVAL_MS, 2500);
  assert.ok(DEFAULT_INTERVAL_MS <= 3000);
  assert.equal(DEFAULT_OVER_BREAK_MS, 0);
});

test('getNextDeliveryDelayMs enforces 2.5s cadence across mid-over and completed overs, with optional overBreakMs override', () => {
  const t0 = 1_700_000_000_000;

  // No previous ball -> immediate
  assert.equal(
    getNextDeliveryDelayMs({ currentInnings: 1, cycleStartSeq: 0, scoreboard: { overs: 0, balls: 0 } }, null, { nowMs: t0 }),
    0
  );

  // Mid-over legal delivery -> 2.5s
  const midMatch = { status: 'live', currentInnings: 1, cycleStartSeq: 0, scoreboard: { overs: 0, balls: 3 } };
  const midBall = { seq: 3, innings: 1, extras: { type: 'none' }, timestamp: new Date(t0) };
  assert.equal(getNextDeliveryDelayMs(midMatch, midBall, { nowMs: t0 }), 2500);
  assert.equal(getNextDeliveryDelayMs(midMatch, midBall, { nowMs: t0 + 1000 }), 1500);
  assert.equal(getNextDeliveryDelayMs(midMatch, midBall, { nowMs: t0 + 2500 }), 0);

  // Wide on ball 0.0 -> 2.5s
  const startMatch = { status: 'live', currentInnings: 1, cycleStartSeq: 0, scoreboard: { overs: 0, balls: 0 } };
  const firstWide = { seq: 1, innings: 1, extras: { type: 'wide' }, timestamp: new Date(t0) };
  assert.equal(getNextDeliveryDelayMs(startMatch, firstWide, { nowMs: t0 }), 2500);

  // 6th legal ball completing over 1 -> default 2.5s (no 90s over break)
  const overDoneMatch = { status: 'live', currentInnings: 1, cycleStartSeq: 0, scoreboard: { overs: 1, balls: 0 } };
  const legalBall6 = { seq: 6, innings: 1, extras: { type: 'none' }, timestamp: new Date(t0) };
  assert.equal(getNextDeliveryDelayMs(overDoneMatch, legalBall6, { nowMs: t0 }), 2500);
  assert.equal(getNextDeliveryDelayMs(overDoneMatch, legalBall6, { nowMs: t0 + 1500 }), 1000);
  assert.equal(getNextDeliveryDelayMs(overDoneMatch, legalBall6, { nowMs: t0 + 2500 }), 0);

  // Explicit overBreakMs override still works without double-breaking on a wide at new over start.
  assert.equal(getNextDeliveryDelayMs(overDoneMatch, legalBall6, { nowMs: t0, intervalMs: 2500, overBreakMs: 10_000 }), 10_000);
  const wideAfterBreak = { seq: 7, innings: 1, extras: { type: 'wide' }, timestamp: new Date(t0 + 10_000) };
  assert.equal(getNextDeliveryDelayMs(overDoneMatch, wideAfterBreak, { nowMs: t0 + 10_000, intervalMs: 2500, overBreakMs: 10_000 }), 2500);

  // Innings 2 just started (status live, currentInnings 2, lastBall from innings 1) -> immediate
  const inn2Start = { status: 'live', currentInnings: 2, cycleStartSeq: 0, scoreboard: { overs: 0, balls: 0 } };
  assert.equal(getNextDeliveryDelayMs(inn2Start, legalBall6, { nowMs: t0 + 2500 }), 0);

  // New cycle just started (lastBall.seq <= cycleStartSeq) -> immediate
  const cycle2Start = { status: 'live', currentInnings: 1, cycleStartSeq: 6, scoreboard: { overs: 0, balls: 0 } };
  assert.equal(getNextDeliveryDelayMs(cycle2Start, legalBall6, { nowMs: t0 + 2500 }), 0);
});

test('startSimulator prevents duplicate timers and respects persisted over-break across restart and leader changes', async () => {
  const dbName = `krikbuzz-sim-timing-${crypto.randomUUID().slice(0, 8)}`;
  await mongoose.connect(`mongodb://127.0.0.1:27017/${dbName}`);

  try {
    const matchId = 'timing-demo';
    const match = await Match.create({
      matchId,
      title: 'Timing Demo',
      teams: {
        home: { name: 'India', shortName: 'IND' },
        away: { name: 'Australia', shortName: 'AUS' },
      },
      status: 'live',
      format: 'T20',
      totalOvers: 5,
      currentInnings: 1,
      cycleStartSeq: 0,
      scoreboard: {
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 0,
        wickets: 0,
        overs: 0,
        balls: 0,
        target: null,
        lastSeq: 0,
        result: '',
      },
    });

    // Complete 1 full over (6 legal balls) with the 6th ball timestamped NOW.
    for (let i = 0; i < 6; i++) {
      await runSimulationStep(matchId, {
        delivery: {
          runs: 1,
          extras: { type: 'none', runs: 0 },
          wicket: { isWicket: false },
          timestamp: new Date(),
        },
      });
    }
    const afterOver1 = await Match.findById(match._id).lean();
    assert.equal(afterOver1.scoreboard.overs, 1);
    assert.equal(afterOver1.scoreboard.balls, 0);
    assert.equal(afterOver1.scoreboard.lastSeq, 6);

    // Track leader lease acquisitions/renewals.
    let isLeader = false;
    let renewCalls = 0;
    let releasedCount = 0;
    setLeaderCoordinator({
      acquireOrRenew: async () => {
        renewCalls += 1;
        return isLeader;
      },
      release: async () => {
        releasedCount += 1;
      },
    });

    // Fast scaled timings: 60ms ball interval, 220ms over break, 35ms lease renewal.
    const res1 = await startSimulator(matchId, {
      intervalMs: 60,
      overBreakMs: 220,
      leaseRenewMs: 35,
    });
    assert.equal(res1.status, 'started');
    assert.equal(res1.intervalMs, 60);
    assert.equal(res1.overBreakMs, 220);

    // Idempotent duplicate start must NOT create a second timer.
    const res2 = await startSimulator(matchId, {
      intervalMs: 60,
      overBreakMs: 220,
    });
    assert.equal(res2.status, 'already_running');
    assert.equal(getSimulatorStatus(matchId).overBreakMs, 220);

    // Non-leader must NOT advance the match while lease is held elsewhere.
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(renewCalls >= 1);
    assert.equal((await Ball.countDocuments({ match: match._id })), 6);

    // Promote to leader mid-break -> must STILL respect remaining over break (~100ms left),
    // renewing lease during wait without bowling early!
    isLeader = true;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(
      await Ball.countDocuments({ match: match._id }),
      6,
      'New leader must honor remaining over break after failover'
    );

    // After the remaining over break expires, ball 7 must be bowled cleanly with no duplicates.
    await new Promise((r) => setTimeout(r, 160));
    const ballsAfterBreak = await Ball.find({ match: match._id }).sort({ seq: 1 }).lean();
    assert.ok(ballsAfterBreak.length >= 7, `Expected >= 7 balls after over break, got ${ballsAfterBreak.length}`);
    assert.equal(ballsAfterBreak[6].seq, 7);

    // Verify strictly increasing seq with zero duplicates.
    const seqSet = new Set(ballsAfterBreak.map((b) => b.seq));
    assert.equal(seqSet.size, ballsAfterBreak.length);

    // Stop releases leadership cleanly.
    await stopAllSimulators();
    assert.equal(releasedCount, 1);
    assert.equal(getSimulatorStatus(matchId).running, false);

    // Restart right after a ball -> must still honor persisted break/interval without double-firing.
    const countAtStop = await Ball.countDocuments({ match: match._id });
    await startSimulator(matchId, { intervalMs: 120, overBreakMs: 360, leaseRenewMs: 40 });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await Ball.countDocuments({ match: match._id }), countAtStop);
    await stopAllSimulators();
  } finally {
    setLeaderCoordinator(null);
    await stopAllSimulators().catch(() => {});
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
  }
});

test('concurrent startSimulator calls start only one simulator and failed startup releases the guard', async () => {
  const origFindOne = Match.findOne;
  const matchId = 'concurrent-start-demo';
  const fakeMatch = {
    _id: new mongoose.Types.ObjectId(),
    matchId,
    status: 'live',
    currentInnings: 1,
    cycleStartSeq: 0,
    scoreboard: { overs: 0, balls: 0, lastSeq: 0 },
  };

  let findOneCalls = 0;
  let shouldFail = true;

  Match.findOne = () => ({
    select() {
      return {
        async lean() {
          findOneCalls += 1;
          await new Promise((r) => setTimeout(r, 40));
          if (shouldFail) {
            throw new Error('transient DB outage');
          }
          return fakeMatch;
        },
      };
    },
  });

  try {
    // 1. Concurrent failed startup rejects cleanly and releases the startup guard.
    const failedResults = await Promise.allSettled([
      startSimulator(matchId, { intervalMs: 60_000, overBreakMs: 120_000 }),
      startSimulator(matchId, { intervalMs: 60_000, overBreakMs: 120_000 }),
    ]);
    assert.equal(failedResults[0].status, 'rejected');
    assert.equal(failedResults[1].status, 'rejected');
    assert.equal(findOneCalls, 1);
    assert.equal(getSimulatorStatus(matchId).running, false);

    // 2. Subsequent concurrent startSimulator calls succeed with exactly one started simulator.
    shouldFail = false;
    findOneCalls = 0;
    const [r1, r2, r3] = await Promise.all([
      startSimulator(matchId, { intervalMs: 60_000, overBreakMs: 120_000 }),
      startSimulator(matchId, { intervalMs: 45_000, overBreakMs: 90_000 }),
      startSimulator(matchId, { intervalMs: 30_000, overBreakMs: 60_000 }),
    ]);

    const statuses = [r1.status, r2.status, r3.status].sort();
    assert.deepEqual(statuses, ['already_running', 'already_running', 'started']);
    assert.equal(findOneCalls, 1);

    const status = getSimulatorStatus(matchId);
    assert.equal(status.running, true);
    assert.equal(status.intervalMs, 60_000);
    assert.equal(status.overBreakMs, 120_000);
    assert.equal(r2.intervalMs, 60_000);
    assert.equal(r3.intervalMs, 60_000);

    await stopAllSimulators();
    assert.equal(getSimulatorStatus(matchId).running, false);
  } finally {
    Match.findOne = origFindOne;
    await stopAllSimulators().catch(() => {});
  }
});

test('stopSimulator and stopAllSimulators cancel in-flight startups without registering timers or leaking guards', async () => {
  const origFindOne = Match.findOne;
  const resolvers = new Map();
  const rejectors = new Map();

  Match.findOne = (filter) => ({
    select() {
      return {
        lean() {
          return new Promise((resolve, reject) => {
            resolvers.set(filter.matchId, resolve);
            rejectors.set(filter.matchId, reject);
          });
        },
      };
    },
  });

  const makeMatch = (matchId) => ({
    _id: new mongoose.Types.ObjectId(),
    matchId,
    status: 'live',
    currentInnings: 1,
    cycleStartSeq: 0,
    scoreboard: { overs: 0, balls: 0, lastSeq: 0 },
  });

  try {
    // 1. stopSimulator cancels two concurrent startSimulator calls awaiting Match.findOne().
    const p1 = startSimulator('cancel-one', { intervalMs: 50, overBreakMs: 100 });
    const p2 = startSimulator('cancel-one', { intervalMs: 50, overBreakMs: 100 });
    const stopPromise = stopSimulator('cancel-one');

    // Now let Match.findOne() resolve after stop was requested.
    resolvers.get('cancel-one')(makeMatch('cancel-one'));
    const [r1, r2, stopped] = await Promise.all([p1, p2, stopPromise]);

    assert.equal(stopped, true);
    assert.equal(r1.status, 'stopped');
    assert.equal(r1.running, false);
    assert.equal(r2.status, 'stopped');
    assert.equal(r2.running, false);
    assert.equal(getSimulatorStatus('cancel-one').running, false);

    // 2. stopAllSimulators (shutdown) cancels in-flight startup even across multiple matches.
    const psA = startSimulator('shutdown-a', { intervalMs: 50, overBreakMs: 100 });
    const psB = startSimulator('shutdown-b', { intervalMs: 50, overBreakMs: 100 });
    const stopAllPromise = stopAllSimulators();

    resolvers.get('shutdown-a')(makeMatch('shutdown-a'));
    rejectors.get('shutdown-b')(new Error('DB shutting down'));

    const [resA, resB] = await Promise.allSettled([psA, psB]);
    await stopAllPromise;

    assert.equal(resA.status, 'fulfilled');
    assert.equal(resA.value.status, 'stopped');
    assert.equal(resA.value.running, false);
    assert.equal(resB.status, 'rejected');
    assert.equal(getSimulatorStatus('shutdown-a').running, false);
    assert.equal(getSimulatorStatus('shutdown-b').running, false);

    // 3. Guards are cleared so a subsequent startSimulator succeeds normally.
    const pRestart = startSimulator('cancel-one', { intervalMs: 60_000, overBreakMs: 120_000 });
    resolvers.get('cancel-one')(makeMatch('cancel-one'));
    const restarted = await pRestart;
    assert.equal(restarted.status, 'started');
    assert.equal(getSimulatorStatus('cancel-one').running, true);
    await stopAllSimulators();
    assert.equal(getSimulatorStatus('cancel-one').running, false);
  } finally {
    Match.findOne = origFindOne;
    await stopAllSimulators().catch(() => {});
  }
});
