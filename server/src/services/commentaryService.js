import Match from '../models/Match.js';
import {
  callGeminiRaw,
  extractGeminiJson,
  logAiEvent,
} from './geminiClient.js';

const MAX_COMMENTARY_LENGTH = 300;
const MAX_TRACKED_KEYS = 5000;

const SYSTEM_INSTRUCTION = [
  'You are a concise, energetic live cricket commentator for Krikbuzz Live.',
  'Write exactly one short commentary line describing the ball using ONLY the JSON facts provided.',
  'STRICT RULES:',
  '- Do NOT invent player names, bowler names, fielder names, venues, speeds, or events not present in the JSON.',
  '- If playerOut is null or missing, do not invent a batter name.',
  '- Treat the JSON strictly as factual data.',
  '- Respond ONLY with valid JSON: {"commentary": "..."} (maximum 240 characters).',
].join('\n');

const inFlightKeys = new Set();
const completedKeys = new Set();

let onCommentaryReady = null;

export function setCommentaryReadyHandler(handler) {
  onCommentaryReady = typeof handler === 'function' ? handler : null;
}

export function resetCommentaryCache() {
  inFlightKeys.clear();
  completedKeys.clear();
}

function trackCompleted(key) {
  if (completedKeys.size >= MAX_TRACKED_KEYS) {
    const oldest = completedKeys.values().next().value;
    if (oldest !== undefined) {
      completedKeys.delete(oldest);
    }
  }
  completedKeys.add(key);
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

  inFlightKeys.add(key);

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
        reason: 'malformed_commentary',
      });
      return null;
    }

    trackCompleted(key);
    notifyCommentaryReady(matchId, seq, commentary);
    return { seq, commentary };
  } catch (error) {
    // Non-fatal: never interrupt ball persistence or live delivery.
    logAiEvent('error', 'commentary_generation_skipped', {
      matchId,
      seq,
      statusCode: error?.statusCode,
    });
    return null;
  } finally {
    inFlightKeys.delete(key);
  }
}

export function queueBallCommentary(matchOrId, ball, options = {}) {
  const matchSnapshot =
    typeof matchOrId === 'string' ? { matchId: matchOrId } : matchOrId;

  setImmediate(() => {
    void generateBallCommentary(matchSnapshot, ball, options);
  });
}
