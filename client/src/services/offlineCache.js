const SCORECARDS_STORAGE_KEY = 'krikbuzz_offline_scorecards_v1';
const MATCH_LIST_STORAGE_KEY = 'krikbuzz_offline_matches_v1';
export const MAX_CACHED_SCORECARDS = 10;

function getStorage(customStorage) {
  if (customStorage) return customStorage;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function isCacheablePublicApiPath(pathname, hasAuthHeader = false) {
  if (hasAuthHeader || typeof pathname !== 'string') return false;
  return (
    pathname === '/api/matches' || /^\/api\/matches\/[a-z0-9-]+$/i.test(pathname)
  );
}

// Keep ONLY public scoreboard fields; never persist tokens, emails, or user objects.
export function sanitizePublicMatch(match) {
  if (!match || typeof match !== 'object' || typeof match.matchId !== 'string') {
    return null;
  }

  const sb = match.scoreboard || {};
  return {
    matchId: match.matchId,
    title: typeof match.title === 'string' ? match.title : '',
    teams: {
      home: match.teams?.home
        ? {
            name: String(match.teams.home.name || ''),
            shortName: String(match.teams.home.shortName || ''),
          }
        : { name: '', shortName: '' },
      away: match.teams?.away
        ? {
            name: String(match.teams.away.name || ''),
            shortName: String(match.teams.away.shortName || ''),
          }
        : { name: '', shortName: '' },
    },
    status: typeof match.status === 'string' ? match.status : 'upcoming',
    format: typeof match.format === 'string' ? match.format : 'T20',
    totalOvers: Number.isFinite(match.totalOvers) ? match.totalOvers : 20,
    currentInnings: Number.isInteger(match.currentInnings) ? match.currentInnings : 1,
    cycleStartSeq: Number.isInteger(match.cycleStartSeq) ? match.cycleStartSeq : 0,
    scoreboard: {
      battingTeam: String(sb.battingTeam || ''),
      bowlingTeam: String(sb.bowlingTeam || ''),
      runs: Number.isFinite(sb.runs) ? sb.runs : 0,
      wickets: Number.isFinite(sb.wickets) ? sb.wickets : 0,
      overs: Number.isFinite(sb.overs) ? sb.overs : 0,
      balls: Number.isFinite(sb.balls) ? sb.balls : 0,
      target: Number.isFinite(sb.target) ? sb.target : null,
      lastSeq: Number.isFinite(sb.lastSeq) ? sb.lastSeq : 0,
      result: typeof sb.result === 'string' ? sb.result : '',
    },
  };
}

function readMap(storage) {
  try {
    const raw = storage.getItem(SCORECARDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

export function saveCachedScorecard(match, options = {}) {
  const storage = getStorage(options.storage);
  if (!storage) return false;
  const clean = sanitizePublicMatch(match);
  if (!clean) return false;

  const cachedAt = options.nowMs ?? Date.now();
  const map = readMap(storage);
  const key = clean.matchId.toLowerCase();
  map[key] = { match: clean, cachedAt };

  // Enforce bounded cache size by evicting oldest entries first.
  const entries = Object.entries(map).sort(
    (a, b) => (b[1]?.cachedAt || 0) - (a[1]?.cachedAt || 0)
  );
  const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHED_SCORECARDS));

  try {
    storage.setItem(SCORECARDS_STORAGE_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function loadCachedScorecard(matchId, options = {}) {
  const storage = getStorage(options.storage);
  if (!storage || typeof matchId !== 'string') return null;

  const map = readMap(storage);
  const entry = map[matchId.trim().toLowerCase()];
  if (!entry || !entry.match || !Number.isFinite(entry.cachedAt)) {
    return null;
  }
  const clean = sanitizePublicMatch(entry.match);
  if (!clean) return null;
  return { match: clean, cachedAt: entry.cachedAt };
}

export function saveCachedMatchList(matches, options = {}) {
  const storage = getStorage(options.storage);
  if (!storage || !Array.isArray(matches)) return false;

  const cleanList = matches
    .slice(0, MAX_CACHED_SCORECARDS)
    .map(sanitizePublicMatch)
    .filter(Boolean);

  try {
    storage.setItem(
      MATCH_LIST_STORAGE_KEY,
      JSON.stringify({ matches: cleanList, cachedAt: options.nowMs ?? Date.now() })
    );
    return true;
  } catch {
    return false;
  }
}

export function loadCachedMatchList(options = {}) {
  const storage = getStorage(options.storage);
  if (!storage) return null;
  try {
    const raw = storage.getItem(MATCH_LIST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.matches) || !Number.isFinite(parsed?.cachedAt)) {
      return null;
    }
    return {
      matches: parsed.matches.map(sanitizePublicMatch).filter(Boolean),
      cachedAt: parsed.cachedAt,
    };
  } catch {
    return null;
  }
}

export function formatOfflineTimestamp(timestampMs) {
  if (!Number.isFinite(timestampMs)) return 'unknown time';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
