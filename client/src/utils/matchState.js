export function isLegalDelivery(ball) {
  const type = ball?.extras?.type || 'none';
  return type !== 'wide' && type !== 'no_ball' && type !== 'penalty';
}

export function formatOvers(overs = 0, balls = 0) {
  return `${overs}.${balls}`;
}

export function getBallBadge(ball) {
  if (ball?.wicket?.isWicket) {
    return { label: 'W', variant: 'wicket' };
  }
  const extraType = ball?.extras?.type || 'none';
  if (extraType === 'wide') {
    const total = (ball.runs || 0) + (ball.extras?.runs || 0);
    return { label: total > 1 ? `WD+${total - 1}` : 'WD', variant: 'extra' };
  }
  if (extraType === 'no_ball') {
    const bat = ball.runs || 0;
    return { label: bat > 0 ? `NB+${bat}` : 'NB', variant: 'extra' };
  }
  if (extraType === 'bye') {
    return { label: `B${ball.extras?.runs || 0}`, variant: 'extra' };
  }
  if (extraType === 'leg_bye') {
    return { label: `LB${ball.extras?.runs || 0}`, variant: 'extra' };
  }
  if (ball?.runs === 6) {
    return { label: '6', variant: 'six' };
  }
  if (ball?.runs === 4) {
    return { label: '4', variant: 'four' };
  }
  return { label: String(ball?.runs ?? 0), variant: ball?.runs === 0 ? 'dot' : 'run' };
}

export function formatBallLocation(ball) {
  return `${ball?.over ?? 0}.${ball?.ball ?? 1}`;
}

export const INITIAL_BALLS_LIMIT = 100;
export const OLDER_BALLS_PAGE_SIZE = 50;
export const MAX_BALLS_IN_STATE = 300;
export const MAX_CHATS_IN_STATE = 200;
export const MAX_COMMENTARY_IN_STATE = 300;
export const MAX_SUMMARIES_IN_STATE = 20;
export const MAX_PREDICTIONS_IN_STATE = 50;
export const MAX_ASK_HISTORY = 20;

export function mergeBallList(
  existingBalls,
  incomingBall,
  maxItems = MAX_BALLS_IN_STATE
) {
  if (!incomingBall || !Number.isInteger(incomingBall.seq)) {
    return existingBalls;
  }

  const len = existingBalls.length;

  // Fast path: append when strictly newer than the tail without scanning the whole array.
  if (len === 0) {
    return [incomingBall];
  }

  const lastSeq = existingBalls[len - 1].seq;
  if (incomingBall.seq > lastSeq) {
    const next = [...existingBalls, incomingBall];
    return maxItems > 0 && next.length > maxItems ? next.slice(-maxItems) : next;
  }

  if (incomingBall.seq === lastSeq) {
    return existingBalls;
  }

  // Out-of-order delivery: deduplicate and keep ascending seq order.
  if (existingBalls.some((b) => b.seq === incomingBall.seq)) {
    return existingBalls;
  }

  const next = [...existingBalls, incomingBall];
  next.sort((a, b) => a.seq - b.seq);
  return maxItems > 0 && next.length > maxItems ? next.slice(-maxItems) : next;
}

export function mergeInitialBalls(
  existingBalls,
  fetchedBalls,
  maxItems = MAX_BALLS_IN_STATE
) {
  if (!Array.isArray(fetchedBalls) || fetchedBalls.length === 0) {
    return maxItems > 0 && existingBalls.length > maxItems
      ? existingBalls.slice(-maxItems)
      : existingBalls;
  }

  // O(N) Map-based deduplication instead of repeated O(N) scans.
  const bySeq = new Map();
  let changed = false;

  if (Array.isArray(existingBalls)) {
    for (const ball of existingBalls) {
      if (ball && Number.isInteger(ball.seq) && !bySeq.has(ball.seq)) {
        bySeq.set(ball.seq, ball);
      }
    }
  }

  for (const ball of fetchedBalls) {
    if (ball && Number.isInteger(ball.seq) && !bySeq.has(ball.seq)) {
      bySeq.set(ball.seq, ball);
      changed = true;
    }
  }

  if (!changed && Array.isArray(existingBalls)) {
    return maxItems > 0 && existingBalls.length > maxItems
      ? existingBalls.slice(-maxItems)
      : existingBalls;
  }

  const merged = Array.from(bySeq.values());
  merged.sort((a, b) => a.seq - b.seq);
  return maxItems > 0 && merged.length > maxItems
    ? merged.slice(-maxItems)
    : merged;
}

