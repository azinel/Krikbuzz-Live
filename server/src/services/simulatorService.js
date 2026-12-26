import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import { AppError } from '../utils/AppError.js';
import {
  settlePredictionsAfterBall,
  voidAllPendingPredictions,
} from './predictionService.js';
import { detectCompletedInnings } from './inningsSummaryService.js';

export const DEMO_MATCH_ID = 'demo';
export const DEFAULT_INTERVAL_MS = 2500;
export const DEFAULT_OVER_BREAK_MS = 0;
const DEFAULT_LEASE_RENEW_MS = 4_000;
const DEFAULT_DEMO_OVERS = 5;

const DEMO_MATCH_SEED = {
  matchId: DEMO_MATCH_ID,
  title: 'Krikbuzz Live Demo T20',
  teams: {
    home: { name: 'India', shortName: 'IND' },
    away: { name: 'Australia', shortName: 'AUS' },
  },
  status: 'live',
  format: 'T20',
  totalOvers: DEFAULT_DEMO_OVERS,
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
};

const WICKET_KINDS = ['bowled', 'caught', 'lbw', 'run_out', 'stumped'];
const BATTER_NAMES = [
  'R. Sharma',
  'V. Kohli',
  'S. Gill',
  'S. Yadav',
  'H. Pandya',
  'R. Pant',
  'T. Head',
  'M. Marsh',
  'S. Smith',
  'G. Maxwell',
  'M. Stoinis',
  'P. Cummins',
];

const activeSimulators = new Map();
const startingSimulators = new Map();
let onBallCommitted = null;
let onInningsCompleted = null;
let leaderCoordinator = null;

export function setLeaderCoordinator(coordinator) {
  leaderCoordinator =
    coordinator && typeof coordinator.acquireOrRenew === 'function'
      ? coordinator
      : null;
}

export function setBallCommittedHandler(handler) {
  onBallCommitted = typeof handler === 'function' ? handler : null;
}

export function setInningsCompletedHandler(handler) {
  onInningsCompleted = typeof handler === 'function' ? handler : null;
}

function notifyInningsCompleted(prevMatch, updatedMatch) {
  if (!onInningsCompleted || !updatedMatch) return;
  const completedInnings = detectCompletedInnings(prevMatch, updatedMatch);
  if (!completedInnings) return;
  try {
    onInningsCompleted(updatedMatch, completedInnings);
  } catch (error) {
    logEvent('error', 'simulator_innings_summary_listener_failed', {
      matchId: updatedMatch.matchId,
      innings: completedInnings,
      name: error?.name,
      message: error?.message,
    });
  }
}

