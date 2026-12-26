import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import { AppError } from '../utils/AppError.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
export const DEFAULT_BALLS_LIMIT = 100;
export const MAX_BALLS_LIMIT = 200;
const NON_NEGATIVE_INT_REGEX = /^\d+$/;

function normalizeMatchId(rawId) {
  return typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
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

function parseSince(rawSince) {
  if (rawSince === undefined) {
    return 0;
  }

  if (
    typeof rawSince !== 'string' ||
    !NON_NEGATIVE_INT_REGEX.test(rawSince) ||
    !Number.isSafeInteger(Number(rawSince))
  ) {
    throw new AppError(400, 'Validation failed', [
      { field: 'since', message: 'since must be a non-negative integer' },
    ]);
  }

  return Number(rawSince);
}

export async function listMatches(query = {}) {
  const { page, limit } = parsePagination(query);
  const skip = (page - 1) * limit;

  const [matches, total] = await Promise.all([
    Match.find({})
      .sort({ updatedAt: -1, matchId: 1 })
      .skip(skip)
      .limit(limit)
      .select('-__v')
      .lean(),
    Match.countDocuments({}),
  ]);

  return {
    matches,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

export async function getMatchById(rawMatchId) {
  const matchId = normalizeMatchId(rawMatchId);
  if (!matchId) {
    throw new AppError(404, 'Match not found');
  }

  const match = await Match.findOne({ matchId }).select('-__v').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  return { match };
}

function parseOptionalPositiveInt(rawValue, fieldName, maxValue = null) {
  if (rawValue === undefined || rawValue === '') {
    return null;
  }

  if (
    typeof rawValue !== 'string' ||
    !NON_NEGATIVE_INT_REGEX.test(rawValue) ||
    !Number.isSafeInteger(Number(rawValue)) ||
    Number(rawValue) < 1 ||
    (maxValue !== null && Number(rawValue) > maxValue)
  ) {
    const constraint =
      maxValue !== null
        ? `an integer between 1 and ${maxValue}`
        : 'a positive integer';
    throw new AppError(400, 'Validation failed', [
      { field: fieldName, message: `${fieldName} must be ${constraint}` },
    ]);
  }

  return Number(rawValue);
}

function parseOptionalBoolean(rawValue, fieldName, defaultValue) {
  if (rawValue === undefined || rawValue === '') {
    return defaultValue;
  }
  if (rawValue === 'true' || rawValue === true) {
    return true;
  }
  if (rawValue === 'false' || rawValue === false) {
    return false;
  }
  throw new AppError(400, 'Validation failed', [
    { field: fieldName, message: `${fieldName} must be "true" or "false"` },
  ]);
}

export async function getMatchBallsSince(rawMatchId, rawSince, options = {}) {
  const since = parseSince(rawSince);
  const before = parseOptionalPositiveInt(
    options.before !== undefined ? String(options.before) : undefined,
    'before'
  );
  const limit =
    parseOptionalPositiveInt(
      options.limit !== undefined ? String(options.limit) : undefined,
      'limit',
      MAX_BALLS_LIMIT
    ) ?? DEFAULT_BALLS_LIMIT;
  const cycleOnly = parseOptionalBoolean(options.cycleOnly, 'cycleOnly', false);
  const matchId = normalizeMatchId(rawMatchId);

  if (!matchId) {
    throw new AppError(404, 'Match not found');
  }

  const match = await Match.findOne({ matchId })
    .select('_id cycleStartSeq')
    .lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const cycleStartSeq = Number.isInteger(match.cycleStartSeq)
    ? match.cycleStartSeq
    : 0;
  const effectiveMinSeq = cycleOnly ? cycleStartSeq : 0;

  let balls;
  let hasMore = false;
  let nextBefore = null;
  let nextSince = null;

  if (before !== null) {
    // Cursor pagination backwards: fetch the newest `limit` deliveries strictly before `before`.
    const lowerBound = Math.max(effectiveMinSeq, since);
    if (before <= lowerBound + 1) {
      balls = [];
    } else {
      const docs = await Ball.find({
        match: match._id,
        seq: { $gt: lowerBound, $lt: before },
      })
        .sort({ seq: -1 })
        .limit(limit + 1)
        .select('-__v')
        .lean();

      hasMore = docs.length > limit;
      const pageDocs = hasMore ? docs.slice(0, limit) : docs;
      balls = pageDocs.reverse();
      nextBefore = hasMore && balls.length > 0 ? balls[0].seq : null;
    }
  } else if (since === 0) {
    // Initial load: fetch the latest `limit` deliveries across all cycles (or active cycle only if cycleOnly=true).
    const docs = await Ball.find({
      match: match._id,
      seq: { $gt: effectiveMinSeq },
    })
      .sort({ seq: -1 })
      .limit(limit + 1)
      .select('-__v')
      .lean();

    hasMore = docs.length > limit;
    const pageDocs = hasMore ? docs.slice(0, limit) : docs;
    balls = pageDocs.reverse();
    nextBefore = hasMore && balls.length > 0 ? balls[0].seq : null;
  } else {
    // Incremental catch-up forward from `since` across all cycles by default (bounded to `limit`, clamped when cycleOnly=true).
    const lowerBound = Math.max(since, effectiveMinSeq);
    const docs = await Ball.find({
      match: match._id,
      seq: { $gt: lowerBound },
    })
      .sort({ seq: 1 })
      .limit(limit + 1)
      .select('-__v')
      .lean();

    hasMore = docs.length > limit;
    balls = hasMore ? docs.slice(0, limit) : docs;
    nextSince = hasMore && balls.length > 0 ? balls[balls.length - 1].seq : null;
  }

  return {
    balls,
    hasMore,
    nextBefore,
    nextSince,
    cycleStartSeq,
  };
}
