import test from 'node:test';
import assert from 'node:assert/strict';
import { lineGame } from '../src/daily-lines.ts';
import { archiveSnapshot, lineSnapshot, parseNhlLineArchive, serializeNhlLineArchive } from '../src/nhl/line-archive.ts';

const board = {
  events: [{
    id: '401', date: '2026-12-06T00:00Z',
    competitions: [{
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
  const snap = lineSnapshot(entryAt(now), board, 0.6123456, combined, '2026-12-05T18:00:00Z');
  assert.deepEqual(snap.markets, [{ book: 'DraftKings', home_ml: -150, away_ml: 130, home_spread: -1.5, home_spread_odds: 170, away_spread_odds: -205, total: 6.5 }]);
  assert.equal(snap.model.home_win, 0.6123);
  assert.deepEqual(snap.model.margins, [[-1, 40], [2, 60]]);
  assert.deepEqual(snap.model.totals, [[5, 70], [8, 30]]);
  assert.deepEqual(snap.props, [['9', 'shots', 2.5, -120, 100, 0.7, 2.4]]);
});

test('the archive keeps the first snapshot and replaces only the latest one before the start', () => {
  const ids = { eventId: '401', start: '2026-12-06T00:00:00Z', home: 'BOS', away: 'BUF' };
  const first = lineSnapshot(entryAt(new Date('2026-12-05T16:00:00Z')), board, 0.6, combined, '2026-12-05T16:00:00Z');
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