function notifyBallCommitted(matchId, ballDoc, matchSnapshot = null) {
  if (!onBallCommitted || !ballDoc) return;
  try {
    onBallCommitted(matchId, ballDoc, matchSnapshot);
  } catch (error) {
    logEvent('error', 'simulator_ball_listener_failed', {
      matchId,
      seq: ballDoc?.seq,
      name: error?.name,
      message: error?.message,
    });
  }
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

export function isLegalDelivery(delivery) {
  const type = delivery?.extras?.type || 'none';
  return type !== 'wide' && type !== 'no_ball' && type !== 'penalty';
}

export function generateDelivery(match, nextSeq, rng = Math.random, nowMs = Date.now()) {
  const roll = rng();
  const over = match.scoreboard.overs;
  // Legal deliveries occupy slots 1..6; wides/no-balls stay at the current slot.
  const ball = Math.min(6, match.scoreboard.balls + 1);

  let runs = 0;
  let extras = { type: 'none', runs: 0 };
  let wicket = { isWicket: false, kind: 'none', playerOut: '' };
  let commentary = '';

  if (roll < 0.26) {
    commentary = 'Dot ball. Tight line outside off, defended cleanly.';
  } else if (roll < 0.54) {
    runs = 1;
    commentary = 'Driven to mid-off for a quick single.';
  } else if (roll < 0.64) {
    runs = 2;
    commentary = 'Worked into the gap on the leg side for a couple.';
  } else if (roll < 0.66) {
    runs = 3;
    commentary = 'Timed past cover; they hustle back for three.';
  } else if (roll < 0.78) {
    runs = 4;
    commentary = 'FOUR! Cracked through extra cover to the rope.';
  } else if (roll < 0.84) {
    runs = 6;
    commentary = 'SIX! Launched deep over mid-wicket into the stands.';
  } else if (roll < 0.89) {
    const kind = WICKET_KINDS[Math.floor(rng() * WICKET_KINDS.length) % WICKET_KINDS.length];
    const playerOut =
      BATTER_NAMES[Math.floor(rng() * BATTER_NAMES.length) % BATTER_NAMES.length];
    wicket = { isWicket: true, kind, playerOut };
    commentary = `WICKET! ${playerOut} is out (${kind.replace('_', ' ')}).`;
  } else if (roll < 0.93) {
    const isLegBye = rng() < 0.6;
    const extraRuns = rng() < 0.75 ? 1 : 2;
    extras = { type: isLegBye ? 'leg_bye' : 'bye', runs: extraRuns };
    commentary = `${extraRuns} ${isLegBye ? 'leg bye' : 'bye'}${extraRuns > 1 ? 's' : ''} taken.`;
  } else if (roll < 0.97) {
    extras = { type: 'wide', runs: 1 };
    commentary = 'Wide down the leg side. Extra delivery to come.';
  } else {
    const batRoll = rng();
    runs = batRoll < 0.5 ? 0 : batRoll < 0.85 ? 1 : 4;
    extras = { type: 'no_ball', runs: 1 };
    commentary =
      runs > 0
        ? `No ball! Overstepped and hit for ${runs}.`
        : 'No ball! Overstepped the popping crease.';
  }

  return {
    match: match._id,
    seq: nextSeq,
    innings: match.currentInnings,
    over,
    ball,
    runs,
    extras,
    wicket,
    commentary,
    timestamp: new Date(nowMs),
  };
}

function buildResultText({
  battingTeam,
  bowlingTeam,
  runs,
  wickets,
  target,
}) {
  if (target !== null && runs >= target) {
    const wicketsLeft = 10 - wickets;
    return `${battingTeam} won by ${wicketsLeft} ${wicketsLeft === 1 ? 'wicket' : 'wickets'}`;
  }

  if (target !== null && runs === target - 1) {
    return 'Match tied';
  }

  const runsMargin = target !== null ? target - 1 - runs : 0;
  return `${bowlingTeam} won by ${runsMargin} ${runsMargin === 1 ? 'run' : 'runs'}`;
}

export function applyDeliveryToMatch(match, delivery) {
  const sb = match.scoreboard;
  const totalRunsOnBall = (delivery.runs || 0) + (delivery.extras?.runs || 0);
  const legal = isLegalDelivery(delivery);

  const runs = sb.runs + totalRunsOnBall;
  const wickets = delivery.wicket?.isWicket
    ? Math.min(10, sb.wickets + 1)
    : sb.wickets;

  let overs = sb.overs;
  let balls = sb.balls;
  if (legal) {
    balls += 1;
    if (balls === 6) {
      overs += 1;
      balls = 0;
    }
  }

  let status = 'live';
  let target = sb.target ?? null;
  let result = sb.result || '';
  let completedAt = match.completedAt ?? null;
  const battingTeam = sb.battingTeam || match.teams.home.shortName;
  const bowlingTeam = sb.bowlingTeam || match.teams.away.shortName;

  const isAllOut = wickets >= 10;
  const isOversComplete = overs >= match.totalOvers;
  const isChaseComplete =
    match.currentInnings === 2 && target !== null && runs >= target;

  if (match.currentInnings === 1 && (isAllOut || isOversComplete)) {
    target = runs + 1;
    status = 'innings_break';
    result = `${battingTeam} finished on ${runs}/${wickets} (${overs}.${balls}). Target: ${target}`;
  } else if (
    match.currentInnings === 2 &&
    (isChaseComplete || isAllOut || isOversComplete)
  ) {
    status = 'completed';
    completedAt = delivery.timestamp || new Date();
    result = buildResultText({ battingTeam, bowlingTeam, runs, wickets, target });
  }

  return {
    status,
    currentInnings: match.currentInnings,
    completedAt,
    scoreboard: {
      battingTeam,
      bowlingTeam,
      runs,
      wickets,
      overs,
      balls,
      target,
      lastSeq: delivery.seq,
      result,
    },
  };
}

export async function ensureDemoMatch(options = {}) {
  const totalOvers = options.totalOvers ?? DEFAULT_DEMO_OVERS;
  const seed = {
    ...DEMO_MATCH_SEED,
    totalOvers,
    scoreboard: { ...DEMO_MATCH_SEED.scoreboard },
    teams: {
      home: { ...DEMO_MATCH_SEED.teams.home },
      away: { ...DEMO_MATCH_SEED.teams.away },
    },
    startedAt: new Date(),
    completedAt: null,
  };

  try {
    const match = await Match.findOneAndUpdate(
      { matchId: DEMO_MATCH_ID },
      { $setOnInsert: seed },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: true }
    );
    return match;
  } catch (error) {
    // Handle rare concurrent upsert race via unique matchId index.
    if (error?.code === 11000) {
      const existing = await Match.findOne({ matchId: DEMO_MATCH_ID });
      if (existing) return existing;
    }
    throw error;
  }
}

