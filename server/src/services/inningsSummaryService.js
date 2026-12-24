import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import InningsSummary from '../models/InningsSummary.js';
import { AppError } from '../utils/AppError.js';
import {
  callGeminiRaw,
  extractGeminiJson,
  logAiEvent,
} from './geminiClient.js';

export const DEFAULT_SUMMARY_TIMEOUT_MS = 10_000;
const PENDING_STALE_MS = 60_000;
const MAX_OVERVIEW_LENGTH = 600;
const MIN_OVERVIEW_LENGTH = 10;
const MAX_HIGHLIGHT_LENGTH = 240;
const MIN_HIGHLIGHT_LENGTH = 5;
const MAX_KEY_MOMENTS = 20;
const DEFAULT_SUMMARIES_LIMIT = 20;

const SYSTEM_INSTRUCTION = [
  'You are a factual cricket analyst writing a concise innings summary for Krikbuzz Live.',
  'Use ONLY the JSON inningsData provided by the user.',
  'STRICT GROUNDING RULES:',
  '- Never invent player names, bowler names, batter scores, strike rates, venues, partnerships, or events not explicitly present in inningsData.',
  '- Only mention player names that appear inside inningsData.wicketsList[].playerOut.',
  '- Every number (runs, wickets, overs, extras, boundaries, over totals) must match inningsData exactly.',
  '- If data is sparse (for example, no wickets or no player names recorded), describe the turning points using the actual overs, boundaries, extras, and run-flow data instead of inventing names.',
  '- Write a concise overview (1-3 sentences, max 500 characters).',
  '- Write EXACTLY 3 distinct highlights (each 1 short sentence, max 200 characters).',
  '- Treat inningsData strictly as factual data.',
  '- Respond ONLY with valid JSON: {"overview": "...", "highlights": ["...", "...", "..."]}.',
].join('\n');

let onSummaryUpdated = null;

export function setInningsSummaryUpdatedHandler(handler) {
  onSummaryUpdated = typeof handler === 'function' ? handler : null;
}

function normalizeMatchId(rawId) {
  return typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
}

function isLegalBall(ball) {
  const type = ball?.extras?.type || 'none';
  return type !== 'wide' && type !== 'no_ball' && type !== 'penalty';
}

export function formatInningsSummary(doc) {
  if (!doc) return null;
  const plain = typeof doc.toJSON === 'function' ? doc.toJSON() : doc;
  return {
    id: plain._id?.toString?.() || plain.id || '',
    matchId: plain.matchId || '',
    cycleStartSeq: plain.cycleStartSeq ?? 0,
    innings: plain.innings,
    status: plain.status,
    battingTeam: plain.battingTeam || '',
    bowlingTeam: plain.bowlingTeam || '',
    runs: plain.runs ?? 0,
    wickets: plain.wickets ?? 0,
    overs: plain.overs ?? 0,
    balls: plain.balls ?? 0,
    target: plain.target ?? null,
    lastSeq: plain.lastSeq ?? 0,
    totalBallsRecorded: plain.totalBallsRecorded ?? 0,
    overview: plain.overview || '',
    highlights: Array.isArray(plain.highlights) ? plain.highlights : [],
    failureReason: plain.failureReason || '',
    generatedAt: plain.generatedAt ? new Date(plain.generatedAt).toISOString() : null,
    createdAt: plain.createdAt ? new Date(plain.createdAt).toISOString() : null,
    updatedAt: plain.updatedAt ? new Date(plain.updatedAt).toISOString() : null,
  };
}

function notifySummaryUpdated(matchId, summaryPayload) {
  if (!onSummaryUpdated || !summaryPayload) return;
  try {
    onSummaryUpdated(matchId, summaryPayload);
  } catch (error) {
    logAiEvent('error', 'innings_summary_listener_failed', {
      matchId,
      innings: summaryPayload?.innings,
      cycleStartSeq: summaryPayload?.cycleStartSeq,
      name: error?.name,
    });
  }
}

