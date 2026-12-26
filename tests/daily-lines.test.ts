import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { buildDaily, FINALS_SCOREBOARD } from '../scripts/build-daily.ts';
import {
  DAILY_SLOTS, dailyFile, emptyDay, leagueDailyPanelState, parseDailyDay, parseDailyFile, serializeDailyDay, STOPPED_NOTE, type DailyLedgerDay,
} from '../src/daily-ledger.ts';
import { dailyLineSpread, expandMargins, lineGame, marginCounts, parseDailyLines, type DailyLinesFile } from '../src/daily-lines.ts';
import { renderDailyPanel } from '../src/daily-panel.ts';
import type { RateCard, Slate } from '../src/types.ts';

const morning = new Date('2026-12-05T18:00:00Z');
/** Hockey stopped posting on December 25, 2026. These keep its slots open to test how its picks post and grade. */
const SLOTS = { ...DAILY_SLOTS, nhl_spread: 1, nhl_prop: 1 };
const start = '2026-12-06T00:00:00Z';
const team = (name: string, abbreviation: string) => ({ name, abbreviation });
const board = {
  events: [{
    id: '401', date: '2026-12-06T00:00Z',
    competitions: [{
      status: { type: { state: 'pre', completed: false } },
      odds: [{ provider: { name: 'DraftKings' }, pointSpread: { home: { close: { line: '-1.5', odds: '+170' } }, away: { close: { line: '+1.5', odds: '-205' } } } }],
    }],
  }],
};
// The home team wins by two or more in 4,200 of 10,000 draws.
const margins = Float64Array.from([...Array(4200).fill(2), ...Array(2000).fill(1), ...Array(3800).fill(-1)]);
// A model that sees the home side winning by two or more in 5,500 of 10,000 draws, against a market that prices it at 35.5%.
const strong = Float64Array.from([...Array(5500).fill(2), ...Array(1500).fill(1), ...Array(3000).fill(-1)]);
const game = { id: '401', start_time: '2026-12-06T00:00:00.000Z', home: team('Boston Bruins', 'BOS'), away: team('Buffalo Sabres', 'BUF') };

test('a line entry keeps the margins as counts and the scoreboard’s current puck line', () => {
  assert.deepEqual(marginCounts([1, -1, 1, 2.0]), [[-1, 1], [1, 2], [2, 1]]);
  assert.deepEqual(expandMargins([[-1, 1], [1, 2]]), [-1, 1, 1]);
  const entry = lineGame(game, margins, board, morning)!;
  assert.equal(entry.start, start);
  assert.deepEqual(entry.margins, [[-1, 3800], [1, 2000], [2, 4200]]);
  assert.deepEqual(entry.quotes, [{ source: 'ESPN scoreboard', book: 'DraftKings', captured_at: '2026-12-05T18:00:00Z', home_spread: -1.5, home_odds: 170, away_odds: -205 }]);
  assert.equal(lineGame({ ...game, start_time: '2026-12-06T01:00:00Z' }, margins, board, morning), null, 'a moved start waits for the next slate');
  assert.equal(lineGame({ ...game, id: '402' }, margins, board, morning), null, 'an unpriced game has no entry');
  const file: DailyLinesFile = { schema_version: 1, league: 'nhl', built_at: morning.toISOString(), games: [entry] };
  assert.deepEqual(parseDailyLines(JSON.stringify(file), 'nhl'), file);
  assert.equal(parseDailyLines(JSON.stringify(file), 'cbb'), null, 'one league never reads the other’s file');
});

test('an NHL puck line is priced from the simulated margins blended with the market, and is never a qualified pick', async () => {
  const { blendChance, MODEL_WEIGHT, noVigChance } = await import('../src/market-blend.ts');
  // The raw 42% read straight against the +170 break-even (37.0%) claimed a 13% return. Pulled toward the market's
  // no-vig 35.5% by the puck line weight it is 36.5%, under the break-even, so nothing is posted.
  assert.equal(dailyLineSpread(lineGame(game, margins, board, morning)!, 'nhl', morning), null);
  const entry = lineGame(game, strong, board, morning)!;
  const pick = dailyLineSpread(entry, 'nhl', morning)!;
  assert.equal(pick.title, 'Boston Bruins -1.5');
  assert.equal(pick.matchup, 'BUF at BOS');
  assert.equal(pick.modelProbability, blendChance(0.55, noVigChance(170, -205)!, MODEL_WEIGHT.nhl_spread));
  assert.ok(pick.modelProbability < 0.39 && pick.expectedReturn > 0 && pick.expectedReturn < 0.05);
  assert.equal(pick.grade, 'THIN');
  assert.deepEqual(pick.settle, { kind: 'spread', side: 'home', home_spread: -1.5, home: 'BOS', away: 'BUF' });
  assert.equal(dailyLineSpread(entry, 'nhl', new Date('2026-12-06T00:30:00Z')), null, 'not after the start');
  assert.equal(dailyLineSpread(entry, 'nhl', new Date('2026-12-05T05:00:00Z')), null, 'not before its Chicago day');
});