async function reconcileMatchState(match) {
  const lastSeq = match.scoreboard?.lastSeq || 0;
  const pendingBalls = await Ball.find({
    match: match._id,
    seq: { $gt: lastSeq },
  })
    .sort({ seq: 1 })
    .lean();

  if (pendingBalls.length === 0) {
    return match;
  }

  let current = match.toObject ? match.toObject() : { ...match };
  for (const ball of pendingBalls) {
    const patch = applyDeliveryToMatch(current, ball);
    const updated = await Match.findOneAndUpdate(
      { _id: match._id, 'scoreboard.lastSeq': current.scoreboard.lastSeq || 0 },
      { $set: patch },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      // Another worker/tick already advanced the match state.
      return Match.findById(match._id);
    }
    await settlePredictionsAfterBall(current, updated, ball).catch((error) => {
      logEvent('error', 'prediction_settlement_failed', {
        matchId: match.matchId,
        seq: ball?.seq,
        name: error?.name,
        message: error?.message,
      });
    });
    notifyBallCommitted(match.matchId, ball, updated);
    notifyInningsCompleted(current, updated);
    current = updated.toObject();
  }

  logEvent('info', 'simulator_state_reconciled', {
    matchId: match.matchId,
    replayedCount: pendingBalls.length,
    lastSeq: current.scoreboard.lastSeq,
  });

  return Match.findById(match._id);
}

function getRequiredDelayMsAfterBall(match, ball, intervalMs, overBreakMs) {
  const sb = match?.scoreboard || {};
  // Check isLegalDelivery so a wide/no-ball bowled at the start of the new over
  // (where overs > 0 && balls === 0 still holds) never triggers a second over break.
  const completedOverBreak =
    isLegalDelivery(ball) &&
    (sb.overs || 0) > 0 &&
    (sb.balls || 0) === 0;

  return completedOverBreak ? Math.max(intervalMs, overBreakMs) : intervalMs;
}

