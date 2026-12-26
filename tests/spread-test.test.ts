import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDaily } from '../scripts/build-daily.ts';
import { dailyFile, dailyPanelState, parseDailyFile, type DailyLedgerDay } from '../src/daily-ledger.ts';
import { renderDailyPanel, spreadTestText } from '../src/daily-panel.ts';
import { coverChance, isSpreadTestRow, spreadTestLine, spreadTestRow, spreadTestSummary, updateSpreadTest, type SpreadTestRow } from '../src/spread-test.ts';
import type { RateCard, Slate, SpreadQuote } from '../src/types.ts';

const row = (changes: Partial<SpreadTestRow> = {}): SpreadTestRow => ({
  event_id: '1', date: '2026-12-10', tip: '2026-12-11T01:00:00Z', at: '2026-12-11T00:20:00Z', model: 'possessions-v11', line: -3.5, home: 0.6, odds: [-110, -110], ...changes,
});

test('the cover chance leaves pushes out, and the row keeps the spread, the chance and the odds it was read at', () => {
  assert.equal(coverChance([5, 5, 5, 3, 1], -3), 0.75);
  assert.equal(coverChance([3, 3], -3), null);
  const made = spreadTestRow({ event_id: '1', start_time: '2026-12-11T01:00Z' }, [5, 5, 5, 3, 1], { home_spread: -3, home_odds: -105, away_odds: -115 }, 'possessions-v11', new Date('2026-12-11T00:20:00.500Z'));
  assert.deepEqual(made, row({ line: -3, home: 0.75, odds: [-105, -115] }));
  assert.equal(isSpreadTestRow({ ...row(), line: -3.25 }), false);
  assert.equal(isSpreadTestRow({ ...row(), home: 1 }), false);
});

test('a game is reread until its tip, then only its final margin is added', () => {
  const before = new Date('2026-12-11T00:40:00Z');
  const first = updateSpreadTest([row()], [row({ home: 0.55, line: -4.5 })], new Map(), before);
  assert.deepEqual(first.map((item) => [item.home, item.line]), [[0.55, -4.5]]);
  const after = new Date('2026-12-11T04:00:00Z');
  const late = updateSpreadTest(first, [row({ home: 0.9 })], new Map([['1', 7]]), after);
  assert.deepEqual(late.map((item) => [item.home, item.margin]), [[0.55, 7]]);
  assert.deepEqual(updateSpreadTest(late, [], new Map([['1', -20]]), after), late, 'a final is read once');
  assert.equal(updateSpreadTest([row()], [], new Map([['1', 7]]), before)[0].margin, undefined, 'a game that has not started has no final');
});

test('each finished game counts one unit on the likelier side at its own odds', () => {
  const rows = [
    row({ margin: 7 }), // home -3.5 covers
    row({ event_id: '2', margin: 1 }), // home -3.5 misses
    row({ event_id: '3', home: 0.4, odds: undefined, margin: 1 }), // away +3.5 covers at the usual -110
    row({ event_id: '4', line: -4, margin: 4 }), // push
    row({ event_id: '5', home: 0.5, margin: 9 }), // no side
    row({ event_id: '6' }), // still to play
  ];
  assert.deepEqual(spreadTestLine(rows), { games: 4, wins: 2, losses: 1, pushes: 1, units: 0.82, from: '2026-12-10' });
  assert.equal(spreadTestLine([row()]), null);
  const summary = spreadTestSummary([row({ event_id: '9', date: '2026-11-02', home: 0.52, margin: -10 }), ...rows])!;
  assert.deepEqual([summary.all.wins, summary.all.losses, summary.all.from], [2, 2, '2026-11-02']);
  assert.deepEqual([summary.sure?.wins, summary.sure?.losses], [2, 1], 'a 52% side is not one it is sure of');
});

test('the panel says how the simulation does on every game, and a file without the count still reads', () => {
  const all = { games: 382, wins: 203, losses: 179, pushes: 0, units: 5.55, from: '2026-10-30' };
  const sure = { games: 186, wins: 102, losses: 84, pushes: 0, units: 8.73, from: '2026-10-30' };
  assert.equal(spreadTestText({ all, sure }),
    'The simulation’s side of every NBA game since Oct 30, picked or not: 203–179 (53.1%). When it’s at least 56% sure: 102–84 (54.8%). At -110 you need 52.4%.');
  assert.doesNotMatch(spreadTestText({ all, sure: { ...sure, games: 8 } }), /sure/);
  const now = new Date('2026-12-25T23:00:00Z');
  const file = parseDailyFile(JSON.stringify(dailyFile(new Map(), ['2026-12-25'], now, { all, sure })))!;
  assert.deepEqual(file.spread_test, { all, sure });
  assert.equal(parseDailyFile(JSON.stringify({ ...file, spread_test: { all: { wins: 'x' } } }))?.spread_test, undefined);
  const slate = { date: '2026-12-25', games: [] } as unknown as Slate;
  assert.match(renderDailyPanel(dailyPanelState(file, slate, null, now, 'spread')), /203–179 \(53\.1%\)/);
  assert.doesNotMatch(renderDailyPanel(dailyPanelState(file, slate, null, now, 'prop')), /203–179/);
});

test('the refresh keeps the simulation’s side of every NBA game with a current spread, whether or not a pick is posted', () => {
  const fixture = 'tests/fixtures/generation-2026-11-02';
  const card = { ...JSON.parse(readFileSync(join(fixture, 'rate-card.json'), 'utf8')) as RateCard, generated_at: '2026-11-02T22:00:00Z' };
  const fixtureSlate = JSON.parse(readFileSync(join(fixture, 'slate.json'), 'utf8')) as Slate;
  const quote: SpreadQuote = { source: 'ESPN scoreboard', book: 'DraftKings', captured_at: '2026-11-02T22:15:00Z', home_spread: -3, home_odds: -110, away_odds: -110 };
  const games = fixtureSlate.games.filter((game) => card.games.some((rate) => rate.event_id === game.event_id)).slice(0, 2)
    .map((game, index) => ({ ...game, date: '2026-11-02', status_state: 'pre', completed: false, start_time: `2026-11-03T0${index}:00:00Z`, spread_quotes: index ? [{ ...quote, captured_at: '2026-11-02T20:00:00Z' }] : [quote] }));
  // A 51% cover chance is too small to post, and still counts in the test. The second game's price is over two hours old.
  const draw = () => ({ margins: [...Array(510).fill(5), ...Array(490).fill(1)], awayTotals: [], homeTotals: [], playerDraws: new Map() }) as never;
  const base = { slate: { ...fixtureSlate, date: '2026-11-02', games }, card, picks: null, calibration: null, events: new Map(), days: new Map<string, DailyLedgerDay>(), draw };
  const first = buildDaily({ ...base, finals: new Map(), now: new Date('2026-11-02T22:30:00Z') });
  assert.equal(first.posted.length, 0);
  assert.deepEqual(first.spreadTest.map((item) => [item.event_id, item.line, item.home]), [[games[0].event_id, -3, 0.51]]);
  assert.equal(first.file.spread_test, undefined, 'nothing to report before a final');
  const finals = new Map([[games[0].event_id, { home: 105, away: 100 }]]);
  const late = buildDaily({ ...base, spreadTest: first.spreadTest, finals, now: new Date('2026-11-03T06:00:00Z') });
  assert.equal(late.spreadTest[0].margin, 5);
  assert.equal(late.file.spread_test?.all.wins, 1);
});
