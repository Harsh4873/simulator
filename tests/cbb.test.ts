import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import { parseCbbCache, serializeCbbCache, type CbbCache, type CbbResult } from '../src/cbb/cache.ts';
import { parseCbbRoster, parseCbbScoreboard, parseCbbSummary, parseMajorTeams, type CbbBoxGame, type CbbLine } from '../src/cbb/espn.ts';
import {
  adjust,
  cbbSeed,
  expectedPoints,
  fitPlayRates,
  fitRatings,
  leagueRates,
  simulateGame,
  teamPlan,
  walkForward,
  DEFAULT_CALIBRATION,
  DEFAULT_PLAY_RATES,
} from '../src/cbb/model.ts';
import { parseCbbSlate, renderCbbSlate, type CbbSlate } from '../src/cbb/slate.ts';
import { publishedBand, seasonDays } from '../scripts/build-cbb-slate.ts';
import { mulberry32, normal, poisson } from '../src/rng.ts';

const summary = JSON.parse(readFileSync('tests/fixtures/cbb-summary.json', 'utf8')) as Record<string, unknown>;
const scoreboard = JSON.parse(readFileSync('tests/fixtures/cbb-scoreboard.json', 'utf8')) as Record<string, unknown>;

test('the scoreboard reads teams, conference ids, ranks and finals, and skips odds', () => {
  const games = parseCbbScoreboard(scoreboard);
  assert.equal(games.length, 1);
  const game = games[0]!;
  assert.equal(game.status, 'final');
  assert.equal(game.home.abbreviation, 'HALL');
  assert.equal(game.home.short_name, 'Seton Hall');
  assert.equal(game.home.conference_id, '4');
  assert.equal(game.away.conference_id, '8');
  assert.equal(game.home.score, 72);
  assert.equal(game.away.score, 57);
  assert.equal(game.home.rank, null, 'ESPN marks unranked teams 99');
  assert.equal(game.home.record, '8-1');
  assert.match(game.home.logo_url ?? '', /^https:\/\/a\.espncdn\.com\//);
  assert.equal(JSON.stringify(game).includes('3.5'), false);
  assert.throws(() => parseCbbScoreboard({}), /Invalid/);
});

test('a scheduled game has no score and keeps its poll rank', () => {
  const copy = structuredClone(scoreboard) as { events: { competitions: { status: unknown; competitors: { score: string; curatedRank: unknown }[] }[] }[] };
  const competition = copy.events[0]!.competitions[0]!;
  competition.status = { type: { name: 'STATUS_SCHEDULED', state: 'pre', completed: false } };
  competition.competitors[0]!.curatedRank = { current: 12 };
  const [game] = parseCbbScoreboard(copy);
  assert.equal(game!.status, 'scheduled');
  assert.equal(game!.home.score, null);
  assert.equal(game!.home.rank, 12);
});

test('a final box score keeps players who took the floor, with every counting stat', () => {
  const game = parseCbbSummary(summary);
  assert.ok(game);
  assert.equal(game.id, '401909801');
  assert.equal(game.season, 2027);
  assert.equal(game.home.abbr, 'HALL');
  assert.equal(game.home.points, 72);
  assert.equal(game.away.points, 57);
  for (const side of [game.home, game.away]) {
    assert.ok(side.players.length >= 7 && side.players.length <= 13);
    assert.ok(side.players.every((line) => line.min > 0));
    const points = side.players.reduce((sum, line) => sum + line.pts, 0);
    assert.equal(points, side.points, `${side.abbr} player points add up to the score`);
    for (const line of side.players) {
      assert.equal(line.pts, 2 * (line.fgm - line.tpm) + 3 * line.tpm + line.ftm);
      assert.ok(['G', 'F', 'C'].includes(line.position));
    }
  }
  const kostic = [...game.home.players, ...game.away.players].find((line) => line.name === 'Andrej Kostic');
  assert.equal(kostic, undefined, 'a did-not-play row is left out');
});

test('a summary that is not final is not a box score', () => {
  const copy = structuredClone(summary) as { header: { competitions: { status: unknown }[] } };
  copy.header.competitions[0]!.status = { type: { state: 'in', completed: false } };
  assert.equal(parseCbbSummary(copy), null);
  assert.equal(parseCbbSummary({}), null);
});

test('the groups listing names the five major conferences only', () => {
  const teams = parseMajorTeams({
    groups: [{ name: 'NCAA Division I', children: [
      { abbreviation: 'sec', teams: [{ id: '2' }, { id: '8' }] },
      { abbreviation: 'big12', teams: [{ id: '9' }] },
      { abbreviation: 'mwest', teams: [{ id: '21' }] },
    ] }],
  });
  assert.deepEqual([...teams], [['2', 'SEC'], ['8', 'SEC'], ['9', 'Big 12']]);
});

test('a roster reads ids, positions and any listed injury', () => {
  const roster = parseCbbRoster({ athletes: [
    { id: '1', displayName: 'A Guard', position: { abbreviation: 'G' }, injuries: [] },
    { id: '2', displayName: 'A Center', position: { abbreviation: 'C' }, injuries: [{ status: 'Out' }] },
    { displayName: 'No id' },
  ] });
  assert.deepEqual(roster, [
    { id: '1', name: 'A Guard', position: 'G', injury: null },
    { id: '2', name: 'A Center', position: 'C', injury: 'Out' },
  ]);
});

test('season days follow the league calendar, or every day from November 1 without one', () => {
  assert.deepEqual(seasonDays(scoreboard, 2027, '2026-12-01'), ['2026-11-03', '2026-11-04']);
  assert.deepEqual(seasonDays(scoreboard, 2027, '2026-11-03'), ['2026-11-03']);
  const fallback = seasonDays({}, 2027, '2026-11-04');
  assert.deepEqual(fallback, ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']);
});

// A small synthetic season: teams with known strengths, box scores for games with a major team.
function season(seed = 11, teams = 60, majors = 20, days = 32) {
  const rng = mulberry32(seed);
  const strength = Array.from({ length: teams }, (_, i) => (i < majors ? 6 : -3) + 5 * normal(rng));
  const offense = strength.map((value) => value / 2 + 1.5 * normal(rng));
  const ids = strength.map((_, i) => String(100 + i));
  const roster = ids.map((team) =>
    Array.from({ length: 11 }, (_, k) => ({ id: `${team}-${k}`, name: `Player ${team}-${k}`, position: (k % 5 < 2 ? 'G' : k % 5 < 4 ? 'F' : 'C') as CbbLine['position'], min: Math.max(3, 33 - 3 * k), ppm: 0.22 + 0.16 * rng() })),
  );
  const results: CbbResult[] = [];
  const games: CbbBoxGame[] = [];
  let next = 1;
  for (let day = 0; day < days; day += 1) {
    const start = new Date(Date.UTC(2026, 10, 3 + day, 1)).toISOString();
    const order = ids.map((_, i) => i).sort(() => rng() - 0.5);
    for (let at = 0; at + 1 < order.length; at += 2) {
      if (rng() < 0.55) continue;
      const h = order[at]!;
      const a = order[at + 1]!;
      const neutral = rng() < 0.1;
      const edge = neutral ? 0 : 1.6;
      const shared = 5 * normal(rng);
      let hs = Math.round(71 + offense[h]! - (strength[a]! - offense[a]!) + edge + shared + 8 * normal(rng));
      const as = Math.round(71 + offense[a]! - (strength[h]! - offense[h]!) - edge + shared + 8 * normal(rng));
      if (hs === as) hs += 1;
      const id = String(next++);
      results.push({ id, start_time: start, home: ids[h]!, away: ids[a]!, home_score: hs, away_score: as, neutral });
      if (h >= majors && a >= majors) continue;
      const side = (team: number, points: number) => {
        const players = roster[team]!.filter((player) => player.min > 8 || rng() > 0.2);
        const weights = players.map((player) => player.min * player.ppm);
        const sum = weights.reduce((x, y) => x + y, 0);
        const lines: CbbLine[] = players.map((player, k) => {
          const pts = poisson((points * weights[k]!) / sum, rng);
          return { id: player.id, name: player.name, position: player.position, starter: k < 5, min: player.min, pts, fgm: 0, fga: 0, tpm: poisson(pts / 12, rng), tpa: 0, ftm: 0, fta: 0, oreb: poisson(player.min * 0.04, rng), dreb: poisson(player.min * 0.1, rng), ast: poisson(player.min * 0.06, rng), stl: 0, blk: 0, tov: 0, pf: 0 };
        });
        return { id: ids[team]!, abbr: `T${team}`, points, players: lines };
      };
      games.push({ id, start_time: start, season: 2027, season_type: 2, neutral, home: side(h, hs), away: side(a, as) });
    }
  }
  return { ids, strength, results, games, majors: new Set(ids.slice(0, majors)) };
}

test('the cache round-trips one game per line', () => {
  const { results, games } = season(3, 20, 10, 4);
  const cache: CbbCache = { schema_version: 1, season: 2027, days: ['2026-11-04', '2026-11-03'], teams: { '100': { abbr: 'T0', name: 'Team 0', conf: '8' }, '101': { abbr: 'T1', name: 'Team 1', conf: null } }, results, games };
  const text = serializeCbbCache(cache);
  const parsed = parseCbbCache(text);
  assert.ok(parsed);
  assert.deepEqual(parsed.days, ['2026-11-03', '2026-11-04']);
  assert.deepEqual(parsed.teams['101'], { abbr: 'T1', name: 'Team 1', conf: null });
  assert.equal(parsed.results.length, results.length);
  assert.deepEqual(parsed.games.find((game) => game.id === games[0]!.id), games[0]);
  assert.ok(text.split('\n').length > results.length + games.length);
  assert.equal(parseCbbCache('{"schema_version":2}'), null);
  assert.equal(parseCbbCache('not json'), null);
});

test('ratings recover team strength and the home floor from scores alone', () => {
  const { ids, strength, results } = season();
  const ratings = fitRatings(results, Date.UTC(2027, 0, 1), () => false);
  const net = ids.map((id) => (ratings.off.get(id) ?? 0) - (ratings.def.get(id) ?? 0));
  const mean = (values: number[]) => values.reduce((x, y) => x + y, 0) / values.length;
  const mx = mean(net);
  const my = mean(strength);
  const cov = net.reduce((sum, value, i) => sum + (value - mx) * (strength[i]! - my), 0);
  const corr = cov / Math.sqrt(net.reduce((sum, value) => sum + (value - mx) ** 2, 0) * strength.reduce((sum, value) => sum + (value - my) ** 2, 0));
  assert.ok(corr > 0.85, `correlation ${corr}`);
  assert.ok(ratings.home > 0.5 && ratings.home < 3, `home ${ratings.home}`);
  assert.ok(Math.abs(ratings.mu - 71) < 3, `league ${ratings.mu}`);
  // Nothing at or after the cutoff is used.
  const early = fitRatings(results, Date.parse(results[0]!.start_time), () => false);
  assert.equal(early.off.size, 0);
});

test('teams from outside Division I are rated as a group first', () => {
  const results: CbbResult[] = Array.from({ length: 30 }, (_, i) => ({ id: String(i), start_time: new Date(Date.UTC(2026, 10, 3 + i)).toISOString(), home: String(i % 5), away: `x${i}`, home_score: 85, away_score: 55, neutral: i % 2 === 0 }));
  const outside = (team: string) => team.startsWith('x');
  const ratings = fitRatings(results, Date.UTC(2027, 0, 1), outside);
  assert.ok(ratings.outsideOff - ratings.outsideDef < -15, 'the group is far weaker');
  const unseen = expectedPoints(ratings, '0', 'x-new', 0, outside) - expectedPoints(ratings, 'x-new', '0', 0, outside);
  assert.ok(unseen > 15, `a new outside opponent starts from the group, margin ${unseen}`);
});

test('last season carries into a team that has not played, and fades as it plays', () => {
  const prior = { season: 2026, off: { '1': 10, '2': -10 }, def: { '1': -10, '2': 10 } };
  const settings = { ridge: 3, halfLifeDays: 3650, carry: 0.5 };
  const none = fitRatings([], Date.UTC(2027, 0, 1), () => false, settings, prior);
  assert.equal(expectedPoints(none, '1', '2', 0, () => false) - expectedPoints(none, '2', '1', 0, () => false), 20);
  const even: CbbResult[] = Array.from({ length: 20 }, (_, i) => ({ id: String(i), start_time: new Date(Date.UTC(2026, 10, 3 + i)).toISOString(), home: i % 2 ? '1' : '2', away: i % 2 ? '2' : '1', home_score: 70, away_score: 70, neutral: true }));
  const played = fitRatings(even, Date.UTC(2027, 0, 1), () => false, settings, prior);
  const margin = expectedPoints(played, '1', '2', 0, () => false) - expectedPoints(played, '2', '1', 0, () => false);
  assert.ok(margin > 0 && margin < 5, `margin ${margin}`);
  const without = fitRatings(even, Date.UTC(2027, 0, 1), () => false, { ...settings, carry: 0 }, prior);
  assert.ok(Math.abs(expectedPoints(without, '1', '2', 0, () => false) - expectedPoints(without, '2', '1', 0, () => false)) < 1e-6);
});

test('a team plan reads minutes and rates from box scores, and a roster removes departed players', () => {
  const { games, ids } = season();
  const asOf = Date.UTC(2026, 11, 10);
  const league = leagueRates(games, asOf);
  const plan = teamPlan(games, ids[0]!, 'T0', asOf, league);
  assert.ok(plan.games > 3);
  assert.ok(plan.players.length >= 8 && plan.players.length <= 13);
  const top = plan.players[0]!;
  assert.ok(top.min > 25 && top.min < 40, `minutes ${top.min}`);
  assert.ok(top.rates.pts > 0.1 && top.rates.pts < 0.6);
  const roster = plan.players.slice(1).map((player) => ({ id: player.id, name: player.name, position: player.position, injury: player.id === plan.players[1]!.id ? 'Out' : null }));
  const trimmed = teamPlan(games, ids[0]!, 'T0', asOf, league, DEFAULT_PLAY_RATES, roster);
  assert.equal(trimmed.players.some((player) => player.id === top.id), false, 'off the roster');
  assert.equal(trimmed.players.some((player) => player.id === plan.players[1]!.id), false, 'listed out');
  const rates = fitPlayRates(games, new Set([ids[0]!]), asOf);
  assert.equal(rates.length, 8);
  assert.ok(rates[0]! > 0.85, `rotation ${rates[0]}`);
  assert.ok(rates[0]! >= rates[4]!, 'regulars play more often than the bench');
});

test('a simulated game is reproducible, scores add up, and players play their minutes', () => {
  const { games, ids, results } = season();
  const asOf = Date.UTC(2026, 11, 10);
  const league = leagueRates(games, asOf);
  const ratings = fitRatings(results, asOf, () => false);
  const input = {
    home: teamPlan(games, ids[0]!, 'T0', asOf, league),
    away: teamPlan(games, ids[1]!, 'T1', asOf, league),
    league,
    home_points: expectedPoints(ratings, ids[0]!, ids[1]!, 1, () => false),
    away_points: expectedPoints(ratings, ids[1]!, ids[0]!, -1, () => false),
  };
  const one = simulateGame(input, 3000, cbbSeed('g1'));
  const two = simulateGame(input, 3000, cbbSeed('g1'));
  assert.deepEqual(one.projection, two.projection);
  const projection = one.projection;
  assert.ok(Math.abs(projection.home_points.mean - input.home_points) < 1.5);
  assert.ok(Math.abs(projection.margin.mean - (input.home_points - input.away_points)) < 1.5);
  assert.ok(projection.home_win > 0 && projection.home_win < 1);
  assert.equal(projection.players.length, input.home.players.length + input.away.players.length);
  for (const player of projection.players) {
    assert.ok(player.stats.min.p90 <= 45);
    assert.ok(player.stats.tpm.mean <= player.stats.pts.mean / 3 + 1e-9);
    assert.ok(Math.abs(player.stats.pra.mean - (player.stats.pts.mean + player.stats.reb.mean + player.stats.ast.mean)) < 1e-6);
  }
  const homePoints = projection.players.filter((player) => player.side === 'home').reduce((sum, player) => sum + player.play * player.stats.pts.mean, 0);
  assert.ok(Math.abs(homePoints - projection.home_points.mean) < 3, `players ${homePoints} vs team ${projection.home_points.mean}`);
});

test('the walk-forward check beats picking the home side and lands near 8 in 10 coverage', () => {
  const { results, games, majors } = season(5, 60, 20, 34);
  const walk = walkForward(results, games, majors, () => false, 200);
  assert.ok(walk.games > 60, `games ${walk.games}`);
  assert.ok(walk.win_brier < walk.base_brier, `${walk.win_brier} vs ${walk.base_brier}`);
  assert.ok(walk.from! >= '2026-11-16');
  for (const key of ['margin', 'combined', 'pts'] as const) {
    const share = walk.coverage[key]!;
    assert.ok(share > 0.7 && share < 0.9, `${key} ${share}`);
  }
  assert.ok(walk.calibration.side_sd > 5 && walk.calibration.side_sd < 12, `side ${walk.calibration.side_sd}`);
});

test('published bands are whole numbers widened outward', () => {
  assert.deepEqual(publishedBand({ mean: 12.34, p10: 6.2, p50: 11.6, p90: 17.1 }), { mean: 12.3, p10: 6, p50: 12, p90: 18 });
  assert.deepEqual(adjust({ mean: 10, p10: 6, p50: 10, p90: 14 }, 1, 1.5), { mean: 10, p10: 4, p50: 10, p90: 16 });
  assert.deepEqual(adjust({ mean: 10, p10: 6, p50: 10, p90: 14 }, 1.1, 1), { mean: 11, p10: 6.6000000000000005, p50: 11, p90: 15.400000000000002 });
  assert.equal(DEFAULT_CALIBRATION.temperature, 1);
});

function slateFile(now: Date): CbbSlate {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const side = (id: string, name: string, abbreviation: string, conference: string | null) => ({ id, name: `${name} Mascots`, short_name: name, abbreviation, score: null, logo_url: null, color: '#112233', alternate_color: null, record: '5-2', rank: null, conference });
  const band = (p50: number) => ({ mean: p50, p10: Math.max(0, p50 - 4), p50, p90: p50 + 5 });
  const stats = { min: band(31), pts: band(15), reb: band(6), ast: band(3), tpm: band(2), pra: band(24) };
  return {
    sport: 'cbb',
    source: 'ESPN',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    conferences: ['ACC', 'Big East', 'Big Ten', 'Big 12', 'SEC'],
    games: [{
      id: '9001',
      start_time: new Date(now.getTime() + 3_600_000).toISOString(),
      status: 'scheduled',
      venue: 'Allen Fieldhouse',
      neutral_site: false,
      conference_game: true,
      away: side('2', 'Auburn', 'AUB', 'SEC'),
      home: { ...side('3', 'Kansas', 'KU', 'Big 12'), rank: 7 },
      sim: {
        draws: 10000,
        away_points: band(70),
        home_points: band(76),
        margin: { mean: 6, p10: -8, p50: 6, p90: 20 },
        combined: band(146),
        home_win: 0.68,
        players: [{ id: '55', name: 'Jay Guard', side: 'home', position: 'G', play: 0.95, stats }],
      },
      note: 'Simulated from results before this game.',
    }],
    later: [],
    ratings: [{ id: '3', abbreviation: 'KU', name: 'Kansas', conference: 'Big 12', record: '5-2', games: 7, offense: 9.1, defense: -6.2, net: 15.3 }],
    model: { fitted: true, name: 'cbb-sim-v1', note: 'Each game is played 10,000 times.', validation: { games: 300, from: '2026-11-17', through: today, win_brier: 0.17, base_brier: 0.24, margin_mae: 8.9, combined_mae: 12.1, player_rows: 5000, coverage: { margin: 0.8, pts: 0.79 }, mae: { pts: 3.9 } } },
  };
}

test('the published slate validates, rejects market fields, and renders team and player projections', () => {
  const now = new Date();
  const file = slateFile(now);
  const parsed = parseCbbSlate(JSON.stringify(file));
  assert.ok(parsed);
  assert.equal(parseCbbSlate(JSON.stringify({ ...file, games: [{ ...file.games[0], odds: { details: 'KU -6' } }] })), null);
  assert.equal(parseCbbSlate(JSON.stringify({ ...file, sport: 'nfl' })), null);
  const broken = structuredClone(file);
  broken.games[0]!.sim!.margin = { mean: 6, p10: 9, p50: 6, p90: 20 };
  assert.equal(parseCbbSlate(JSON.stringify(broken)), null);
  const { document } = parseHTML(`<div id="root">${renderCbbSlate(parsed, now)}</div>`);
  const text = document.querySelector('#root')?.textContent ?? '';
  assert.match(text, /College basketball · ACC, Big East, Big Ten, Big 12, SEC/);
  assert.match(text, /AUB 70 – 76 KU/);
  assert.match(text, /KU 68%/);
  assert.match(text, /KU by 6\.0/);
  assert.match(text, /Big 12 game/);
  assert.match(text, /Jay Guard/);
  assert.match(text, /Team ratings/);
  assert.match(text, /Kansas/);
  assert.equal(/Checked on|Brier|How these are made/.test(text), false);
  assert.equal(/moneyline|odds|spread/i.test(text), false);
  assert.equal(document.querySelectorAll('[data-cbb-player]').length, 1);
  assert.equal(document.querySelector('.cbb-rank')?.textContent, '7');
});

test('a stale or empty slate says so', () => {
  const now = new Date();
  const file = slateFile(now);
  const old = { ...file, dates: ['2026-01-01', '2026-01-02'] as [string, string], games: [] };
  const html = renderCbbSlate(parseCbbSlate(JSON.stringify(old))!, now);
  assert.match(html, /not the current Chicago window/);
  assert.match(html, /no games for today or yesterday/);
});