export async function runSimulationStep(rawMatchId, options = {}) {
  const nowFn = options.nowFn ?? Date.now;
  const stepStartMs = nowFn();
  const matchId = normalizeMatchId(rawMatchId);
  const timingMs = {
    fetchMatchMs: 0,
    reconcileMs: 0,
    latestBallLookupMs: 0,
    ballWriteMs: 0,
    matchUpdateMs: 0,
    settleMs: 0,
  };

  let match = options.prefetchedMatch ?? null;
  if (!match) {
    const tFetch = nowFn();
    match = await Match.findOne({ matchId });
    timingMs.fetchMatchMs = nowFn() - tFetch;
  }
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const hasPrefetchedLastBall = Object.prototype.hasOwnProperty.call(
    options,
    'prefetchedLastBall'
  );
  const prefetchedLastBall = hasPrefetchedLastBall
    ? options.prefetchedLastBall
    : undefined;
  const initialLastSeq = match.scoreboard?.lastSeq || 0;

  // Skip the pending-ball scan only when we already fetched the latest ball and
  // verified its seq does not exceed the scoreboard's persisted lastSeq.
  const needsReconcile =
    !hasPrefetchedLastBall ||
    Boolean(prefetchedLastBall && prefetchedLastBall.seq > initialLastSeq);

  if (needsReconcile) {
    const tReconcile = nowFn();
    match = await reconcileMatchState(match);
    timingMs.reconcileMs = nowFn() - tReconcile;
    if (!match) {
      throw new AppError(404, 'Match not found');
    }
  }

  const prevLastSeq = match.scoreboard.lastSeq || 0;

  if (match.status === 'innings_break') {
    const tUpdate = nowFn();
    const updated = await Match.findOneAndUpdate(
      { _id: match._id, status: 'innings_break', 'scoreboard.lastSeq': prevLastSeq },
      {
        $set: {
          status: 'live',
          currentInnings: 2,
          'scoreboard.battingTeam': match.teams.away.shortName,
          'scoreboard.bowlingTeam': match.teams.home.shortName,
          'scoreboard.runs': 0,
          'scoreboard.wickets': 0,
          'scoreboard.overs': 0,
          'scoreboard.balls': 0,
          'scoreboard.result': '',
        },
      },
      { returnDocument: 'after', runValidators: true }
    );
    timingMs.matchUpdateMs = nowFn() - tUpdate;
    logEvent('info', 'simulator_innings_started', {
      matchId: match.matchId,
      innings: 2,
      target: updated?.scoreboard?.target ?? match.scoreboard.target,
      timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
    });
    return {
      action: 'innings_started',
      match: updated ?? match,
      ball: null,
      timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
    };
  }

  if (match.status === 'completed' || match.status === 'abandoned') {
    await voidAllPendingPredictions(match._id, match.cycleStartSeq || 0).catch(
      (error) => {
        logEvent('error', 'prediction_void_failed', {
          matchId: match.matchId,
          name: error?.name,
          message: error?.message,
        });
      }
    );
    const tUpdate = nowFn();
    const updated = await Match.findOneAndUpdate(
      { _id: match._id, status: match.status, 'scoreboard.lastSeq': prevLastSeq },
      {
        $set: {
          status: 'live',
          currentInnings: 1,
          cycleStartSeq: prevLastSeq,
          startedAt: new Date(nowFn()),
          completedAt: null,
          'scoreboard.battingTeam': match.teams.home.shortName,
          'scoreboard.bowlingTeam': match.teams.away.shortName,
          'scoreboard.runs': 0,
          'scoreboard.wickets': 0,
          'scoreboard.overs': 0,
          'scoreboard.balls': 0,
          'scoreboard.target': null,
          'scoreboard.result': '',
        },
      },
      { returnDocument: 'after', runValidators: true }
    );
    timingMs.matchUpdateMs = nowFn() - tUpdate;
    logEvent('info', 'simulator_cycle_restarted', {
      matchId: match.matchId,
      preservedLastSeq: prevLastSeq,
      timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
    });
    return {
      action: 'cycle_restarted',
      match: updated ?? match,
      ball: null,
      timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
    };
  }

  let latestSeq = prefetchedLastBall?.seq || 0;
  if (!hasPrefetchedLastBall) {
    const tLatest = nowFn();
    const latestBall = await Ball.findOne({ match: match._id })
      .sort({ seq: -1 })
      .select('seq')
      .lean();
    timingMs.latestBallLookupMs = nowFn() - tLatest;
    latestSeq = latestBall?.seq || 0;
  }
  const nextSeq = Math.max(prevLastSeq, latestSeq) + 1;

  const delivery = options.delivery
    ? {
        ...options.delivery,
        match: match._id,
        seq: nextSeq,
        innings: options.delivery.innings ?? match.currentInnings,
        over: options.delivery.over ?? match.scoreboard.overs,
        ball: options.delivery.ball ?? Math.min(6, match.scoreboard.balls + 1),
        timestamp: options.delivery.timestamp ?? new Date(nowFn()),
      }
    : generateDelivery(match, nextSeq, options.rng, nowFn());

  let savedBall;
  const tBallWrite = nowFn();
  try {
    savedBall = await Ball.create(delivery);
  } catch (error) {
    timingMs.ballWriteMs = nowFn() - tBallWrite;
    if (error?.code === 11000) {
      logEvent('error', 'simulator_seq_conflict', {
        matchId: match.matchId,
        attemptedSeq: nextSeq,
        timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
      });
      return {
        action: 'seq_conflict',
        match,
        ball: null,
        timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
      };
    }
    throw error;
  }
  timingMs.ballWriteMs = nowFn() - tBallWrite;

  const patch = applyDeliveryToMatch(match, savedBall.toObject());
  const tMatchUpdate = nowFn();
  const updatedMatch = await Match.findOneAndUpdate(
    { _id: match._id, 'scoreboard.lastSeq': prevLastSeq },
    { $set: patch },
    { returnDocument: 'after', runValidators: true }
  );
  timingMs.matchUpdateMs = nowFn() - tMatchUpdate;

  if (!updatedMatch) {
    // Ball persisted safely; next step will reconcile it without losing or duplicating seq.
    logEvent('error', 'simulator_scoreboard_update_deferred', {
      matchId: match.matchId,
      seq: savedBall.seq,
      expectedLastSeq: prevLastSeq,
      timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
    });
    return {
      action: 'deferred_reconcile',
      match,
      ball: savedBall,
      timingMs: { ...timingMs, totalStepMs: nowFn() - stepStartMs },
    };
  }

  const tSettle = nowFn();
  await settlePredictionsAfterBall(match, updatedMatch, savedBall).catch(
    (error) => {
      logEvent('error', 'prediction_settlement_failed', {
        matchId: match.matchId,
        seq: savedBall?.seq,
        name: error?.name,
        message: error?.message,
      });
    }
  );
  timingMs.settleMs = nowFn() - tSettle;

  const totalStepMs = nowFn() - stepStartMs;
  logEvent('info', 'simulator_delivery_recorded', {
    matchId: match.matchId,
    seq: savedBall.seq,
    innings: savedBall.innings,
    over: `${updatedMatch.scoreboard.overs}.${updatedMatch.scoreboard.balls}`,
    score: `${updatedMatch.scoreboard.runs}/${updatedMatch.scoreboard.wickets}`,
    status: updatedMatch.status,
    timingMs: { ...timingMs, totalStepMs },
  });

  notifyBallCommitted(match.matchId, savedBall, updatedMatch);
  notifyInningsCompleted(match, updatedMatch);

  return {
    action: 'delivery_recorded',
    match: updatedMatch,
    ball: savedBall,
    timingMs: { ...timingMs, totalStepMs },
  };
}