export function prependOlderBalls(
  existingBalls,
  olderBalls,
  maxItems = MAX_BALLS_IN_STATE
) {
  return mergeInitialBalls(existingBalls, olderBalls, maxItems);
}

export function resolveBackwardPaginationState(
  currentState,
  response,
  { mode = 'forward' } = {}
) {
  const safeCurrent = {
    hasMore: Boolean(currentState?.hasMore),
    nextBefore: currentState?.nextBefore ?? null,
  };

  // Forward `since` catch-up responses must never overwrite backward-pagination state.
  if (mode !== 'initial' && mode !== 'backward') {
    return safeCurrent;
  }

  return {
    hasMore: Boolean(response?.hasMore),
    nextBefore: response?.nextBefore ?? null,
  };
}

export function applyOlderBallsResult({
  requestMatchId,
  activeMatchId,
  aborted = false,
  currentBalls = [],
  currentPagination = { hasMore: false, nextBefore: null },
  data = null,
  maxItems = MAX_BALLS_IN_STATE,
}) {
  if (aborted || !requestMatchId || requestMatchId !== activeMatchId) {
    return {
      applied: false,
      balls: currentBalls,
      pagination: currentPagination,
    };
  }

  const older = Array.isArray(data?.balls) ? data.balls : [];
  const balls =
    older.length > 0
      ? prependOlderBalls(currentBalls, older, maxItems)
      : currentBalls;
  const pagination = resolveBackwardPaginationState(currentPagination, data, {
    mode: 'backward',
  });

  return {
    applied: true,
    balls,
    pagination,
  };
}

export function pruneCommentaryMap(
  commentaryMap,
  maxEntries = MAX_COMMENTARY_IN_STATE
) {
  if (!commentaryMap || typeof commentaryMap !== 'object') {
    return {};
  }
  const keys = Object.keys(commentaryMap);
  if (maxEntries <= 0 || keys.length <= maxEntries) {
    return commentaryMap;
  }
  const numericKeys = keys
    .map((k) => Number(k))
    .filter((n) => Number.isInteger(n))
    .sort((a, b) => b - a)
    .slice(0, maxEntries);

  const next = {};
  for (const seq of numericKeys) {
    next[seq] = commentaryMap[seq];
  }
  return next;
}

export function getHighestSeq(balls) {
  if (!Array.isArray(balls) || balls.length === 0) return 0;
  return balls[balls.length - 1].seq || 0;
}

export function mergeChatList(
  existingChats,
  incomingChat,
  maxItems = MAX_CHATS_IN_STATE
) {
  if (!incomingChat || !incomingChat.id) {
    return existingChats;
  }
  if (existingChats.some((c) => c.id === incomingChat.id)) {
    return existingChats;
  }
  const next = [...existingChats, incomingChat];
  return maxItems > 0 && next.length > maxItems ? next.slice(-maxItems) : next;
}

export function mergeInningsSummaries(
  existingSummaries,
  incomingSummary,
  maxItems = MAX_SUMMARIES_IN_STATE
) {
  if (
    !incomingSummary ||
    typeof incomingSummary !== 'object' ||
    !Number.isInteger(incomingSummary.innings) ||
    !Number.isInteger(incomingSummary.cycleStartSeq)
  ) {
    return existingSummaries;
  }

  const key = (s) => `${s.cycleStartSeq}:${s.innings}`;
  const incomingKey = key(incomingSummary);
  const idx = existingSummaries.findIndex((s) => key(s) === incomingKey);

  let next;
  if (idx === -1) {
    next = [...existingSummaries, incomingSummary];
  } else {
    const current = existingSummaries[idx];
    // Never let a stale pending update overwrite a completed summary.
    if (current.status === 'completed' && incomingSummary.status === 'pending') {
      return existingSummaries;
    }
    next = [...existingSummaries];
    next[idx] = { ...current, ...incomingSummary };
  }

  next.sort(
    (a, b) => b.cycleStartSeq - a.cycleStartSeq || a.innings - b.innings
  );
  return maxItems > 0 && next.length > maxItems ? next.slice(0, maxItems) : next;
}

