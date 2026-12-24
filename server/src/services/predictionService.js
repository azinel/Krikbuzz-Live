import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import Prediction from '../models/Prediction.js';
import { AppError } from '../utils/AppError.js';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'];
export const EXACT_MATCH_POINTS = 10;
export const ADJACENT_MATCH_POINTS = 3;
export const WRONG_MATCH_POINTS = 0;

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const NON_NEGATIVE_INT_REGEX = /^\d+$/;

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

function getMaxInningsForFormat(format) {
  return format === 'TEST' ? 4 : 2;
}

export function runsToBucket(totalRuns) {
  if (totalRuns <= 5) return '0-5';
  if (totalRuns <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predictedBucket, actualBucket) {
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predictedBucket);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actualBucket);

  if (predictedIdx === -1 || actualIdx === -1) {
    throw new Error('Invalid prediction bucket encountered during scoring');
  }

  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) {
    return { points: EXACT_MATCH_POINTS, status: 'won' };
  }
  if (distance === 1) {
    return { points: ADJACENT_MATCH_POINTS, status: 'won' };
  }
  return { points: WRONG_MATCH_POINTS, status: 'lost' };
}

function validatePredictionInput({ innings, over, bucket }, match) {
  const details = [];
  const maxInnings = getMaxInningsForFormat(match.format);

  if (!Number.isInteger(innings) || innings < 1 || innings > maxInnings) {
    details.push({
      field: 'innings',
      message: `innings must be an integer between 1 and ${maxInnings}`,
    });
  }

  if (!Number.isInteger(over) || over < 0 || over >= match.totalOvers) {
    details.push({
      field: 'over',
      message: `over must be an integer between 0 and ${match.totalOvers - 1}`,
    });
  }

  if (typeof bucket !== 'string' || !PREDICTION_BUCKETS.includes(bucket)) {
    details.push({
      field: 'bucket',
      message: `bucket must be one of: ${PREDICTION_BUCKETS.join(', ')}`,
    });
  }

  if (details.length > 0) {
    throw new AppError(400, 'Validation failed', details);
  }

  return { innings, over, bucket };
}

function parsePagination({ page, limit }) {
  const details = [];
  let parsedPage = DEFAULT_PAGE;
  let parsedLimit = DEFAULT_LIMIT;

  if (page !== undefined) {
    if (
      typeof page !== 'string' ||
      !NON_NEGATIVE_INT_REGEX.test(page) ||
      Number(page) < 1 ||
      !Number.isSafeInteger(Number(page))
    ) {
      details.push({
        field: 'page',
        message: 'page must be a positive integer',
      });
    } else {
      parsedPage = Number(page);
    }
  }

  if (limit !== undefined) {
    if (
      typeof limit !== 'string' ||
      !NON_NEGATIVE_INT_REGEX.test(limit) ||
      Number(limit) < 1 ||
      Number(limit) > MAX_LIMIT
    ) {
      details.push({
        field: 'limit',
        message: `limit must be an integer between 1 and ${MAX_LIMIT}`,
      });
    } else {
      parsedLimit = Number(limit);
    }
  }

  if (details.length > 0) {
    throw new AppError(400, 'Validation failed', details);
  }

  return { page: parsedPage, limit: parsedLimit };
}

async function assertOverNotStarted(match, innings, over) {
  if (match.status === 'completed' || match.status === 'abandoned') {
    throw new AppError(409, 'Predictions are closed for this match');
  }

  if (innings < match.currentInnings) {
    throw new AppError(409, 'Predictions are locked because this innings has ended');
  }

  if (innings === match.currentInnings) {
    if (match.status === 'innings_break') {
      throw new AppError(
        409,
        'Predictions are locked because this innings has ended'
      );
    }

    if (over < match.scoreboard.overs) {
      throw new AppError(
        409,
        'Predictions are locked because this over has already completed'
      );
    }

    if (over === match.scoreboard.overs && match.scoreboard.balls > 0) {
      throw new AppError(
        409,
        'Predictions are locked because this over has already started'
      );
    }
  }

  // Also check persisted Ball docs in the current cycle so a wide/no-ball on ball 1 locks the over.
  const cycleStartSeq = match.cycleStartSeq || 0;
  const firstBallOfOver = await Ball.findOne({
    match: match._id,
    seq: { $gt: cycleStartSeq },
    innings,
    over,
  })
    .select('_id')
    .lean();

  if (firstBallOfOver) {
    throw new AppError(
      409,
      'Predictions are locked because this over has already started'
    );
  }
}