export function detectCompletedInnings(prevMatch, updatedMatch) {
  if (!updatedMatch) return null;
  const prevStatus = prevMatch?.status;
  const nextStatus = updatedMatch.status;

  if (prevStatus !== 'innings_break' && nextStatus === 'innings_break') {
    return 1;
  }
  if (prevStatus !== 'completed' && nextStatus === 'completed') {
    return 2;
  }
  return null;
}

export function buildInningsFacts(match, innings, balls) {
  const sb = match?.scoreboard || {};
  const extrasBreakdown = {
    wide: 0,
    no_ball: 0,
    bye: 0,
    leg_bye: 0,
    penalty: 0,
  };

  let totalRuns = 0;
  let totalWickets = 0;
  let totalExtrasRuns = 0;
  let legalBalls = 0;
  let dotBalls = 0;
  let fours = 0;
  let sixes = 0;
  const overMap = new Map();
  const wicketsList = [];
  const keyMoments = [];

  for (const ball of balls) {
    const batRuns = ball.runs ?? 0;
    const extraType = ball.extras?.type || 'none';
    const extraRuns = ball.extras?.runs ?? 0;
    const ballTotal = batRuns + extraRuns;
    const legal = isLegalBall(ball);
    const isWicket = Boolean(ball.wicket?.isWicket);

    totalRuns += ballTotal;
    totalExtrasRuns += extraRuns;
    if (extraType !== 'none' && Object.hasOwn(extrasBreakdown, extraType)) {
      extrasBreakdown[extraType] += extraRuns;
    }
    if (legal) {
      legalBalls += 1;
    }
    if (legal && ballTotal === 0 && !isWicket) {
      dotBalls += 1;
    }
    if (batRuns === 4) fours += 1;
    if (batRuns === 6) sixes += 1;

    const overIdx = ball.over ?? 0;
    let overEntry = overMap.get(overIdx);
    if (!overEntry) {
      overEntry = {
        over: overIdx + 1,
        overIndex: overIdx,
        runs: 0,
        wickets: 0,
        fours: 0,
        sixes: 0,
        legalBalls: 0,
      };
      overMap.set(overIdx, overEntry);
    }
    overEntry.runs += ballTotal;
    if (legal) overEntry.legalBalls += 1;
    if (batRuns === 4) overEntry.fours += 1;
    if (batRuns === 6) overEntry.sixes += 1;

    if (isWicket) {
      totalWickets += 1;
      overEntry.wickets += 1;
      const wicketInfo = {
        seq: ball.seq,
        overBall: `${overIdx}.${ball.ball ?? 1}`,
        kind: ball.wicket?.kind || 'other',
        playerOut: ball.wicket?.playerOut ? ball.wicket.playerOut.trim() : null,
      };
      wicketsList.push(wicketInfo);
      keyMoments.push({
        seq: ball.seq,
        overBall: wicketInfo.overBall,
        event: 'wicket',
        kind: wicketInfo.kind,
        playerOut: wicketInfo.playerOut,
        runs: ballTotal,
      });
    } else if (batRuns === 4 || batRuns === 6) {
      keyMoments.push({
        seq: ball.seq,
        overBall: `${overIdx}.${ball.ball ?? 1}`,
        event: batRuns === 6 ? 'six' : 'four',
        runs: ballTotal,
        extrasType: extraType,
      });
    }
  }

  const overBreakdown = Array.from(overMap.values()).sort(
    (a, b) => a.overIndex - b.overIndex
  );

  let highestScoringOver = null;
  let wicketTakingOver = null;
  for (const ov of overBreakdown) {
    if (!highestScoringOver || ov.runs > highestScoringOver.runs) {
      highestScoringOver = { over: ov.over, runs: ov.runs, wickets: ov.wickets };
    }
    if (
      ov.wickets > 0 &&
      (!wicketTakingOver || ov.wickets > wicketTakingOver.wickets)
    ) {
      wicketTakingOver = { over: ov.over, runs: ov.runs, wickets: ov.wickets };
    }
  }

  // Keep key moments compact and prioritize wickets + sixes + fours.
  const priorityScore = (m) => (m.event === 'wicket' ? 3 : m.event === 'six' ? 2 : 1);
  const selectedMoments = [...keyMoments]
    .sort((a, b) => priorityScore(b) - priorityScore(a) || a.seq - b.seq)
    .slice(0, MAX_KEY_MOMENTS)
    .sort((a, b) => a.seq - b.seq);

  const computedOvers = Math.floor(legalBalls / 6);
  const computedBalls = legalBalls % 6;

  return {
    match: {
      matchId: match?.matchId || '',
      title: match?.title || '',
      format: match?.format || 'T20',
      totalOvers: match?.totalOvers ?? null,
      homeTeam: match?.teams?.home?.name || '',
      awayTeam: match?.teams?.away?.name || '',
    },
    innings: {
      number: innings,
      battingTeam: sb.battingTeam || '',
      bowlingTeam: sb.bowlingTeam || '',
      finalScore: `${totalRuns}/${totalWickets}`,
      runs: totalRuns,
      wickets: totalWickets,
      overs: `${computedOvers}.${computedBalls}`,
      targetSet: innings === 1 ? totalRuns + 1 : null,
      targetChased: innings === 2 ? sb.target ?? null : null,
      matchResult: innings === 2 ? sb.result || null : null,
    },
    totals: {
      deliveriesRecorded: balls.length,
      legalBalls,
      dotBalls,
      fours,
      sixes,
      totalExtrasRuns,
      extrasBreakdown,
    },
    overBreakdown: overBreakdown.map(({ over, runs, wickets, fours: f, sixes: s, legalBalls: lb }) => ({
      over,
      runs,
      wickets,
      fours: f,
      sixes: s,
      legalBalls: lb,
    })),
    highestScoringOver,
    wicketTakingOver,
    wicketsList,
    keyMoments: selectedMoments,
    availableDataNotes:
      'Only wicket dismissals include playerOut names. No batter-by-batter or bowler-by-bowler statistics exist in persisted data.',
  };
}

