import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import { AppError } from '../utils/AppError.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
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

export async function getMatchBallsSince(rawMatchId, rawSince) {
  const since = parseSince(rawSince);
  const matchId = normalizeMatchId(rawMatchId);

  if (!matchId) {
    throw new AppError(404, 'Match not found');
  }

  const match = await Match.findOne({ matchId }).select('_id').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const balls = await Ball.find({
    match: match._id,
    seq: { $gt: since },
  })
    .sort({ seq: 1 })
    .select('-__v')
    .lean();

  return { balls };
}
