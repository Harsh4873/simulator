import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gradingBox } from '../scripts/grade-posted.ts';
import { settleDailyPick, type PostedDailyPick } from '../src/daily-ledger.ts';
import { parseCompletedSummary } from '../src/parse-summary.ts';
import { settle } from '../src/pick-ledger.ts';
import type { LedgerFile } from '../src/picks.ts';

function summary() {
  const keys = ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'freeThrowsMade-freeThrowsAttempted', 'rebounds', 'assists'];
  const team = (id: string, points: number) => ({
    team: { id }, statistics: [{ keys, athletes: Array.from({ length: 5 }, (_, i) => ({
      athlete: { id: `${id}-${i}` }, didNotPlay: false, stats: ['48', String(points), '4-8', '0-0', `${points - 8}-${points - 8}`, '12', '6'],
    })) }],
  });
  const teams = [team('away', 10), team('home', 11)];
  teams[0].statistics[0].athletes.push({ athlete: { id: 'uncertain' }, didNotPlay: false, stats: ['--', '0', '0-0', '0-0', '0-0', '0', '0'] });
  return {
    header: { id: '1', season: { year: 2027, type: 2 }, competitions: [{ date: '2026-11-30T23:00:00Z', status: { period: 4, type: { state: 'post', completed: true } },
      competitors: [{ id: 'away', homeAway: 'away', score: '50' }, { id: 'home', homeAway: 'home', score: '55' }] }] },
    boxscore: { players: teams },
  };
}

test('a fully reconciled final grades a posted player even when an unrelated zero-stat row lacks minutes', () => {
  const raw = summary();
  const events = new Map([['1', gradingBox(raw, '1')]]);
  const recovered = parseCompletedSummary(raw, '1');
  assert.deepEqual(recovered.unknown_minutes, ['uncertain']);
  assert.equal(recovered.players.length, 10);
  assert.ok(!recovered.participation!.some(p => p.athlete_id === 'uncertain'));
  events.set('1', JSON.parse(JSON.stringify(recovered))); // Grade the same way after a cache round trip.
  const ledger = JSON.parse(readFileSync('data/pick-ledger/2026-11-30.json', 'utf8')) as LedgerFile;
  const base = { ...ledger.rows[0], e: '1', m: 'reb' as const, result: undefined };
  ledger.rows = ['away-0', 'uncertain', 'absent'].map(a => ({ ...base, a }));
  assert.equal(settle(ledger, events), 2);
  assert.deepEqual(ledger.rows.map(r => r.result), [{ actual: 12, min: 48 }, undefined, { void: 'dnp' }]);
  assert.equal(settle(ledger, events), 0);
  const pick = JSON.parse(readFileSync('data/daily-ledger/2026-11-30.json', 'utf8')).picks.find((p: PostedDailyPick) => p.category === 'prop');
  const now = new Date('2026-12-03T12:00:00Z');
  pick.eventId = '1';
  pick.settle.athlete_id = 'away-0';
  assert.equal(settleDailyPick(pick, new Map(), events, now)?.actual, 12);
  pick.settle.athlete_id = 'uncertain';
  assert.equal(settleDailyPick(pick, new Map(), events, now), null);
  // A known final with missing player statistics stays open beyond the unplayed-game timeout.
  assert.equal(settleDailyPick(pick, new Map([['1', { home: 55, away: 50 }]]), new Map(), new Date('2026-12-08T12:00:00Z')), null);
});

test('the grading box rejects a mismatched event, nonfinal, contradictory player line or partial team', () => {
  assert.throws(() => gradingBox(summary(), '2'));
  const live = summary();
  live.header.competitions[0].status.type.completed = false;
  assert.throws(() => gradingBox(live, '1'));
  const partial = summary();
  partial.boxscore.players[1].statistics[0].athletes.pop();
  assert.throws(() => gradingBox(partial, '1'));
  const contradictory = summary();
  contradictory.boxscore.players[0].statistics[0].athletes[5].stats[1] = '2';
  assert.throws(() => gradingBox(contradictory, '1'));
});