test('the bets step posts one NHL and one college basketball team bet, grades them on the final, and keeps their own records', () => {
  const nhl: DailyLinesFile = { schema_version: 1, league: 'nhl', built_at: morning.toISOString(), games: [lineGame(game, strong, board, morning)!] };
  const cbbBoard = structuredClone(board);
  cbbBoard.events[0]!.id = '501';
  cbbBoard.events[0]!.competitions[0]!.odds[0]!.pointSpread = { home: { close: { line: '-6.5', odds: '-110' } }, away: { close: { line: '+6.5', odds: '-110' } } };
  // Auburn covers +6.5 in 70% of draws, which blends to 54.2% against the -110 break-even of 52.4%.
  const cbbMargins = Float64Array.from([...Array(3000).fill(10), ...Array(7000).fill(3)]);
  const cbb: DailyLinesFile = {
    schema_version: 1, league: 'cbb', built_at: morning.toISOString(),
    games: [lineGame({ ...game, id: '501', home: team('Kansas Jayhawks', 'KU'), away: team('Auburn Tigers', 'AUB') }, cbbMargins, cbbBoard, morning)!],
  };
  const slate = { date: '2026-12-04', games: [] } as unknown as Slate;
  const card = { games: [] } as unknown as RateCard;
  const days = new Map<string, DailyLedgerDay>();
  const base = { slate, card, picks: null, calibration: null, events: new Map(), days, lines: { nhl, cbb }, slots: SLOTS };
  const first = buildDaily({ ...base, finals: new Map(), now: morning });
  assert.deepEqual(first.posted.map((pick) => [pick.category, pick.title]), [['nhl_spread', 'Boston Bruins -1.5'], ['cbb_spread', 'Auburn Tigers +6.5']]);
  assert.equal(buildDaily({ ...base, finals: new Map(), now: morning }).posted.length, 0, 'an open pick holds its slot');
  const later = new Date('2026-12-06T04:00:00Z');
  const graded = buildDaily({ ...base, finals: new Map([['401', { home: 4, away: 2 }], ['501', { home: 70, away: 66 }]]), now: later });
  assert.equal(graded.settled, 2);
  assert.equal(graded.file.record.nhl_spread.wins, 1);
  assert.equal(graded.file.record.nhl_spread.units, 1.7);
  assert.equal(graded.file.record.cbb_spread.wins, 1);
  assert.equal(parseDailyDay(serializeDailyDay(days.get('2026-12-05')!))?.picks.length, 2);
  assert.equal(FINALS_SCOREBOARD.nhl_spread, 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard');
  assert.match(FINALS_SCOREBOARD.cbb_spread, /mens-college-basketball\/scoreboard\?groups=50/);
});

test('an older published file without the new leagues still reads, and each league panel shows its own picks', () => {
  const day = emptyDay('2026-12-05');
  const file = dailyFile(new Map([['2026-12-05', day]]), ['2026-12-05'], morning);
  const { nhl_spread: _nhl, cbb_spread: _cbb, ...older } = file.record;
  const parsed = parseDailyFile(JSON.stringify({ ...file, record: older }))!;
  assert.equal(parsed.record.nhl_spread.picks, 0);
  assert.equal(parsed.record.cbb_spread.picks, 0);
  const games = [{ status: 'scheduled', start_time: start }];
  const nhlState = leagueDailyPanelState(parsed, 'nhl_spread', games, morning);
  assert.deepEqual(nhlState.notes, [STOPPED_NOTE.nhl_spread]);
  assert.deepEqual(leagueDailyPanelState(parsed, 'cbb_spread', games, morning).notes, ['No college pick yet today. One posts once a game still to tip has a line.']);
  const { document } = parseHTML(renderDailyPanel(nhlState));
  assert.equal(document.querySelector('h2')?.textContent, 'NHL game picks');
  const cbbState = leagueDailyPanelState(parsed, 'cbb_spread', [{ status: 'scheduled', start_time: '2026-12-07T01:00:00Z' }], morning);
  assert.match(cbbState.notes[0] ?? '', /^No college games left today\. Next pick: Sunday, Dec 6\.$/);
  assert.equal(leagueDailyPanelState(null, 'nhl_spread', games, morning).status, 'unavailable');
});

const propRow = (type: string, athlete: string, line: number, odds: string) => ({
  athlete: { $ref: `http://sports.core.api.espn.com/v2/sports/hockey/leagues/nhl/seasons/2027/athletes/${athlete}?lang=en` },
  type: { name: type }, current: { target: { value: line } }, odds: { american: { value: odds } },
});

test('NHL player totals read as over-then-under pairs, and a lone or one-sided row is skipped', async () => {
  const { parseNhlPropBets } = await import('../src/daily-lines.ts');
  const payload = { items: [
    propRow('Total Shots on Goal', '11', 2.5, '-120'), propRow('Total Shots on Goal', '11', 2.5, '+100'),
    propRow('Total Saves', '30', 24.5, 'EVEN'), propRow('Total Saves', '30', 24.5, '-130'),
    propRow('Total Points', '12', 0.5, '+120'),
    propRow('Anytime Goalscorer', '11', 0.5, '+300'),
  ] };
  assert.deepEqual(parseNhlPropBets(payload, '2026-12-05T18:00:00Z'), [
    { athlete_id: '11', market: 'shots', line: 2.5, over_odds: -120, under_odds: 100, book: 'DraftKings', captured_at: '2026-12-05T18:00:00Z' },
    { athlete_id: '30', market: 'saves', line: 24.5, over_odds: 100, under_odds: -130, book: 'DraftKings', captured_at: '2026-12-05T18:00:00Z' },
  ]);
});

test('the NHL player prop of the day is priced from the calibrated draws, posted, and graded on the box score', async () => {
  const { calibratedCounts, dailyNhlProp } = await import('../src/daily-lines.ts');
  // Shots pulled halfway toward a median of 3: draws of 1 and 5 become 2 and 4.
  assert.deepEqual(calibratedCounts([1, 3, 3, 5], 1, 0.5), [[2, 1], [3, 2], [4, 1]]);
  const entry = lineGame(game, strong, board, morning)!;
  // The market alone has scored best on NHL shots on goal, so a shots total is never posted however far the
  // simulation is from its price.
  entry.props = {
    players: [{ id: '11', name: 'Sky Shooter', play: 0.97, counts: { shots: [[1, 3000], [2, 2500], [3, 2500], [4, 2000]] } }],
    quotes: [{ athlete_id: '11', market: 'shots', line: 2.5, over_odds: 140, under_odds: -170, book: 'DraftKings', captured_at: '2026-12-05T18:00:00Z' }],
  };
  assert.equal(dailyNhlProp(entry, morning), null);
  // A point in 60% of draws at +140 blends with the market's 39.8% to 43.8%, over the 41.7% break-even.
  entry.props = {
    players: [{ id: '11', name: 'Sky Shooter', play: 0.97, counts: { points: [[0, 4000], [1, 3500], [2, 2500]] } }],
    quotes: [{ athlete_id: '11', market: 'points', line: 0.5, over_odds: 140, under_odds: -170, book: 'DraftKings', captured_at: '2026-12-05T18:00:00Z' }],
  };
  const offer = dailyNhlProp(entry, morning)!;
  assert.equal(offer.title, 'Sky Shooter Over 0.5 points');
  assert.ok(Math.abs(offer.modelProbability - 0.438) < 1e-3);
  assert.ok(offer.expectedReturn > 0 && offer.expectedReturn < 0.06);
  assert.equal(offer.grade, 'THIN');
  assert.deepEqual(offer.settle, { kind: 'nhl_prop', athlete_id: '11', market: 'points', side: 'over', line: 0.5 });
  assert.equal(dailyNhlProp({ ...entry, props: { ...entry.props, players: [{ ...entry.props.players[0]!, play: 0.5 }] } }, morning), null, 'a doubtful player is skipped');

  const nhl: DailyLinesFile = { schema_version: 1, league: 'nhl', built_at: morning.toISOString(), games: [entry] };
  const days = new Map<string, DailyLedgerDay>();
  const base = { slate: { date: '2026-12-04', games: [] } as unknown as Slate, card: { games: [] } as unknown as RateCard, picks: null, calibration: null, events: new Map(), days, lines: { nhl }, slots: SLOTS };
  const first = buildDaily({ ...base, finals: new Map(), now: morning });
  assert.deepEqual(first.posted.map((pick) => pick.category).sort(), ['nhl_prop', 'nhl_spread']);
  const later = new Date('2026-12-06T04:00:00Z');
  const finals = new Map([['401', { home: 4, away: 2 }]]);
  const waiting = buildDaily({ ...base, finals, now: later });
  assert.equal(waiting.file.record.nhl_prop.pending, 1, 'the prop waits for the box score');
  const line = (id: string, shots: number) => ({ id, name: 'x', position: 'W' as const, toi: 15, goals: 0, assists: 1, shots, blocks: 0, shots_against: 0, saves: 0 });
  const box = { id: '401', home: { players: [line('11', 3)] }, away: { players: [] } } as unknown as import('../src/nhl/boxscore.ts').NhlBoxGame;
  const graded = buildDaily({ ...base, finals, now: later, nhlBoxes: new Map([['401', box]]) });
  assert.deepEqual([graded.file.record.nhl_prop.wins, graded.file.record.nhl_prop.units], [1, 1.4]);
  const sat = { ...box, home: { players: [line('99', 3)] } } as typeof box;
  const days2 = new Map<string, DailyLedgerDay>();
  buildDaily({ ...base, days: days2, finals: new Map(), now: morning });
  const voided = buildDaily({ ...base, days: days2, finals, now: later, nhlBoxes: new Map([['401', sat]]) });
  assert.equal(voided.file.record.nhl_prop.voids, 1, 'a scratched player voids');
  assert.equal(leagueDailyPanelState(graded.file, 'nhl_prop', [], later).today[0]?.title, 'Sky Shooter Over 0.5 points');
});