export function boundedPrepend(list, item, maxItems) {
  const next = [item, ...(Array.isArray(list) ? list : [])];
  return maxItems > 0 && next.length > maxItems ? next.slice(0, maxItems) : next;
}

export function getSummaryFailureMessage(failureReason) {
  switch (failureReason) {
    case 'ai_rate_limited':
      return 'AI innings summary is unavailable right now because the AI quota was reached.';
    case 'ai_timeout':
      return 'AI innings summary timed out before finishing. No fallback summary was generated.';
    case 'insufficient_data':
      return 'Not enough persisted ball data was available to generate an innings summary.';
    case 'invalid_response':
      return 'AI returned an incomplete summary format, so it was not displayed.';
    default:
      return 'AI innings summary is currently unavailable. Please check back later.';
  }
}

export function applyBallToMatch(match, ball) {
  if (!match || !ball || !Number.isInteger(ball.seq)) {
    return match;
  }

  const sb = match.scoreboard || {
    battingTeam: match.teams?.home?.shortName || '',
    bowlingTeam: match.teams?.away?.shortName || '',
    runs: 0,
    wickets: 0,
    overs: 0,
    balls: 0,
    target: null,
    lastSeq: 0,
    result: '',
  };

  if (ball.seq <= (sb.lastSeq || 0)) {
    return match;
  }

  // If the ball belongs to a different innings than currently displayed (e.g. cycle/innings transition),
  // avoid guessing swapped team names — caller should re-fetch authoritative match state.
  if (ball.innings !== match.currentInnings) {
    return {
      ...match,
      currentInnings: ball.innings,
      scoreboard: {
        ...sb,
        lastSeq: ball.seq,
      },
    };
  }

  const totalRuns = (ball.runs || 0) + (ball.extras?.runs || 0);
  const runs = (sb.runs || 0) + totalRuns;
  const wickets = ball.wicket?.isWicket
    ? Math.min(10, (sb.wickets || 0) + 1)
    : sb.wickets || 0;

  let overs = sb.overs || 0;
  let balls = sb.balls || 0;
  if (isLegalDelivery(ball)) {
    balls += 1;
    if (balls === 6) {
      overs += 1;
      balls = 0;
    }
  }

  let status = 'live';
  let target = sb.target ?? null;
  let result = sb.result || '';
  const battingTeam = sb.battingTeam || match.teams?.home?.shortName || '';
  const bowlingTeam = sb.bowlingTeam || match.teams?.away?.shortName || '';

  const isAllOut = wickets >= 10;
  const isOversComplete = overs >= (match.totalOvers || 20);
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
    if (isChaseComplete) {
      const wicketsLeft = 10 - wickets;
      result = `${battingTeam} won by ${wicketsLeft} ${wicketsLeft === 1 ? 'wicket' : 'wickets'}`;
    } else if (target !== null && runs === target - 1) {
      result = 'Match tied';
    } else if (target !== null) {
      const margin = target - 1 - runs;
      result = `${bowlingTeam} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
    }
  }

  return {
    ...match,
    status,
    scoreboard: {
      ...sb,
      battingTeam,
      bowlingTeam,
      runs,
      wickets,
      overs,
      balls,
      target,
      lastSeq: ball.seq,
      result,
    },
  };
}

export function isJwtExpired(token, nowMs = Date.now()) {
  if (typeof token !== 'string') return true;
  const parts = token.split('.');
  if (parts.length !== 3) return true;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(
      base64.length + ((4 - (base64.length % 4)) % 4),
      '='
    );
    const jsonStr =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(jsonStr);
    if (typeof payload?.exp !== 'number') return false;
    return payload.exp * 1000 <= nowMs;
  } catch {
    return true;
  }
}

export function formatMatchStatus(status) {
  switch (status) {
    case 'live':
      return 'LIVE';
    case 'innings_break':
      return 'INNINGS BREAK';
    case 'completed':
      return 'COMPLETED';
    case 'abandoned':
      return 'ABANDONED';
    default:
      return 'UPCOMING';
  }
}

export function formatShortTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