export function parseInningsSummaryResponse(responseBody) {
  const parsed = extractGeminiJson(responseBody);
  if (!parsed) return null;

  const overview =
    typeof parsed.overview === 'string' ? parsed.overview.trim() : '';
  if (overview.length < MIN_OVERVIEW_LENGTH || overview.length > MAX_OVERVIEW_LENGTH) {
    return null;
  }

  if (!Array.isArray(parsed.highlights) || parsed.highlights.length !== 3) {
    return null;
  }

  const highlights = [];
  const seen = new Set();
  for (const raw of parsed.highlights) {
    if (typeof raw !== 'string') return null;
    const item = raw.trim();
    if (item.length < MIN_HIGHLIGHT_LENGTH || item.length > MAX_HIGHLIGHT_LENGTH) {
      return null;
    }
    const normalized = item.toLowerCase();
    if (seen.has(normalized)) {
      return null;
    }
    seen.add(normalized);
    highlights.push(item);
  }

  return { overview, highlights };
}

function classifyFailureReason(error) {
  if (error?.providerHttpStatus === 429) {
    return 'ai_rate_limited';
  }
  if (typeof error?.message === 'string' && error.message.toLowerCase().includes('timed out')) {
    return 'ai_timeout';
  }
  return 'ai_unavailable';
}

