import test from 'node:test';
import assert from 'node:assert/strict';
import { lineGame } from '../src/daily-lines.ts';
import { archiveSnapshot, lineSnapshot, parseNhlLineArchive, serializeNhlLineArchive } from '../src/nhl/line-archive.ts';

const board = {
  events: [{
    id: '401', date: '2026-12-06T00:00Z',
    competitions: [{
      competitors: [{homeAway: 'home', team: {abbreviation: 'BOS'}}, {homeAway: 'away', team: {abbreviation: 'BUF'}}],
      status: { type: { state: 'pre', completed: false } },
      odds: [{
        provider: { name: 'DraftKings' }, overUnder: 6.5,
        moneyline: { home: { close: { odds: '-150' } }, away: { close: { odds: '+130' } } },
        pointSpread: { home: { close: { line: '-1.5', odds: '+170' } }, away: { close: { line: '+1.5', odds: '-205' } } },
      }],
    }],
  }],
};
const game = { id: '401', start_time: '2026-12-06T00:00:00.000Z', home: { name: 'Boston Bruins', abbreviation: 'BOS' }, away: { name: 'Buffalo Sabres', abbreviation: 'BUF' } };
const margins = Float64Array.from([...Array(60).fill(2), ...Array(40).fill(-1)]);
const combined = Float64Array.from([...Array(70).fill(5), ...Array(30).fill(8)]);

function entryAt(now: Date) {
  const entry = lineGame(game, margins, board, now)!;
  entry.props = {
    players: [{ id: '9', name: 'A Skater', play: 1, counts: { shots: [[1, 30], [3, 70]] } }],
    quotes: [{ athlete_id: '9', market: 'shots', line: 2.5, over_odds: -120, under_odds: 100, book: 'DraftKings', captured_at: now.toISOString() }],
  };
  return entry;
}

test('a snapshot keeps the markets, the simulated margins and totals, and each prop with the model’s chance', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const snap = lineSnapshot(entryAt(now), board, 0.6123456, combined, '2026-12-05T18:00:00Z')!;
  assert.deepEqual(snap.markets, [{ book: 'DraftKings', home_ml: -150, away_ml: 130, home_spread: -1.5, home_spread_odds: 170, away_spread_odds: -205, total: 6.5 }]);
  assert.equal(snap.model.home_win, 0.6123);
  assert.deepEqual(snap.model.margins, [[-1, 40], [2, 60]]);
  assert.deepEqual(snap.model.totals, [[5, 70], [8, 30]]);
  assert.deepEqual(snap.props, [['9', 'shots', 2.5, -120, 100, 0.7, 2.4]]);
});

test('the archive keeps the first snapshot and replaces only the latest one before the start', () => {
  const ids = { eventId: '401', start: '2026-12-06T00:00:00Z', home: 'BOS', away: 'BUF' };
  const first = lineSnapshot(entryAt(new Date('2026-12-05T16:00:00Z')), board, 0.6, combined, '2026-12-05T16:00:00Z')!;
  const second = { ...first, at: '2026-12-05T23:30:00Z', model: { ...first.model, home_win: 0.62 } };
  const late = { ...first, at: '2026-12-06T00:10:00Z' };
  let archive = parseNhlLineArchive('', '2026-12-05');
  archive = archiveSnapshot(archive, ids, first);
  archive = archiveSnapshot(archive, ids, second);
  archive = archiveSnapshot(archive, ids, late);
  archive = archiveSnapshot(archive, ids, first);
  assert.equal(archive.games.length, 1);
  assert.equal(archive.games[0]!.open.at, '2026-12-05T16:00:00Z');
  assert.equal(archive.games[0]!.last.at, '2026-12-05T23:30:00Z');
  assert.deepEqual(parseNhlLineArchive(serializeNhlLineArchive(archive), '2026-12-05'), archive);
  assert.deepEqual(parseNhlLineArchive(serializeNhlLineArchive(archive), '2026-12-06').games, [], 'another day starts empty');
});

