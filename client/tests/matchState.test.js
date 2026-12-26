import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from '../src/services/api.js';
import {
  INITIAL_BALLS_LIMIT,
  MAX_BALLS_IN_STATE,
  MAX_CHATS_IN_STATE,
  MAX_COMMENTARY_IN_STATE,
  MAX_SUMMARIES_IN_STATE,
  applyBallToMatch,
  applyOlderBallsResult,
  boundedPrepend,
  formatOvers,
  getBallBadge,
  getHighestSeq,
  getSummaryFailureMessage,
  isJwtExpired,
  isLegalDelivery,
  mergeBallList,
  mergeChatList,
  mergeInitialBalls,
  mergeInningsSummaries,
  prependOlderBalls,
  pruneCommentaryMap,
  resolveBackwardPaginationState,
} from '../src/utils/matchState.js';

function makeBaseMatch(overrides = {}) {
  return {
    matchId: 'demo',
    status: 'live',
    totalOvers: 1,
    currentInnings: 1,
    teams: {
      home: { name: 'India', shortName: 'IND' },
      away: { name: 'Australia', shortName: 'AUS' },
    },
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
    ...overrides,
  };
}

test('isLegalDelivery handles wides, no-balls, byes, and normal balls', () => {
  assert.equal(isLegalDelivery({ extras: { type: 'none', runs: 0 } }), true);
  assert.equal(isLegalDelivery({ extras: { type: 'bye', runs: 1 } }), true);
  assert.equal(isLegalDelivery({ extras: { type: 'leg_bye', runs: 2 } }), true);
  assert.equal(isLegalDelivery({ extras: { type: 'wide', runs: 1 } }), false);
  assert.equal(isLegalDelivery({ extras: { type: 'no_ball', runs: 1 } }), false);
});

test('mergeBallList keeps ascending seq order and deduplicates', () => {
  let list = [];
  list = mergeBallList(list, { seq: 3, runs: 1 });
  list = mergeBallList(list, { seq: 1, runs: 4 });
  list = mergeBallList(list, { seq: 2, runs: 6 });
  list = mergeBallList(list, { seq: 2, runs: 99 }); // duplicate ignored
  assert.deepEqual(list.map((b) => b.seq), [1, 2, 3]);
  assert.equal(list[1].runs, 6);
  assert.equal(getHighestSeq(list), 3);

  const merged = mergeInitialBalls(list, [{ seq: 3 }, { seq: 4 }]);
  assert.deepEqual(merged.map((b) => b.seq), [1, 2, 3, 4]);
});

test('mergeChatList deduplicates by id', () => {
  let chats = [];
  chats = mergeChatList(chats, { id: 'c1', text: 'First' });
  chats = mergeChatList(chats, { id: 'c1', text: 'Duplicate' });
  chats = mergeChatList(chats, { id: 'c2', text: 'Second' });
  assert.deepEqual(chats.map((c) => c.id), ['c1', 'c2']);
});

test('applyBallToMatch updates runs, extras, legal balls, innings break, and skips duplicates', () => {
  let match = makeBaseMatch();

  // Wide on ball 1: +1 run, balls stays 0
  match = applyBallToMatch(match, { seq: 1, innings: 1, runs: 0, extras: { type: 'wide', runs: 1 }, wicket: { isWicket: false } });
  assert.equal(match.scoreboard.runs, 1);
  assert.equal(formatOvers(match.scoreboard.overs, match.scoreboard.balls), '0.0');

  // Replayed seq 1 must be ignored
  const afterDup = applyBallToMatch(match, { seq: 1, innings: 1, runs: 6, extras: { type: 'none', runs: 0 }, wicket: { isWicket: false } });
  assert.equal(afterDup.scoreboard.runs, 1);

  // No-ball + 4 off bat: +5 runs, balls stays 0
  match = applyBallToMatch(match, { seq: 2, innings: 1, runs: 4, extras: { type: 'no_ball', runs: 1 }, wicket: { isWicket: false } });
  assert.equal(match.scoreboard.runs, 6);
  assert.equal(formatOvers(match.scoreboard.overs, match.scoreboard.balls), '0.0');

  // 6 legal balls finish 1-over innings 1
  for (let i = 3; i <= 8; i++) {
    match = applyBallToMatch(match, { seq: i, innings: 1, runs: 1, extras: { type: 'none', runs: 0 }, wicket: { isWicket: i === 5 } });
  }
  assert.equal(match.scoreboard.runs, 12);
  assert.equal(match.scoreboard.wickets, 1);
  assert.equal(formatOvers(match.scoreboard.overs, match.scoreboard.balls), '1.0');
  assert.equal(match.status, 'innings_break');
  assert.equal(match.scoreboard.target, 13);
  assert.equal(match.scoreboard.lastSeq, 8);
});

