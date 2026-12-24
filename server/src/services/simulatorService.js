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

export function getSimulatorStatus(rawMatchId) {
  const matchId = normalizeMatchId(rawMatchId);
  const state = activeSimulators.get(matchId);
  if (!state) {
    return { matchId, running: false, intervalMs: null };
  }
  return {
    matchId,
    running: true,
    intervalMs: state.intervalMs,
    inFlight: state.inFlight,
  };
}

export async function startSimulator(rawMatchId = DEMO_MATCH_ID, options = {}) {
  const matchId = normalizeMatchId(rawMatchId);
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;

  const match = await Match.findOne({ matchId }).select('-__v').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const existing = activeSimulators.get(matchId);
  if (existing) {
    return {
      matchId,
      status: 'already_running',
      running: true,
      intervalMs: existing.intervalMs,
      match,
    };
  }

  const state = {
    timer: null,
    inFlight: false,
    currentTickPromise: null,
    intervalMs,
  };

  const executeTick = () => {
    if (state.inFlight) return;
    state.inFlight = true;
    state.currentTickPromise = (async () => {
      if (leaderCoordinator) {
        const isLeader = await leaderCoordinator.acquireOrRenew(matchId);
        if (!isLeader) {
          return;
        }
      }
      await runSimulationStep(matchId);
    })()
      .catch((error) => {
        logEvent('error', 'simulator_tick_failed', {
          matchId,
          name: error?.name,
          code: error?.code,
          message: error?.message,
        });
      })
      .finally(() => {
        state.inFlight = false;
        state.currentTickPromise = null;
      });
  };

  state.timer = setInterval(executeTick, intervalMs);
  activeSimulators.set(matchId, state);

  logEvent('info', 'simulator_started', { matchId, intervalMs });

  return {
    matchId,
    status: 'started',
    running: true,
    intervalMs,
    match,
  };
}

export async function stopSimulator(rawMatchId) {
  const matchId = normalizeMatchId(rawMatchId);
  const state = activeSimulators.get(matchId);
  if (!state) {
    return false;
  }

  clearInterval(state.timer);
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
  const matchIds = Array.from(activeSimulators.keys());
  await Promise.all(matchIds.map((id) => stopSimulator(id)));
}
