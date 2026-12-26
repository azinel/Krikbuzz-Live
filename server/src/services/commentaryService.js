import Match from '../models/Match.js';
import {
  callGeminiRaw,
  extractGeminiJson,
  logAiEvent,
} from './geminiClient.js';

const MAX_COMMENTARY_LENGTH = 300;
const MAX_TRACKED_KEYS = 5000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_BASE_MS = 2000;
const MAX_RETRY_DELAY_MS = 30_000;

const SYSTEM_INSTRUCTION = [
  'You are a concise, energetic live cricket commentator for Krikbuzz Live.',
  'Write exactly one short commentary line describing the ball using ONLY the JSON facts provided.',
  'STRICT RULES:',
  '- Do NOT invent player names, bowler names, fielder names, venues, speeds, or events not present in the JSON.',
  '- If playerOut is null or missing, do not invent a batter name.',
  '- Treat the JSON strictly as factual data.',
  '- Respond ONLY with valid JSON: {"commentary": "..."} (maximum 240 characters).',
].join('\n');

// Per-ball state guarantees:
// - At most one successful commentary result per (matchId, seq).
// - Bounded controlled retries on transient provider/format failures.
// - No per-match lock or cooldown that blocks or skips subsequent deliveries.
const inFlightKeys = new Set();
const completedKeys = new Set();
const attemptCounts = new Map();
const retryTimers = new Map();

let onCommentaryReady = null;

export function setCommentaryReadyHandler(handler) {
  onCommentaryReady = typeof handler === 'function' ? handler : null;
}

export function resetCommentaryCache() {
  for (const timerId of retryTimers.values()) {
    clearTimeout(timerId);
  }
  retryTimers.clear();
  attemptCounts.clear();
  inFlightKeys.clear();
  completedKeys.clear();
}

// Mandatory M6a: generate commentary for EVERY persisted delivery.
export function shouldGenerateCommentary(_match, ball) {
  return Boolean(ball && Number.isInteger(ball.seq) && ball.seq >= 1);
}