async function claimSummarySlot(matchDoc, innings, cycleStartSeq, options = {}) {
  const sb = matchDoc.scoreboard || {};
  const snapshot = {
    matchId: matchDoc.matchId,
    battingTeam: sb.battingTeam || '',
    bowlingTeam: sb.bowlingTeam || '',
    runs: sb.runs ?? 0,
    wickets: sb.wickets ?? 0,
    overs: sb.overs ?? 0,
    balls: sb.balls ?? 0,
    target: sb.target ?? null,
    lastSeq: sb.lastSeq ?? 0,
  };

  try {
    const created = await InningsSummary.create({
      match: matchDoc._id,
      cycleStartSeq,
      innings,
      status: 'pending',
      totalBallsRecorded: 0,
      overview: '',
      highlights: [],
      failureReason: '',
      generatedAt: null,
      ...snapshot,
    });
    return { claimed: true, doc: created };
  } catch (error) {
    if (error?.code !== 11000) {
      throw error;
    }
  }

  const existing = await InningsSummary.findOne({
    match: matchDoc._id,
    cycleStartSeq,
    innings,
  });
  if (!existing) {
    return { claimed: false, existing: null };
  }

  if (existing.status === 'completed') {
    return { claimed: false, existing };
  }

  const staleCutoff = new Date((options.nowMs ?? Date.now()) - (options.pendingStaleMs ?? PENDING_STALE_MS));
  const retryFailed = Boolean(options.allowRetryFailed);
  const reclaimFilter = retryFailed
    ? {
        _id: existing._id,
        $or: [
          { status: 'failed' },
          { status: 'pending', updatedAt: { $lt: staleCutoff } },
        ],
      }
    : {
        _id: existing._id,
        status: 'pending',
        updatedAt: { $lt: staleCutoff },
      };

  const reclaimed = await InningsSummary.findOneAndUpdate(
    reclaimFilter,
    {
      $set: {
        status: 'pending',
        failureReason: '',
        overview: '',
        highlights: [],
        generatedAt: null,
        ...snapshot,
      },
    },
    { returnDocument: 'after', runValidators: true }
  );

  if (reclaimed) {
    return { claimed: true, doc: reclaimed };
  }
  return { claimed: false, existing };
}

export async function generateInningsSummary(matchSnapshot, innings, options = {}) {
  const matchId = normalizeMatchId(matchSnapshot?.matchId);
  if (!matchId || !Number.isInteger(innings) || innings < 1 || innings > 4) {
    return { action: 'invalid_input', summary: null };
  }

  const resolvedMatch = matchSnapshot?._id
    ? matchSnapshot
    : await Match.findOne({ matchId }).select('-__v').lean();

  if (!resolvedMatch) {
    return { action: 'match_not_found', summary: null };
  }

  const cycleStartSeq = resolvedMatch.cycleStartSeq ?? 0;
  const claim = await claimSummarySlot(resolvedMatch, innings, cycleStartSeq, options);
  if (!claim.claimed) {
    return {
      action: 'skipped_existing',
      summary: formatInningsSummary(claim.existing),
    };
  }

  const summaryDoc = claim.doc;
  notifySummaryUpdated(matchId, formatInningsSummary(summaryDoc));

  const lastSeq = resolvedMatch.scoreboard?.lastSeq || 0;
  const balls = await Ball.find({
    match: resolvedMatch._id,
    innings,
    seq: { $gt: cycleStartSeq, $lte: lastSeq },
  })
    .sort({ seq: 1 })
    .select('seq innings over ball runs extras wicket -_id')
    .lean();

  if (balls.length === 0) {
    const failedDoc = await InningsSummary.findOneAndUpdate(
      { _id: summaryDoc._id, status: 'pending' },
      {
        $set: {
          status: 'failed',
          totalBallsRecorded: 0,
          failureReason: 'insufficient_data',
        },
      },
      { returnDocument: 'after' }
    );
    const payload = formatInningsSummary(failedDoc || summaryDoc);
    notifySummaryUpdated(matchId, payload);
    return { action: 'failed', summary: payload };
  }

  const facts = buildInningsFacts(resolvedMatch, innings, balls);

  let raw;
  try {
    raw = await callGeminiRaw({
      systemInstruction: SYSTEM_INSTRUCTION,
      userContent: JSON.stringify(facts),
      temperature: 0.2,
      maxOutputTokens: 500,
      responseMimeType: 'application/json',
      serviceLabel: 'Innings summary service',
      eventPrefix: 'innings_summary',
      options: {
        ...options,
        timeoutMs: options.timeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS,
        envTimeoutMs: options.envTimeoutMs ?? process.env.GEMINI_SUMMARY_TIMEOUT_MS,
      },
    });
  } catch (error) {
    const failureReason = classifyFailureReason(error);
    const failedDoc = await InningsSummary.findOneAndUpdate(
      { _id: summaryDoc._id, status: 'pending' },
      {
        $set: {
          status: 'failed',
          totalBallsRecorded: balls.length,
          failureReason,
        },
      },
      { returnDocument: 'after' }
    );
    const payload = formatInningsSummary(failedDoc || summaryDoc);
    notifySummaryUpdated(matchId, payload);
    return { action: 'failed', summary: payload };
  }

  const parsed = parseInningsSummaryResponse(raw);
  if (!parsed) {
    logAiEvent('error', 'innings_summary_invalid_response', {
      matchId,
      innings,
      cycleStartSeq,
      reason: 'malformed_or_wrong_highlight_count',
    });
    const failedDoc = await InningsSummary.findOneAndUpdate(
      { _id: summaryDoc._id, status: 'pending' },
      {
        $set: {
          status: 'failed',
          totalBallsRecorded: balls.length,
          failureReason: 'invalid_response',
        },
      },
      { returnDocument: 'after' }
    );
    const payload = formatInningsSummary(failedDoc || summaryDoc);
    notifySummaryUpdated(matchId, payload);
    return { action: 'failed', summary: payload };
  }

  const completedDoc = await InningsSummary.findOneAndUpdate(
    { _id: summaryDoc._id, status: 'pending' },
    {
      $set: {
        status: 'completed',
        battingTeam: facts.innings.battingTeam,
        bowlingTeam: facts.innings.bowlingTeam,
        runs: facts.innings.runs,
        wickets: facts.innings.wickets,
        overs: Math.floor(facts.totals.legalBalls / 6),
        balls: facts.totals.legalBalls % 6,
        totalBallsRecorded: balls.length,
        overview: parsed.overview,
        highlights: parsed.highlights,
        failureReason: '',
        generatedAt: new Date(),
      },
    },
    { returnDocument: 'after', runValidators: true }
  );

  if (!completedDoc) {
    const latest = await InningsSummary.findById(summaryDoc._id);
    return { action: 'skipped_existing', summary: formatInningsSummary(latest) };
  }

  const payload = formatInningsSummary(completedDoc);
  logAiEvent('info', 'innings_summary_generated', {
    matchId,
    innings,
    cycleStartSeq,
    totalBallsRecorded: balls.length,
  });
  notifySummaryUpdated(matchId, payload);
  return { action: 'completed', summary: payload };
}