export function getNextDeliveryDelayMs(match, lastBall, options = {}) {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const overBreakMs = options.overBreakMs ?? DEFAULT_OVER_BREAK_MS;
  const nowMs = options.nowMs ?? Date.now();

  if (!match || !lastBall) {
    return 0;
  }

  const cycleStartSeq = Number.isInteger(match.cycleStartSeq)
    ? match.cycleStartSeq
    : 0;
  // No balls bowled yet in the current cycle or current innings: ready immediately.
  if (lastBall.seq <= cycleStartSeq) {
    return 0;
  }
  if (match.status === 'live' && lastBall.innings !== match.currentInnings) {
    return 0;
  }

  const sb = match.scoreboard || {};
  const requiredDelayMs = getRequiredDelayMsAfterBall(
    match,
    lastBall,
    intervalMs,
    overBreakMs
  );
  const lastTs = lastBall.timestamp
    ? new Date(lastBall.timestamp).getTime()
    : 0;
  if (!Number.isFinite(lastTs) || lastTs <= 0) {
    return 0;
  }

  const elapsedMs = Math.max(0, nowMs - lastTs);
  return Math.max(0, requiredDelayMs - elapsedMs);
}

export function getSimulatorStatus(rawMatchId) {
  const matchId = normalizeMatchId(rawMatchId);
  const state = activeSimulators.get(matchId);
  if (!state) {
    return {
      matchId,
      running: false,
      intervalMs: null,
      overBreakMs: null,
    };
  }
  return {
    matchId,
    running: true,
    intervalMs: state.intervalMs,
    overBreakMs: state.overBreakMs,
    inFlight: state.inFlight,
  };
}