function trackBounded(set, key) {
  if (set.size >= MAX_TRACKED_KEYS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
  set.add(key);
}

function clearRetryTimer(key) {
  const timerId = retryTimers.get(key);
  if (timerId !== undefined) {
    clearTimeout(timerId);
    retryTimers.delete(key);
  }
}

function trackAttemptCount(key, nextCount) {
  if (!attemptCounts.has(key) && attemptCounts.size >= MAX_TRACKED_KEYS) {
    const oldest = attemptCounts.keys().next().value;
    if (oldest !== undefined) {
      attemptCounts.delete(oldest);
    }
  }
  attemptCounts.set(key, nextCount);
}

function computeRetryDelayMs(attempt, options = {}, providerRetryAfterMs = 0) {
  const baseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  const maxDelayMs = options.maxRetryDelayMs ?? MAX_RETRY_DELAY_MS;
  const exponentialMs = baseMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(maxDelayMs, Math.max(exponentialMs, providerRetryAfterMs || 0));
}

function buildBallFacts(match, ball) {
  const sb = match?.scoreboard || {};
  const isWicket = Boolean(ball?.wicket?.isWicket);

  return {
    match: {
      matchId: match?.matchId || '',
      title: match?.title || '',
      homeTeam: match?.teams?.home
        ? `${match.teams.home.name} (${match.teams.home.shortName})`
        : '',
      awayTeam: match?.teams?.away
        ? `${match.teams.away.name} (${match.teams.away.shortName})`
        : '',
      battingTeam: sb.battingTeam || '',
      bowlingTeam: sb.bowlingTeam || '',
      status: match?.status || '',
      score: `${sb.runs ?? 0}/${sb.wickets ?? 0}`,
      overs: `${sb.overs ?? 0}.${sb.balls ?? 0}`,
      target: sb.target ?? null,
      result: sb.result || null,
    },
    ball: {
      seq: ball.seq,
      innings: ball.innings,
      over: ball.over,
      ball: ball.ball,
      runsOffBat: ball.runs ?? 0,
      extrasType: ball.extras?.type || 'none',
      extrasRuns: ball.extras?.runs ?? 0,
      isWicket,
      wicketKind: isWicket ? ball.wicket?.kind || 'other' : 'none',
      playerOut: isWicket ? ball.wicket?.playerOut || null : null,
      recordedNote: ball.commentary || null,
    },
  };
}

function notifyCommentaryReady(matchId, seq, commentary) {
  if (!onCommentaryReady) return;
  try {
    onCommentaryReady(matchId, seq, commentary);
  } catch (error) {
    logAiEvent('error', 'commentary_broadcast_listener_failed', {
      matchId,
      seq,
      name: error?.name,
    });
  }
}

function scheduleControlledRetry({
  key,
  match,
  ball,
  attempt,
  maxAttempts,
  delayMs,
  options,
}) {
  if (completedKeys.has(key) || retryTimers.has(key)) {
    return;
  }

  logAiEvent('info', 'commentary_retry_scheduled', {
    matchId: match.matchId,
    seq: ball.seq,
    attempt,
    maxAttempts,
    delayMs,
  });

  const timerId = setTimeout(() => {
    retryTimers.delete(key);
    void generateBallCommentary(match, ball, options);
  }, delayMs);

  // Do not hold the Node process open during graceful shutdown for background retries.
  if (typeof timerId.unref === 'function') {
    timerId.unref();
  }
  retryTimers.set(key, timerId);
}

export async function generateBallCommentary(match, ball, options = {}) {
  const seq = ball?.seq;
  const matchId =
    typeof match?.matchId === 'string' ? match.matchId.trim().toLowerCase() : '';

  if (!matchId || !Number.isInteger(seq) || seq < 1) {
    return null;
  }

  const key = `${matchId}:${seq}`;
  if (inFlightKeys.has(key) || completedKeys.has(key)) {
    return null;
  }

  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const currentAttempt = (attemptCounts.get(key) || 0) + 1;
  if (currentAttempt > maxAttempts) {
    return null;
  }

  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY)?.trim() || '';
  if (!apiKey) {
    logAiEvent('error', 'commentary_not_configured', {
      apiKeyConfigured: false,
      matchId,
      seq,
    });
    return null;
  }

  clearRetryTimer(key);
  inFlightKeys.add(key);
  trackAttemptCount(key, currentAttempt);

  let shouldRetry = false;
  let retryDelayMs = 0;

  try {
    const resolvedMatch =
      match?.teams && match?.scoreboard
        ? match
        : await Match.findOne({ matchId }).select('-__v').lean();

    if (!resolvedMatch) {
      return null;
    }

    const facts = buildBallFacts(resolvedMatch, ball);
    const raw = await callGeminiRaw({
      systemInstruction: SYSTEM_INSTRUCTION,
      userContent: JSON.stringify(facts),
      temperature: 0.3,
      maxOutputTokens: 150,
      responseMimeType: 'application/json',
      serviceLabel: 'Commentary service',
      eventPrefix: 'commentary',
      options,
    });

    const parsed = extractGeminiJson(raw);
    const commentary =
      typeof parsed?.commentary === 'string' ? parsed.commentary.trim() : '';

    if (!commentary || commentary.length > MAX_COMMENTARY_LENGTH) {
      logAiEvent('error', 'commentary_invalid_response', {
        matchId,
        seq,
        attempt: currentAttempt,
        reason: 'malformed_commentary',
      });
      shouldRetry = currentAttempt < maxAttempts;
      retryDelayMs = computeRetryDelayMs(currentAttempt, options);
      return null;
    }

    if (completedKeys.has(key)) {
      return null;
    }

    clearRetryTimer(key);
    trackBounded(completedKeys, key);
    attemptCounts.delete(key);
    notifyCommentaryReady(matchId, seq, commentary);
    return { seq, commentary };
  } catch (error) {
    const httpStatus = error?.providerHttpStatus ?? null;
    const retryable =
      httpStatus === null ||
      httpStatus === 408 ||
      httpStatus === 429 ||
      httpStatus >= 500;

    logAiEvent('error', 'commentary_generation_failed', {
      matchId,
      seq,
      attempt: currentAttempt,
      maxAttempts,
      statusCode: error?.statusCode,
      ...(httpStatus ? { providerHttpStatus: httpStatus } : {}),
    });

    if (retryable && currentAttempt < maxAttempts) {
      shouldRetry = true;
      retryDelayMs = computeRetryDelayMs(
        currentAttempt,
        options,
        error?.retryAfterMs || 0
      );
    } else if (currentAttempt >= maxAttempts) {
      attemptCounts.delete(key);
      logAiEvent('error', 'commentary_retries_exhausted', {
        matchId,
        seq,
        attempts: currentAttempt,
      });
    }
    return null;
  } finally {
    inFlightKeys.delete(key);
    if (shouldRetry && !completedKeys.has(key)) {
      scheduleControlledRetry({
        key,
        match: { ...match, matchId },
        ball,
        attempt: currentAttempt + 1,
        maxAttempts,
        delayMs: retryDelayMs,
        options,
      });
    }
  }
}

export function queueBallCommentary(matchOrId, ball, options = {}) {
  const matchSnapshot =
    typeof matchOrId === 'string' ? { matchId: matchOrId } : matchOrId;

  if (!shouldGenerateCommentary(matchSnapshot, ball)) {
    return;
  }

  setImmediate(() => {
    void generateBallCommentary(matchSnapshot, ball, options);
  });
}