const LEGACY_UNIQUE_KEY = JSON.stringify({
  user: 1,
  match: 1,
  innings: 1,
  over: 1,
});
const LEGACY_SETTLE_KEY = JSON.stringify({
  match: 1,
  innings: 1,
  over: 1,
  status: 1,
});

export async function ensurePredictionIndexes() {
  // Backfill legacy prediction documents before creating cycle-scoped indexes.
  try {
    const backfillResult = await Prediction.collection.updateMany(
      { cycleStartSeq: { $exists: false } },
      { $set: { cycleStartSeq: 0 } }
    );
    if (backfillResult.modifiedCount > 0) {
      logEvent('info', 'prediction_cycle_start_seq_backfilled', {
        modifiedCount: backfillResult.modifiedCount,
      });
    }
  } catch (error) {
    // NamespaceNotFound (code 26) means the collection does not exist yet.
    if (error?.code !== 26) {
      throw error;
    }
  }

  try {
    const existingIndexes = await Prediction.collection.indexes();
    for (const idx of existingIndexes) {
      const keyJson = JSON.stringify(idx.key);
      if (keyJson === LEGACY_UNIQUE_KEY || keyJson === LEGACY_SETTLE_KEY) {
        await Prediction.collection.dropIndex(idx.name);
        logEvent('info', 'prediction_legacy_index_dropped', {
          indexName: idx.name,
        });
      }
    }
  } catch (error) {
    // NamespaceNotFound (code 26) means the collection does not exist yet.
    if (error?.code !== 26) {
      throw error;
    }
  }

  await Prediction.createIndexes();
}

