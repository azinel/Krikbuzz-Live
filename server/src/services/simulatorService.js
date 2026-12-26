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

export function generateDelivery(match, nextSeq, rng = Math.random) {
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
    timestamp: new Date(),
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

export async function runSimulationStep(rawMatchId, options = {}) {
  const matchId = normalizeMatchId(rawMatchId);
  let match = await Match.findOne({ matchId });
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  // Reconcile any persisted balls that were not yet reflected on the scoreboard.
  match = await reconcileMatchState(match);
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const prevLastSeq = match.scoreboard.lastSeq || 0;

  if (match.status === 'innings_break') {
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
    logEvent('info', 'simulator_innings_started', {
      matchId: match.matchId,
      innings: 2,
      target: updated?.scoreboard?.target ?? match.scoreboard.target,
    });
    return { action: 'innings_started', match: updated ?? match, ball: null };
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
    const updated = await Match.findOneAndUpdate(
      { _id: match._id, status: match.status, 'scoreboard.lastSeq': prevLastSeq },
      {
        $set: {
          status: 'live',
          currentInnings: 1,
          cycleStartSeq: prevLastSeq,
          startedAt: new Date(),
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
    logEvent('info', 'simulator_cycle_restarted', {
      matchId: match.matchId,
      preservedLastSeq: prevLastSeq,
    });
    return { action: 'cycle_restarted', match: updated ?? match, ball: null };
  }

  const latestBall = await Ball.findOne({ match: match._id })
    .sort({ seq: -1 })
    .select('seq')
    .lean();
  const nextSeq = Math.max(prevLastSeq, latestBall?.seq || 0) + 1;

  const delivery = options.delivery
    ? {
        ...options.delivery,
        match: match._id,
        seq: nextSeq,
        innings: options.delivery.innings ?? match.currentInnings,
        over: options.delivery.over ?? match.scoreboard.overs,
        ball: options.delivery.ball ?? Math.min(6, match.scoreboard.balls + 1),
        timestamp: options.delivery.timestamp ?? new Date(),
      }
    : generateDelivery(match, nextSeq, options.rng);

  let savedBall;
  try {
    savedBall = await Ball.create(delivery);
  } catch (error) {
    if (error?.code === 11000) {
      logEvent('error', 'simulator_seq_conflict', {
        matchId: match.matchId,
        attemptedSeq: nextSeq,
      });
      return { action: 'seq_conflict', match, ball: null };
    }
    throw error;
  }

  const patch = applyDeliveryToMatch(match, savedBall.toObject());
  const updatedMatch = await Match.findOneAndUpdate(
    { _id: match._id, 'scoreboard.lastSeq': prevLastSeq },
    { $set: patch },
    { returnDocument: 'after', runValidators: true }
  );

  if (!updatedMatch) {
    // Ball persisted safely; next step will reconcile it without losing or duplicating seq.
    logEvent('error', 'simulator_scoreboard_update_deferred', {
      matchId: match.matchId,
      seq: savedBall.seq,
      expectedLastSeq: prevLastSeq,
    });
    return { action: 'deferred_reconcile', match, ball: savedBall };
  }

  logEvent('info', 'simulator_delivery_recorded', {
    matchId: match.matchId,
    seq: savedBall.seq,
    innings: savedBall.innings,
    over: `${updatedMatch.scoreboard.overs}.${updatedMatch.scoreboard.balls}`,
    score: `${updatedMatch.scoreboard.runs}/${updatedMatch.scoreboard.wickets}`,
    status: updatedMatch.status,
  });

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

  notifyBallCommitted(match.matchId, savedBall, updatedMatch);
  notifyInningsCompleted(match, updatedMatch);

  return { action: 'delivery_recorded', match: updatedMatch, ball: savedBall };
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
  // Check isLegalDelivery so a wide/no-ball bowled at the start of the new over
  // (where overs > 0 && balls === 0 still holds) never triggers a second over break.
  const completedOverBreak =
    isLegalDelivery(lastBall) &&
    (sb.overs || 0) > 0 &&
    (sb.balls || 0) === 0;

  const requiredDelayMs = completedOverBreak
    ? Math.max(intervalMs, overBreakMs)
    : intervalMs;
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
    };

    const scheduleNext = (delayMs) => {
      if (state.stopped) return;
      if (state.timer !== null) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      const clampedDelay = Math.max(0, delayMs);
      const wakeDelay = leaderCoordinator
        ? Math.min(clampedDelay, state.leaseRenewMs)
        : clampedDelay;
      state.timer = setTimeout(() => {
        state.timer = null;
        executeTick();
      }, wakeDelay);
    };

    const executeTick = () => {
      if (state.stopped || state.inFlight) return;
      state.inFlight = true;
      let nextDelayMs = state.intervalMs;

      state.currentTickPromise = (async () => {
        if (leaderCoordinator) {
          const isLeader = await leaderCoordinator.acquireOrRenew(matchId);
          if (!isLeader) {
            nextDelayMs = state.leaseRenewMs;
            return;
          }
        }

        const currentMatch = await Match.findOne({ matchId })
          .select('_id status currentInnings cycleStartSeq scoreboard.overs scoreboard.balls scoreboard.lastSeq')
          .lean();

        if (!currentMatch) {
          nextDelayMs = state.intervalMs;
          return;
        }

        const lastBall = await Ball.findOne({ match: currentMatch._id })
          .sort({ seq: -1 })
          .select('seq innings extras.type timestamp')
          .lean();

        const waitMs = getNextDeliveryDelayMs(currentMatch, lastBall, {
          intervalMs: state.intervalMs,
          overBreakMs: state.overBreakMs,
        });

        if (waitMs > 0) {
          nextDelayMs = waitMs;
          return;
        }

        const stepResult = await runSimulationStep(matchId);
        if (state.stopped) return;

        if (stepResult?.ball) {
          nextDelayMs = getNextDeliveryDelayMs(stepResult.match, stepResult.ball, {
            intervalMs: state.intervalMs,
            overBreakMs: state.overBreakMs,
          });
        } else if (
          stepResult?.action === 'innings_started' ||
          stepResult?.action === 'cycle_restarted'
        ) {
          nextDelayMs = 0;
        } else {
          nextDelayMs = state.intervalMs;
        }
      })()
        .catch((error) => {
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
    clearTimeout(state.timer);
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