test('only a matched pair of total prices accompanies the archived threshold', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const odds = board.events[0]!.competitions[0]!.odds[0]!;
  const priced = structuredClone(board);
  const quote = priced.events[0]!.competitions[0]!.odds[0]!;
  const total = {over: {close: {line: 'o6.5', odds: '-115'}}, under: {close: {line: 'u6.5', odds: '+105'}}};
  Object.assign(quote, {total});
  const snap = () => lineSnapshot(entryAt(now), priced, .6, combined, now.toISOString())!.markets[0]!;
  assert.equal(snap().total_over_odds, -115);
  assert.equal(snap().total_under_odds, 105);
  total.under.close.line = 'u5.5';
  assert.equal(snap().total_over_odds, undefined);
  assert.equal(snap().total, odds.overUnder);
});

test('a late fetch, started event or changed fixture cannot enter the NHL price snapshot', () => {
  const at = new Date('2026-12-05T23:59:00Z');
  const entry = entryAt(at);
  const snapshot = (payload: unknown, when = at.toISOString()) => lineSnapshot(entry, payload, 0.5, combined, when);
  assert.equal(snapshot(board, game.start_time), null);
  const changed = structuredClone(board);
  const competition = changed.events[0]!.competitions[0]!;
  competition.status.type.state = 'in';
  assert.equal(snapshot(changed), null);
  competition.status.type.state = 'pre';
  changed.events[0]!.date = '2026-12-06T00:10:00Z';
  assert.equal(snapshot(changed), null);
  changed.events[0]!.date = game.start_time;
  competition.competitors.reverse();
  assert.ok(snapshot(changed));
  competition.competitors[0]!.team.abbreviation = 'NYR';
  assert.equal(snapshot(changed), null);
  entry.props!.quotes[0]!.captured_at = game.start_time;
  assert.deepEqual(snapshot(board)!.props, []);
});

test('a moved puck drop retains separate quote histories for each fixture identity', () => {
  const ids = { eventId: game.id, start: game.start_time, home: 'BOS', away: 'BUF' };
  const at = new Date('2026-12-05T18:00:00Z');
  const first = lineSnapshot(entryAt(at), board, 0.6, combined, at.toISOString())!;
  const old = archiveSnapshot(parseNhlLineArchive('', '2026-12-05'), ids, first);
  const moved = archiveSnapshot(old, {...ids, start: '2026-12-06T02:00:00Z'}, {...first, at: '2026-12-06T00:30:00Z'});
  assert.equal(moved.games.length, 2);
  assert.deepEqual(moved.games[0], old.games[0]);
  assert.equal(moved.games[1]!.open.at, moved.games[1]!.last.at);
});

test('NHL total prices require explicit opposite sides of one representation at the same line', () => {
  const at = new Date('2026-12-05T18:00:00Z');
  const prices = (offer: Record<string, unknown>) => {
    const payload = structuredClone(board);
    Object.assign(payload.events[0]!.competitions[0]!.odds[0]!, offer);
    return lineSnapshot(entryAt(at), payload, .5, combined, at.toISOString())!.markets[0]!;
  };
  const over = { close: { line: 'o6.5', odds: 'EVEN' } };
  assert.equal(prices({total:{over}, underOdds: -125}).total_over_odds, undefined);
  assert.equal(prices({total:{over, under:{close:{line:'o6.5', odds:-120}}}}).total_under_odds, undefined);
  assert.equal(prices({total:{over, under:{close:{line:'u6.5', odds:-120}}}}).total_over_odds, 100);
  assert.equal(prices({overOdds: -115, underOdds: 105}).total_under_odds, 105);
});

test('two rows for one provider retain their own puck-line threshold and two prices', () => {
  const at = new Date('2026-12-05T18:00:00Z');
  const source = structuredClone(board);
  const offers = source.events[0]!.competitions[0]!.odds;
  const other = structuredClone(offers[0]!);
  other.pointSpread.home.close = { line: '-2.5', odds: '+260' };
  other.pointSpread.away.close = { line: '+2.5', odds: '-310' };
  offers.push(other);
  const entry = lineGame(game, margins, source, at)!;
  const snap = lineSnapshot(entry, source, .5, combined, at.toISOString())!;
  assert.deepEqual(snap.markets.map((q) => [q.home_spread, q.home_spread_odds, q.away_spread_odds]),
    [[-1.5, 170, -205], [-2.5, 260, -310]]);
});