export async function startSimulator(rawMatchId = DEMO_MATCH_ID, options = {}) {
  const matchId = normalizeMatchId(rawMatchId);
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const overBreakMs = options.overBreakMs ?? DEFAULT_OVER_BREAK_MS;
  const leaseRenewMs =
    options.leaseRenewMs ??
    Math.min(DEFAULT_LEASE_RENEW_MS, Math.max(20, Math.floor(intervalMs / 2)));
  const nowFn = options.nowFn ?? Date.now;
  const setTimeoutFn = options.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;

  // Atomic per-match startup guard prevents duplicate timers from concurrent start calls
  // and allows stopSimulator/stopAllSimulators to cancel an in-flight startup cleanly.
  const inFlightStart = startingSimulators.get(matchId);
  if (inFlightStart) {
    const startResult = await inFlightStart.promise;
    const existing = activeSimulators.get(matchId);
    if (existing) {
      return {
        matchId,
        status: 'already_running',
        running: true,
        intervalMs: existing.intervalMs,
        overBreakMs: existing.overBreakMs,
        match: startResult.match,
      };
    }
    return startResult;
  }

  const startupEntry = { promise: null, cancelled: false };
  const startPromise = (async () => {
    const match = await Match.findOne({ matchId }).select('-__v').lean();
    if (!match) {
      throw new AppError(404, 'Match not found');
    }

    if (startupEntry.cancelled) {
      logEvent('info', 'simulator_start_cancelled', { matchId });
      return {
        matchId,
        status: 'stopped',
        running: false,
        intervalMs: null,
        overBreakMs: null,
        match,
      };
    }

    const existing = activeSimulators.get(matchId);
    if (existing) {
      return {
        matchId,
        status: 'already_running',
        running: true,
        intervalMs: existing.intervalMs,
        overBreakMs: existing.overBreakMs,
        match,
      };
    }

    const state = {
      timer: null,
      stopped: false,
      inFlight: false,
      currentTickPromise: null,
      intervalMs,
      overBreakMs,
      leaseRenewMs,
      wasLeader: false,
      nextDueAtMs: null,
      matchObjectId: match._id,
      clearTimeoutFn,
    };

    const scheduleNext = (delayMs) => {
      if (state.stopped) return;
      if (state.timer !== null) {
        state.clearTimeoutFn(state.timer);
        state.timer = null;
      }
      const clampedDelay = Math.max(0, delayMs);
      const wakeDelay = leaderCoordinator
        ? Math.min(clampedDelay, state.leaseRenewMs)
        : clampedDelay;
      state.timer = setTimeoutFn(() => {
        state.timer = null;
        executeTick();
      }, wakeDelay);
    };

    const executeTick = () => {
      if (state.stopped || state.inFlight) return;
      state.inFlight = true;
      const tickStartMs = nowFn();
      const targetDueAtMs = state.nextDueAtMs;
      let nextDelayMs = state.intervalMs;
      let leaseMs = 0;
      let fetchMs = 0;
      let tickAction = 'idle';
      let driftMs = null;

      state.currentTickPromise = (async () => {
        // Intermediate lease-renewal wake: renew lease without hitting MongoDB.
        if (
          leaderCoordinator &&
          state.wasLeader &&
          state.nextDueAtMs !== null &&
          tickStartMs < state.nextDueAtMs
        ) {
          const tLease = nowFn();
          const isLeader = await leaderCoordinator.acquireOrRenew(matchId);
          leaseMs = nowFn() - tLease;
          if (!isLeader) {
            state.wasLeader = false;
            state.nextDueAtMs = null;
            nextDelayMs = state.leaseRenewMs;
            tickAction = 'lease_lost';
            return;
          }
          nextDelayMs = Math.max(0, state.nextDueAtMs - nowFn());
          tickAction = 'lease_renewed';
          return;
        }

        let currentMatch = null;
        let lastBall = null;

        if (leaderCoordinator && !state.wasLeader) {
          // Standby instance: acquire lease before querying MongoDB.
          const tLease = nowFn();
          const isLeader = await leaderCoordinator.acquireOrRenew(matchId);
          leaseMs = nowFn() - tLease;
          if (!isLeader) {
            state.wasLeader = false;
            state.nextDueAtMs = null;
            nextDelayMs = state.leaseRenewMs;
            tickAction = 'not_leader';
            return;
          }
          state.wasLeader = true;

          const tFetch = nowFn();
          const [matchOutcome, ballOutcome] = await Promise.allSettled([
            Match.findOne({ matchId }).select('-__v').lean(),
            state.matchObjectId
              ? Ball.findOne({ match: state.matchObjectId })
                  .sort({ seq: -1 })
                  .select('seq innings extras.type timestamp')
                  .lean()
              : Promise.resolve(null),
          ]);
          fetchMs = nowFn() - tFetch;
          if (matchOutcome.status === 'rejected') throw matchOutcome.reason;
          if (ballOutcome.status === 'rejected') throw ballOutcome.reason;
          currentMatch = matchOutcome.value;
          lastBall = ballOutcome.value;
        } else {
          // Active leader on a due delivery tick (or single-instance mode):
          // run lease renewal and MongoDB reads in parallel to avoid stacking RTTs.
          // Use allSettled so simultaneous Redis/Mongo rejections never leak unhandled rejections.
          const tParallel = nowFn();
          const leasePromise = leaderCoordinator
            ? (async () => {
                const tLease = nowFn();
                try {
                  return await leaderCoordinator.acquireOrRenew(matchId);
                } finally {
                  leaseMs = nowFn() - tLease;
                }
              })()
            : Promise.resolve(true);
          const matchPromise = Match.findOne({ matchId }).select('-__v').lean();
          const ballPromise = state.matchObjectId
            ? Ball.findOne({ match: state.matchObjectId })
                .sort({ seq: -1 })
                .select('seq innings extras.type timestamp')
                .lean()
            : Promise.resolve(null);

          const [leaseOutcome, matchOutcome, ballOutcome] =
            await Promise.allSettled([leasePromise, matchPromise, ballPromise]);
          fetchMs = nowFn() - tParallel;

          if (leaseOutcome.status === 'rejected') {
            state.wasLeader = false;
            throw leaseOutcome.reason;
          }
          if (!leaseOutcome.value) {
            state.wasLeader = false;
            state.nextDueAtMs = null;
            nextDelayMs = state.leaseRenewMs;
            tickAction = 'lease_lost';
            return;
          }
          state.wasLeader = true;
          if (matchOutcome.status === 'rejected') throw matchOutcome.reason;
          if (ballOutcome.status === 'rejected') throw ballOutcome.reason;
          currentMatch = matchOutcome.value;
          lastBall = ballOutcome.value;
        }

        if (!currentMatch) {
          state.nextDueAtMs = null;
          nextDelayMs = state.intervalMs;
          tickAction = 'match_missing';
          return;
        }

        state.matchObjectId = currentMatch._id;

        const nowAfterFetch = nowFn();
        const waitMs = getNextDeliveryDelayMs(currentMatch, lastBall, {
          intervalMs: state.intervalMs,
          overBreakMs: state.overBreakMs,
          nowMs: nowAfterFetch,
        });

        if (waitMs > 0) {
          state.nextDueAtMs = nowAfterFetch + waitMs;
          nextDelayMs = waitMs;
          tickAction = 'waiting';
          return;
        }

        // Anchor to targetDueAtMs only when the tick fired on/after that slot;
        // if an early lease-check wake discovers a delivery is already due, anchor to tickStartMs.
        const slotDueAtMs =
          targetDueAtMs !== null && targetDueAtMs <= tickStartMs
            ? targetDueAtMs
            : tickStartMs;
        const stepResult = await runSimulationStep(matchId, {
          prefetchedMatch: currentMatch,
          prefetchedLastBall: lastBall,
          nowFn,
          rng: options.rng,
        });
        if (state.stopped) return;

        tickAction = stepResult?.action || 'unknown';
        const afterStepMs = nowFn();

        if (stepResult?.action === 'delivery_recorded' && stepResult?.ball) {
          const requiredDelayMs = getRequiredDelayMsAfterBall(
            stepResult.match,
            stepResult.ball,
            state.intervalMs,
            state.overBreakMs
          );
          const ballTs = stepResult.ball.timestamp
            ? new Date(stepResult.ball.timestamp).getTime()
            : afterStepMs;
          driftMs = Number.isFinite(ballTs) ? ballTs - slotDueAtMs : null;
          // Anchor next delivery to the fixed cadence rather than after post-write work.
          // Clamp to >= afterStepMs so slow ticks never overlap or burst catch-up deliveries.
          state.nextDueAtMs = Math.max(afterStepMs, slotDueAtMs + requiredDelayMs);
          nextDelayMs = Math.max(0, state.nextDueAtMs - afterStepMs);
        } else if (
          stepResult?.action === 'innings_started' ||
          stepResult?.action === 'cycle_restarted'
        ) {
          state.nextDueAtMs = afterStepMs;
          nextDelayMs = 0;
        } else if (stepResult?.action === 'deferred_reconcile') {
          state.nextDueAtMs = null;
          nextDelayMs = Math.min(250, state.intervalMs);
        } else {
          state.nextDueAtMs = null;
          nextDelayMs = state.intervalMs;
        }

        logEvent('info', 'simulator_tick_timing', {
          matchId,
          action: tickAction,
          leaseMs,
          fetchMs,
          totalTickMs: afterStepMs - tickStartMs,
          scheduleDelayMs: nextDelayMs,
          ...(driftMs !== null ? { driftMs } : {}),
        });
      })()
        .catch((error) => {
          state.nextDueAtMs = null;
          logEvent('error', 'simulator_tick_failed', {
            matchId,
            name: error?.name,
            code: error?.code,
            message: error?.message,
          });
          nextDelayMs = state.intervalMs;
        })
        .finally(() => {
          state.inFlight = false;
          state.currentTickPromise = null;
          if (!state.stopped) {
            scheduleNext(nextDelayMs);
          }
        });
    };

    state.nextDueAtMs = nowFn() + intervalMs;
    activeSimulators.set(matchId, state);
    scheduleNext(intervalMs);

    logEvent('info', 'simulator_started', {
      matchId,
      intervalMs,
      overBreakMs,
    });

    return {
      matchId,
      status: 'started',
      running: true,
      intervalMs,
      overBreakMs,
      match,
    };
  })();

  startupEntry.promise = startPromise;
  startingSimulators.set(matchId, startupEntry);
  try {
    return await startPromise;
  } finally {
    if (startingSimulators.get(matchId) === startupEntry) {
      startingSimulators.delete(matchId);
    }
  }
}

export async function stopSimulator(rawMatchId) {
  const matchId = normalizeMatchId(rawMatchId);
  let cancelledStartup = false;

  const inFlightStart = startingSimulators.get(matchId);
  if (inFlightStart) {
    inFlightStart.cancelled = true;
    cancelledStartup = true;
    await inFlightStart.promise.catch(() => {});
  }

  const state = activeSimulators.get(matchId);
  if (!state) {
    return cancelledStartup;
  }

  state.stopped = true;
  if (state.timer !== null) {
    (state.clearTimeoutFn || clearTimeout)(state.timer);
    state.timer = null;
  }
  activeSimulators.delete(matchId);

  if (state.currentTickPromise) {
    await state.currentTickPromise;
  }

  if (leaderCoordinator && typeof leaderCoordinator.release === 'function') {
    await leaderCoordinator.release(matchId).catch(() => {});
  }

  logEvent('info', 'simulator_stopped', { matchId });
  return true;
}

export async function stopAllSimulators() {
  const matchIds = new Set([
    ...activeSimulators.keys(),
    ...startingSimulators.keys(),
  ]);
  await Promise.all(Array.from(matchIds).map((id) => stopSimulator(id)));
}