export async function submitPrediction({ userId, matchId: rawMatchId, input }) {
  const matchId = normalizeMatchId(rawMatchId);
  if (!matchId) {
    throw new AppError(404, 'Match not found');
  }

  const match = await Match.findOne({ matchId }).lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const cycleStartSeq = match.cycleStartSeq || 0;
  const { innings, over, bucket } = validatePredictionInput(input, match);
  await assertOverNotStarted(match, innings, over);

  let prediction;
  try {
    prediction = await Prediction.create({
      user: userId,
      match: match._id,
      cycleStartSeq,
      innings,
      over,
      bucket,
      points: 0,
      status: 'pending',
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError(
        409,
        'You have already submitted a prediction for this over'
      );
    }
    throw error;
  }

  return { prediction: prediction.toJSON() };
}

export async function settleOverPredictions(match, innings, over) {
  const cycleStartSeq = match.cycleStartSeq || 0;
  const pendingPredictions = await Prediction.find({
    match: match._id,
    cycleStartSeq,
    innings,
    over,
    status: 'pending',
  }).lean();

  if (pendingPredictions.length === 0) {
    return { settledCount: 0, totalRuns: null, actualBucket: null };
  }

  const lastSeq = match.scoreboard?.lastSeq || 0;

  const balls = await Ball.find({
    match: match._id,
    seq: { $gt: cycleStartSeq, $lte: lastSeq },
    innings,
    over,
  })
    .select('runs extras.runs')
    .lean();

  const totalRuns = balls.reduce(
    (sum, b) => sum + (b.runs || 0) + (b.extras?.runs || 0),
    0
  );
  const actualBucket = runsToBucket(totalRuns);

  let settledCount = 0;
  for (const pred of pendingPredictions) {
    const { points, status } = scorePrediction(pred.bucket, actualBucket);
    const updated = await Prediction.findOneAndUpdate(
      { _id: pred._id, cycleStartSeq, status: 'pending' },
      { $set: { status, points } },
      { returnDocument: 'after' }
    );
    if (updated) {
      settledCount += 1;
    }
  }

  if (settledCount > 0) {
    logEvent('info', 'predictions_settled', {
      matchId: match.matchId,
      cycleStartSeq,
      innings,
      over,
      totalRuns,
      actualBucket,
      settledCount,
    });
  }

  return { settledCount, totalRuns, actualBucket };
}

export async function voidUnplayedOvers(matchId, cycleStartSeq, innings, minOver) {
  const result = await Prediction.updateMany(
    {
      match: matchId,
      cycleStartSeq,
      innings,
      over: { $gte: minOver },
      status: 'pending',
    },
    {
      $set: { status: 'void', points: 0 },
    }
  );
  return result.modifiedCount || 0;
}

export async function voidAllPendingPredictions(matchId, cycleStartSeq) {
  const filter =
    cycleStartSeq !== undefined
      ? { match: matchId, cycleStartSeq, status: 'pending' }
      : { match: matchId, status: 'pending' };
  const result = await Prediction.updateMany(filter, {
    $set: { status: 'void', points: 0 },
  });
  return result.modifiedCount || 0;
}

export async function settlePredictionsAfterBall(
  prevMatch,
  updatedMatch,
  committedBall
) {
  const prevOvers = prevMatch.scoreboard?.overs || 0;
  const newOvers = updatedMatch.scoreboard?.overs || 0;
  const overCompleted = newOvers > prevOvers;

  const inningsEnded =
    (prevMatch.currentInnings === 1 && updatedMatch.status === 'innings_break') ||
    (prevMatch.currentInnings === 2 && updatedMatch.status === 'completed');

  if (overCompleted) {
    await settleOverPredictions(
      updatedMatch,
      committedBall.innings,
      committedBall.over
    );
  }

  if (inningsEnded) {
    const firstUnplayedOver = overCompleted
      ? committedBall.over + 1
      : committedBall.over;
    const cycleStartSeq = updatedMatch.cycleStartSeq || 0;
    const voidedCount = await voidUnplayedOvers(
      updatedMatch._id,
      cycleStartSeq,
      committedBall.innings,
      firstUnplayedOver
    );
    if (voidedCount > 0) {
      logEvent('info', 'predictions_voided', {
        matchId: updatedMatch.matchId,
        cycleStartSeq,
        innings: committedBall.innings,
        fromOver: firstUnplayedOver,
        voidedCount,
      });
    }
  }
}

export async function getMatchLeaderboard(rawMatchId, query = {}) {
  const { page, limit } = parsePagination(query);
  const matchId = normalizeMatchId(rawMatchId);
  if (!matchId) {
    throw new AppError(404, 'Match not found');
  }

  const match = await Match.findOne({ matchId }).select('_id matchId').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const skip = (page - 1) * limit;

  const [aggregated] = await Prediction.aggregate([
    { $match: { match: match._id } },
    {
      $group: {
        _id: '$user',
        points: { $sum: '$points' },
        predictionCount: { $sum: 1 },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, name: 1 } }],
        as: 'userDoc',
      },
    },
    { $unwind: '$userDoc' },
    {
      $project: {
        _id: 0,
        userId: '$_id',
        name: '$userDoc.name',
        points: 1,
        predictionCount: 1,
      },
    },
    { $sort: { points: -1, name: 1, userId: 1 } },
    {
      $facet: {
        metadata: [{ $count: 'total' }],
        rows: [{ $skip: skip }, { $limit: limit }],
      },
    },
  ]);

  const total = aggregated?.metadata?.[0]?.total || 0;
  const rows = aggregated?.rows || [];

  const leaderboard = rows.map((row, index) => ({
    rank: skip + index + 1,
    name: row.name,
    points: row.points,
    predictionCount: row.predictionCount,
  }));

  return {
    matchId: match.matchId,
    leaderboard,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}