test('getBallBadge labels wickets, boundaries, extras, and runs clearly', () => {
  assert.equal(getBallBadge({ wicket: { isWicket: true }, runs: 0 }).label, 'W');
  assert.equal(getBallBadge({ wicket: { isWicket: false }, extras: { type: 'wide', runs: 1 }, runs: 0 }).label, 'WD');
  assert.equal(getBallBadge({ wicket: { isWicket: false }, extras: { type: 'no_ball', runs: 1 }, runs: 4 }).label, 'NB+4');
  assert.equal(getBallBadge({ wicket: { isWicket: false }, extras: { type: 'none', runs: 0 }, runs: 6 }).label, '6');
  assert.equal(getBallBadge({ wicket: { isWicket: false }, extras: { type: 'none', runs: 0 }, runs: 4 }).label, '4');
  assert.equal(getBallBadge({ wicket: { isWicket: false }, extras: { type: 'none', runs: 0 }, runs: 0 }).label, '0');
});

test('isJwtExpired detects expired, valid, and malformed tokens', () => {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const validTok = `${b64({ alg: 'HS256' })}.${b64({ exp: nowSec + 3600 })}.sig`;
  const expiredTok = `${b64({ alg: 'HS256' })}.${b64({ exp: nowSec - 10 })}.sig`;
  assert.equal(isJwtExpired(validTok), false);
  assert.equal(isJwtExpired(expiredTok), true);
  assert.equal(isJwtExpired('not-a-jwt'), true);
});

