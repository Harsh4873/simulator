import test from 'node:test';
import assert from 'node:assert/strict';
import { distOf, recentLog } from '../src/nhl/props-data.ts';
import { defaultLine, distChances, distMean, distValues, parseNhlLine, renderNhlProps, initialNhlPropsState } from '../src/nhl/props.ts';
import { parseNhlSlate } from '../src/nhl/feed.ts';
import type { NhlBoxGame, NhlLine } from '../src/nhl/boxscore.ts';

test('distOf counts whole values and trims empty ends', () => {
  const dist = distOf([30, 31, 31, 32, 32, 32, 33, 33, 34])!;
  assert.equal(dist.lo, 30);
  assert.equal(dist.p.length, 5);
  assert.ok(Math.abs(dist.p.reduce((a, b) => a + b, 0) - 1) < 0.01);
});

test('distOf matches a calibrated chance of at least one', () => {
  const values = [...Array(600).fill(0), ...Array(300).fill(1), ...Array(100).fill(2)];
  const dist = distOf(values, 0.5)!;
  assert.equal(dist.p[0], 0.5);
  assert.ok(Math.abs(dist.p[1]! - 0.375) < 1e-3);
  assert.ok(Math.abs(dist.p[2]! - 0.125) < 1e-3);
});

test('over, under and the default line', () => {
  const dist = { lo: 0, p: [0.1, 0.2, 0.3, 0.25, 0.15] };
  const at = distChances(dist, 2.5);
  assert.ok(Math.abs(at.over - 0.4) < 1e-9 && Math.abs(at.under - 0.6) < 1e-9 && at.push === 0);
  const push = distChances(dist, 2);
  assert.ok(Math.abs(push.push - 0.3) < 1e-9);
  assert.equal(defaultLine(dist), 2.5);
  assert.ok(Math.abs(distMean(dist) - 2.15) < 1e-9);
  assert.equal(distValues(dist, 100).length, 100);
  assert.equal(parseNhlLine('2.4'), 2.5);
  assert.equal(parseNhlLine('-1'), null);
  assert.equal(parseNhlLine(''), null);
});

function line(id: string, shots: number, position: NhlLine['position'] = 'C'): NhlLine {
  return { id, name: id, position, toi: 18, goals: 0, assists: 1, shots, blocks: 0, shots_against: 0, saves: 0 };
}

function box(id: string, start: string, home: string, away: string, homePlayers: NhlLine[]): NhlBoxGame {
  const team = (abbr: string, players: NhlLine[]) => ({ id: abbr, abbr, score: 2, goals: 2, shots: 30, pp_goals: 0, pp_chances: 2, players });
  return { id, start_time: start, season: 2027, season_type: 2, periods: 3, neutral: false, home: team(home, homePlayers), away: team(away, []) };
}

test('recentLog lists the team games before the start, with null when he sat', () => {
  const games = [
    box('1', '2026-11-01T00:00:00Z', 'AAA', 'BBB', [line('p', 3)]),
    box('2', '2026-11-03T00:00:00Z', 'AAA', 'CCC', []),
    box('3', '2026-11-05T00:00:00Z', 'AAA', 'DDD', [line('p', 5)]),
    box('4', '2026-11-09T00:00:00Z', 'AAA', 'EEE', [line('p', 9)]),
  ];
  const log = recentLog(games, 'AAA', Date.parse('2026-11-08T00:00:00Z'), [{ id: 'p', position: 'C' }]);
  assert.deepEqual(log.games.map((game) => game.opp), ['BBB', 'CCC', 'DDD']);
  assert.equal(log.games[0]!.date, '2026-10-31');
  assert.deepEqual(log.values.get('p')!.shots, [3, null, 5]);
  assert.deepEqual(log.values.get('p')!.points, [1, null, 1]);
});

function slateWith(players: unknown[]): string {
  const band = { mean: 1, p10: 0, p50: 1, p90: 2 };
  const side = (abbr: string) => ({ name: abbr, abbreviation: abbr, score: null, logo_url: null, color: null, alternate_color: null });
  const start = new Date(Date.now() + 3_600_000).toISOString();
  return JSON.stringify({
    sport: 'nhl',
    source: 'test',
    generated_at: new Date().toISOString(),
    timezone: 'America/Chicago',
    dates: ['2026-12-04', '2026-12-05'],
    games: [
      {
        id: 'g1', start_time: start, status: 'scheduled', away: side('AAA'), home: side('BBB'), venue: null, neutral_site: false, ended: null,
        projection: null, projection_note: 'note',
        sim: {
          draws: 10, away_goals: band, home_goals: band, away_shots: band, home_shots: band, margin: band, combined: band, home_win: 0.5,
          regulation: { home: 0.4, tie: 0.2, away: 0.4 }, players,
          recent: { away: [{ date: '2026-12-01', opp: 'CCC', home: true }], home: [] },
        },
      },
    ],
    later: [],
    model: { fitted: true, name: 'm', note: 'n', validation: null },
  });
}

test('the feed accepts histograms and recent values, and rejects bad ones', () => {
  const player = { id: 'p1', name: 'Skater One', side: 'away', position: 'C', status: null, play: 1, stats: {}, goal: 0.3, point: 0.5, assist: 0.3,
    dist: { shots: { lo: 0, p: [0.2, 0.3, 0.3, 0.2] } }, recent: { shots: [4] } };
  const parsed = parseNhlSlate(slateWith([player]));
  assert.ok(parsed);
  assert.deepEqual(parsed.games[0]!.sim!.players[0]!.dist!.shots!.p, [0.2, 0.3, 0.3, 0.2]);
  assert.equal(parseNhlSlate(slateWith([{ ...player, dist: { shots: { lo: 0, p: [1.5] } } }])), null);
  assert.equal(parseNhlSlate(slateWith([{ ...player, recent: { bogus: [1] } }])), null);
  const html = renderNhlProps(parsed, { ...initialNhlPropsState(), player: 'g1:p1' }, new Date());
  assert.match(html, /Skater One/);
  assert.match(html, /data-nhlp-line/);
  assert.match(html, /history-opp[^>]*>CCC</);
  const older = parseNhlSlate(slateWith([{ ...player, dist: undefined, recent: undefined }]))!;
  assert.match(renderNhlProps(older, initialNhlPropsState(), new Date()), /next data refresh/);
});
