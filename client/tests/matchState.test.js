import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBallToMatch,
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