test('mergeInningsSummaries upserts by cycle and innings, prevents stale pending overwrite, and sorts cleanly', () => {
  let list = [];
  list = mergeInningsSummaries(list, {
    cycleStartSeq: 0,
    innings: 1,
    status: 'pending',
    overview: '',
    highlights: [],
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'pending');

  list = mergeInningsSummaries(list, {
    cycleStartSeq: 0,
    innings: 1,
    status: 'completed',
    overview: 'IND finished on 52/2.',
    highlights: ['H1', 'H2', 'H3'],
  });
  assert.equal(list[0].status, 'completed');
  assert.equal(list[0].highlights.length, 3);

  // Stale pending event must not overwrite completed summary.
  const unchanged = mergeInningsSummaries(list, {
    cycleStartSeq: 0,
    innings: 1,
    status: 'pending',
  });
  assert.equal(unchanged[0].status, 'completed');
  assert.deepEqual(unchanged[0].highlights, ['H1', 'H2', 'H3']);

  // Cycle 1 innings 1 sorts ahead of cycle 0; innings 2 follows innings 1 within same cycle.
  list = mergeInningsSummaries(list, { cycleStartSeq: 0, innings: 2, status: 'failed' });
  list = mergeInningsSummaries(list, { cycleStartSeq: 20, innings: 1, status: 'completed', overview: 'New', highlights: ['A', 'B', 'C'] });
  assert.deepEqual(
    list.map((s) => `${s.cycleStartSeq}:${s.innings}`),
    ['20:1', '0:1', '0:2']
  );
});

test('getSummaryFailureMessage returns honest user-facing messages', () => {
  assert.match(getSummaryFailureMessage('ai_rate_limited'), /quota/i);
  assert.match(getSummaryFailureMessage('ai_timeout'), /timed out/i);
  assert.match(getSummaryFailureMessage('insufficient_data'), /ball data/i);
  assert.match(getSummaryFailureMessage('invalid_response'), /format/i);
  assert.match(getSummaryFailureMessage('unknown'), /unavailable/i);
});

test('mergeInitialBalls handles 25,000 deliveries cleanly in O(N log N) and caps retained state', () => {
  const big = Array.from({ length: 25_000 }, (_, i) => ({
    seq: i + 1,
    runs: i % 7,
  }));
  // Add duplicates and out-of-order entries to verify dedup & ordering.
  big.push({ seq: 24_999, runs: 99 }, { seq: 1, runs: 99 }, { seq: 25_001, runs: 6 });

  const start = Date.now();
  const merged = mergeInitialBalls([], big, MAX_BALLS_IN_STATE);
  const elapsedMs = Date.now() - start;

  assert.equal(merged.length, MAX_BALLS_IN_STATE);
  assert.equal(merged[0].seq, 25_001 - MAX_BALLS_IN_STATE + 1);
  assert.equal(merged[merged.length - 1].seq, 25_001);
  assert.equal(merged[merged.length - 3].runs, 24_998 % 7); // original seq 24999 kept
  assert.ok(elapsedMs < 500, `Expected fast Map merge, took ${elapsedMs}ms`);
});

test('mergeBallList bounds live ball state while preserving ascending order and dedup', () => {
  let list = [];
  for (let seq = 1; seq <= MAX_BALLS_IN_STATE + 25; seq++) {
    list = mergeBallList(list, { seq, runs: 1 });
  }
  assert.equal(list.length, MAX_BALLS_IN_STATE);
  assert.equal(list[0].seq, 26);
  assert.equal(list[list.length - 1].seq, MAX_BALLS_IN_STATE + 25);

  // Duplicate tail ignored.
  const sameRef = mergeBallList(list, { seq: MAX_BALLS_IN_STATE + 25, runs: 6 });
  assert.equal(sameRef, list);

  // Out-of-order older delivery still deduplicates and keeps bounded newest window.
  const withOlder = mergeBallList(list, { seq: 50, runs: 4 });
  assert.equal(withOlder.length, MAX_BALLS_IN_STATE);
  assert.equal(withOlder[withOlder.length - 1].seq, MAX_BALLS_IN_STATE + 25);
});

test('prependOlderBalls merges older deliveries ahead of existing balls without overwriting', () => {
  const existing = [{ seq: 101, runs: 4 }, { seq: 102, runs: 6 }];
  const older = [{ seq: 99, runs: 1 }, { seq: 100, runs: 0 }, { seq: 101, runs: 99 }];
  const merged = prependOlderBalls(existing, older, INITIAL_BALLS_LIMIT);
  assert.deepEqual(merged.map((b) => b.seq), [99, 100, 101, 102]);
  assert.equal(merged[2].runs, 4); // existing live ball preserved
});

test('mergeChatList, mergeInningsSummaries, pruneCommentaryMap, and boundedPrepend enforce caps', () => {
  let chats = [];
  for (let i = 1; i <= MAX_CHATS_IN_STATE + 15; i++) {
    chats = mergeChatList(chats, { id: `c${i}`, text: `msg ${i}` });
  }
  assert.equal(chats.length, MAX_CHATS_IN_STATE);
  assert.equal(chats[0].id, 'c16');
  assert.equal(chats[chats.length - 1].id, `c${MAX_CHATS_IN_STATE + 15}`);

  let summaries = [];
  for (let c = 0; c < MAX_SUMMARIES_IN_STATE + 5; c++) {
    summaries = mergeInningsSummaries(summaries, {
      cycleStartSeq: c * 100,
      innings: 1,
      status: 'completed',
      overview: `Cycle ${c}`,
      highlights: ['A', 'B', 'C'],
    });
  }
  assert.equal(summaries.length, MAX_SUMMARIES_IN_STATE);
  assert.equal(summaries[0].cycleStartSeq, (MAX_SUMMARIES_IN_STATE + 4) * 100);

  const bigCommentary = {};
  for (let seq = 1; seq <= MAX_COMMENTARY_IN_STATE + 40; seq++) {
    bigCommentary[seq] = `Note ${seq}`;
  }
  const pruned = pruneCommentaryMap(bigCommentary, MAX_COMMENTARY_IN_STATE);
  assert.equal(Object.keys(pruned).length, MAX_COMMENTARY_IN_STATE);
  assert.equal(pruned[1], undefined);
  assert.equal(pruned[MAX_COMMENTARY_IN_STATE + 40], `Note ${MAX_COMMENTARY_IN_STATE + 40}`);

  let hist = [];
  for (let i = 1; i <= 25; i++) {
    hist = boundedPrepend(hist, { id: i }, 20);
  }
  assert.equal(hist.length, 20);
  assert.equal(hist[0].id, 25);
  assert.equal(hist[19].id, 6);
});

test('resolveBackwardPaginationState preserves cursor across offline-to-online forward catch-up and updates on initial/backward loads', () => {
  // 1. Initial load (since=0) establishes backward cursor at seq 101.
  let pagination = resolveBackwardPaginationState(
    { hasMore: false, nextBefore: null },
    { balls: [{ seq: 101 }, { seq: 200 }], hasMore: true, nextBefore: 101, nextSince: null },
    { mode: 'initial' }
  );
  assert.deepEqual(pagination, { hasMore: true, nextBefore: 101 });

  // 2. Go offline, reconnect, and receive forward `since=200` catch-up (backend includes nextBefore: null!).
  pagination = resolveBackwardPaginationState(
    pagination,
    { balls: [{ seq: 201 }, { seq: 205 }], hasMore: false, nextBefore: null, nextSince: null },
    { mode: 'forward' }
  );
  assert.deepEqual(pagination, { hasMore: true, nextBefore: 101 });

  // Even a paginated forward catch-up (hasMore: true, nextSince: 300, nextBefore: null) must not touch backward state.
  pagination = resolveBackwardPaginationState(
    pagination,
    { balls: [{ seq: 201 }, { seq: 300 }], hasMore: true, nextBefore: null, nextSince: 300 },
    { mode: 'forward' }
  );
  assert.deepEqual(pagination, { hasMore: true, nextBefore: 101 });

  // 3. Load Older using preserved original cursor (101) updates backward cursor cleanly.
  pagination = resolveBackwardPaginationState(
    pagination,
    { balls: [{ seq: 51 }, { seq: 100 }], hasMore: true, nextBefore: 51, nextSince: null },
    { mode: 'backward' }
  );
  assert.deepEqual(pagination, { hasMore: true, nextBefore: 51 });

  // 4. Final backward page clears hasMore/nextBefore cleanly.
  pagination = resolveBackwardPaginationState(
    pagination,
    { balls: [{ seq: 1 }, { seq: 50 }], hasMore: false, nextBefore: null, nextSince: null },
    { mode: 'backward' }
  );
  assert.deepEqual(pagination, { hasMore: false, nextBefore: null });
});

test('applyOlderBallsResult ignores stale Load Older responses after switching matches or aborting', () => {
  const matchBBalls = [{ seq: 501, runs: 4 }, { seq: 502, runs: 1 }];
  const matchBPagination = { hasMore: true, nextBefore: 501 };

  // Request started for match-a, resolves after navigating to match-b -> MUST NOT apply.
  const staleSwitch = applyOlderBallsResult({
    requestMatchId: 'match-a',
    activeMatchId: 'match-b',
    aborted: false,
    currentBalls: matchBBalls,
    currentPagination: matchBPagination,
    data: { balls: [{ seq: 1, runs: 6 }], hasMore: false, nextBefore: null },
  });
  assert.equal(staleSwitch.applied, false);
  assert.equal(staleSwitch.balls, matchBBalls);
  assert.equal(staleSwitch.pagination, matchBPagination);

  // Request aborted while still on match-b -> MUST NOT apply.
  const abortedResult = applyOlderBallsResult({
    requestMatchId: 'match-b',
    activeMatchId: 'match-b',
    aborted: true,
    currentBalls: matchBBalls,
    currentPagination: matchBPagination,
    data: { balls: [{ seq: 499, runs: 2 }], hasMore: false, nextBefore: null },
  });
  assert.equal(abortedResult.applied, false);
  assert.equal(abortedResult.balls, matchBBalls);
  assert.equal(abortedResult.pagination, matchBPagination);

  // Matching, non-aborted response applies older page and updates backward cursor.
  const validResult = applyOlderBallsResult({
    requestMatchId: 'match-b',
    activeMatchId: 'match-b',
    aborted: false,
    currentBalls: matchBBalls,
    currentPagination: matchBPagination,
    data: { balls: [{ seq: 499, runs: 2 }, { seq: 500, runs: 0 }], hasMore: true, nextBefore: 499 },
  });
  assert.equal(validResult.applied, true);
  assert.deepEqual(validResult.balls.map((b) => b.seq), [499, 500, 501, 502]);
  assert.deepEqual(validResult.pagination, { hasMore: true, nextBefore: 499 });
});

test('api.getMatchBalls forwards explicit cycleOnly and MatchDetail requests cycle-only history explicitly', async () => {
  const origFetch = globalThis.fetch;
  const requestedUrls = [];
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return {
      ok: true,
      headers: { get: () => 'application/json' },
      async json() {
        return { balls: [], hasMore: false, nextBefore: null, nextSince: null, cycleStartSeq: 0 };
      },
    };
  };

  try {
    await api.getMatchBalls('demo', 25, { limit: 50 });
    await api.getMatchBalls('demo', 0, { limit: 100, cycleOnly: true });
    await api.getMatchBalls('demo', 0, { before: 101, limit: 50, cycleOnly: true });

    assert.equal(requestedUrls[0], '/api/matches/demo/balls?since=25&limit=50');
    assert.equal(requestedUrls[1], '/api/matches/demo/balls?since=0&limit=100&cycleOnly=true');
    assert.equal(requestedUrls[2], '/api/matches/demo/balls?since=0&before=101&limit=50&cycleOnly=true');
  } finally {
    globalThis.fetch = origFetch;
  }

  const matchDetailSrc = fs.readFileSync(
    new URL('../src/components/MatchDetail.jsx', import.meta.url),
    'utf8'
  );
  const callCount = (matchDetailSrc.match(/api\.getMatchBalls\(/g) || []).length;
  const explicitCount = (matchDetailSrc.match(/cycleOnly:\s*true/g) || []).length;
  assert.equal(callCount, 3);
  assert.equal(explicitCount, 3);
});