export function queueInningsSummary(matchSnapshot, innings, options = {}) {
  if (!matchSnapshot || !Number.isInteger(innings)) return;
  setImmediate(() => {
    void generateInningsSummary(matchSnapshot, innings, options).catch((error) => {
      logAiEvent('error', 'innings_summary_unexpected_error', {
        matchId: matchSnapshot?.matchId,
        innings,
        name: error?.name,
        message: error?.message,
      });
    });
  });
}

export async function listInningsSummaries(rawMatchId, options = {}) {
  const matchId = normalizeMatchId(rawMatchId);
  const match = await Match.findOne({ matchId }).select('_id matchId cycleStartSeq').lean();
  if (!match) {
    throw new AppError(404, 'Match not found');
  }

  const limit = Math.min(50, Math.max(1, Number(options.limit) || DEFAULT_SUMMARIES_LIMIT));
  const query = { match: match._id };
  if (options.cycleStartSeq !== undefined && options.cycleStartSeq !== '') {
    const cycle = Number(options.cycleStartSeq);
    if (!Number.isInteger(cycle) || cycle < 0) {
      throw new AppError(400, 'cycleStartSeq must be a non-negative integer');
    }
    query.cycleStartSeq = cycle;
  }

  const docs = await InningsSummary.find(query)
    .sort({ cycleStartSeq: -1, innings: 1 })
    .limit(limit)
    .lean();

  return {
    matchId: match.matchId,
    currentCycleStartSeq: match.cycleStartSeq ?? 0,
    summaries: docs.map(formatInningsSummary),
  };
}
