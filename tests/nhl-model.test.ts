import test from 'node:test';
import assert from 'node:assert/strict';
import { minutesOf, packGame, parseNhlCache, parseNhlSummary, serializeNhlCache, unpackGame } from '../src/nhl/boxscore.ts';
import { datesBetween, nhlStatuses, parseNhlRoster } from '../src/nhl/espn.ts';
import { parseNhlSlate, renderNhlSlate } from '../src/nhl/feed.ts';
import {
  assistMixFor,
  chooseSettings,
  crps,
  fitRatings,
  finalMarginShares,
  DEFAULT_SETTINGS,
  goalieStarts,
  IDENTITY_CALIBRATION,
  nhlSeed,
  planGame,
  pregamePlan,
  playChance,
  playedDayBefore,
  playedRoster,
  scoreEffect,
  simulateGame,
  starterOf,
  walkForward,
} from '../src/nhl/projection.ts';
import { hasHistory, publishedSim, simBasis, simulationEarned } from '../scripts/build-nhl-slate.ts';
import { nhlSeason, summaryOf } from './helpers/nhl-season.ts';

test('an NHL summary reads goals without the shootout winner, shots, ice time and the goalie of record', () => {
  const { games } = nhlSeason(12, 9, 4);
  const game = games.find((g) => g.periods === 5 && g.home.score > g.away.score)!;
  const parsed = parseNhlSummary(summaryOf(game));
  assert.ok(parsed);
  assert.equal(parsed.periods, 5);
  assert.equal(parsed.home.score, game.home.goals + 1);
  assert.equal(parsed.home.goals, game.home.players.reduce((sum, line) => sum + line.goals, 0));
  assert.equal(parsed.away.shots, game.away.shots);
  assert.equal(parsed.home.players.length, 19);
  const keeper = starterOf(parsed.home)!;
  assert.equal(keeper.position, 'G');
  assert.equal(keeper.saves, game.home.players.find((line) => line.position === 'G')!.saves);
  assert.equal(minutesOf('23:12'), 23.2);
  assert.equal(parseNhlSummary({ header: { competitions: [{ status: { type: { state: 'pre' } } }] } }), null);
});

test('the NHL cache round-trips and keeps its settled date', () => {
  const { games } = nhlSeason(3, 4, 4);
  const names: Record<string, string> = { stale: 'Nobody Now' };
  const cache = { schema_version: 1 as const, season: 2027, through: '2026-10-10', names, games: games.map((game) => packGame(game, names)) };
  const text = serializeNhlCache(cache);
  const parsed = parseNhlCache(text);
  assert.ok(parsed);
  assert.equal(parsed.through, '2026-10-10');
  assert.equal(parsed.names.stale, undefined, 'a name no game uses is dropped');
  assert.deepEqual(unpackGame(parsed.games[0]!, parsed), [...games].sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id))[0]);
  assert.equal(parseNhlCache(text.replace('"names":{', '"nameless":{')), null);
  assert.equal(parseNhlCache('{"schema_version":2}'), null);
  assert.deepEqual(datesBetween('2026-10-30', '2026-11-02'), ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']);
});

test('an NHL roster keeps skaters and goalies with their injury notes, and the injury report outranks them', () => {
  const roster = parseNhlRoster(
    {
      team: { id: '12' },
      athletes: [
        { position: 'Centers', items: [{ id: '1', displayName: 'A Center', position: { abbreviation: 'C' }, injuries: [] }] },
        { position: 'Defense', items: [{ id: '2', displayName: 'A Defender', position: { abbreviation: 'D' }, injuries: [{ date: '2026-10-19T13:56Z', status: 'Injured Reserve' }] }] },
        { position: 'Goalies', items: [{ id: '3', displayName: 'A Goalie', position: { abbreviation: 'G' }, injuries: [] }] },
      ],
    },
    '12',
  );
  assert.deepEqual(roster.map((player) => player.position), ['C', 'D', 'G']);
  const statuses = nhlStatuses(new Map([['1', 'Day-To-Day']]), roster);
  assert.equal(statuses.get('1'), 'Day-To-Day');
  assert.equal(statuses.get('2'), 'Injured Reserve');
  assert.equal(playChance('Injured Reserve'), 0);
  assert.equal(playChance('Out'), 0);
  assert.equal(playChance('Day-To-Day'), 0.6);
  assert.equal(playChance(null), 1);
  assert.throws(() => parseNhlRoster({ team: { id: '9' }, athletes: [] }, '12'));
});

test('a back-to-back marks down the goalie who started last night', () => {
  const starts = goalieStarts([{ id: 'a', starts: 3, lastStart: 2 }, { id: 'b', starts: 1, lastStart: 1 }], null);
  assert.ok(starts.get('a')! > 0.7);
  const tired = goalieStarts([{ id: 'a', starts: 3, lastStart: 2 }, { id: 'b', starts: 1, lastStart: 1 }], 'a');
  assert.ok(tired.get('a')! < starts.get('a')!);
  assert.ok(Math.abs([...tired.values()].reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
  const mix = assistMixFor(1.65);
  assert.ok(Math.abs(mix[1]! + 2 * mix[2]! - 1.65) < 0.06);
});

test('ratings rank the synthetic teams by the strength they were built with', () => {
  const { games, teams } = nhlSeason(40, 5, 8);
  const asOf = Date.parse(games.at(-1)!.start_time) + 86_400_000;
  const shots = fitRatings(games, asOf, (side) => side.shots, { ridge: 4, halfLifeDays: 1000 });
  const ranked = [...teams].sort((a, b) => shots.off.get(b.abbr)! - shots.off.get(a.abbr)!).map((team) => team.abbr);
  // Teams were built strongest last: the fitted order should nearly match (rank correlation above 0.8).
  const n = teams.length;
  const d2 = teams.reduce((sum, team, index) => sum + (ranked.indexOf(team.abbr) - (n - 1 - index)) ** 2, 0);
  assert.ok(1 - (6 * d2) / (n * (n * n - 1)) > 0.8, ranked.join(','));
  assert.ok(shots.mu > 25 && shots.mu < 31);
});

test('the pressure to equalize applies symmetrically to close games and stops at three goals', () => {
  for (const direction of [-1, 1]) {
    assert.equal(scoreEffect(direction, 'v5'), direction * 0.15);
    assert.equal(scoreEffect(direction * 2, 'v5'), direction * 0.3);
    for (const lead of [3, 4, 7]) {
      assert.equal(scoreEffect(direction * lead, 'v4'), direction * 0.3);
      assert.equal(scoreEffect(direction * lead, 'v5'), 0);
    }
  }
  const shares = finalMarginShares(Float64Array.of(1, -1, 2, -3, 4, -6));
  assert.equal(shares.oneGoal, 2 / 6);
  assert.equal(shares.fourPlus, 2 / 6);
  assert.equal(shares.homeByFour, 1 / 6);
  assert.equal(shares.awayByFour, 1 / 6);
  assert.equal(shares.winningMargin, 17 / 6);
});

test('each draw adds up: skater goals and the shootout make the score, and a goalie saves what he faced', () => {
  const { games } = nhlSeason(30, 6, 8);
  const last = games.at(-1)!;
  const asOf = Date.parse(last.start_time) + 86_400_000;
  const plan = planGame(games, last.home.abbr, last.away.abbr, false, asOf);
  assert.equal(plan.home.skaters.length > 0, true);
  assert.ok(Math.abs(plan.home.goalies.reduce((sum, goalie) => sum + goalie.start, 0) - 1) < 1e-9);
  const draws = 2000;
  const sim = simulateGame(plan.home, plan.away, false, draws, 11, IDENTITY_CALIBRATION);
  const again = simulateGame(plan.home, plan.away, false, draws, 11, IDENTITY_CALIBRATION);
  assert.deepEqual(sim.projection.home_win, again.projection.home_win);
  const regulation = sim.projection.regulation;
  assert.ok(Math.abs(regulation.home + regulation.tie + regulation.away - 1) < 1e-9);
  assert.ok(regulation.tie > 0.12 && regulation.tie < 0.35, `regulation ties ${regulation.tie}`);
  for (let draw = 0; draw < draws; draw += 1) {
    for (const [plan2, score] of [[plan.home, sim.raw.homeScore], [plan.away, sim.raw.awayScore]] as const) {
      let goals = 0;
      for (const skater of plan2.skaters) goals += sim.raw.tally.get(skater.id)!.goals[draw]!;
      const margin = sim.raw.homeScore[draw]! - sim.raw.awayScore[draw]!;
      // A shootout adds one to the winner's score and nothing to any line.
      assert.ok(score[draw]! - goals === 0 || (score[draw]! - goals === 1 && Math.abs(margin) === 1), `draw ${draw}`);
    }
    assert.notEqual(sim.raw.homeScore[draw], sim.raw.awayScore[draw]);
  }
  const keeper = sim.projection.players.find((player) => player.position === 'G' && player.side === 'home')!;
  assert.ok(keeper.stats.saves!.mean > 15 && keeper.stats.saves!.mean < 40);
  const combined = sim.projection.combined.mean;
  assert.ok(combined > 4.5 && combined < 7.5, `combined ${combined}`);
  const shooter = sim.projection.players.filter((player) => player.position !== 'G').sort((a, b) => b.stats.shots!.mean - a.stats.shots!.mean)[0]!;
  assert.ok(shooter.goal > 0.1 && shooter.goal < 0.6);
  assert.ok(shooter.point >= shooter.goal);
});

test('empty-net goals are team shots no goalie faced: skater shots make the team total and saves plus goals against make shots faced', () => {
  const { games } = nhlSeason(30, 6, 8);
  const last = games.at(-1)!;
  const plan = planGame(games, last.home.abbr, last.away.abbr, false, Date.parse(last.start_time) + 86_400_000);
  // Everyone dresses and one goalie starts, so each draw's lines can be added up exactly.
  for (const side of [plan.home, plan.away]) {
    for (const skater of side.skaters) skater.play = 1;
    side.goalies = [{ ...side.goalies[0]!, start: 1 }];
  }
  const draws = 3000;
  const sim = simulateGame(plan.home, plan.away, false, draws, 5, IDENTITY_CALIBRATION);
  let emptyNet = 0;
  let oneGoal = 0;
  for (let draw = 0; draw < draws; draw += 1) {
    if (Math.abs(sim.raw.margins[draw]!) === 1) oneGoal += 1;
    for (const [mine, theirs, shots] of [[plan.home, plan.away, sim.raw.homeShots], [plan.away, plan.home, sim.raw.awayShots]] as const) {
      let skaterShots = 0;
      let skaterGoals = 0;
      for (const skater of mine.skaters) {
        skaterShots += sim.raw.tally.get(skater.id)!.shots[draw]!;
        skaterGoals += sim.raw.tally.get(skater.id)!.goals[draw]!;
      }
      assert.equal(skaterShots, shots[draw], `draw ${draw}: skater shots add up to the team's`);
      const keeper = sim.raw.tally.get(theirs.goalies[0]!.id)!;
      const into = skaterGoals - keeper.goals_against[draw]!;
      assert.ok(into >= 0, `draw ${draw}: goals against never exceed goals scored`);
      emptyNet += into;
      assert.equal(keeper.saves[draw]! + keeper.goals_against[draw]! + into, shots[draw], `draw ${draw}: the goalie faced every shot but the empty-netters`);
    }
  }
  const perGame = emptyNet / draws;
  assert.ok(perGame > 0.2 && perGame < 0.55, `empty-net goals per game ${perGame}`);
  assert.ok(oneGoal / draws > 0.3, `one-goal games ${oneGoal / draws}`);
});

test('with two goalies, the starter is the first one the play-by-play puts in net, not the one with more minutes', () => {
  const { games } = nhlSeason(2, 9, 4);
  const game = games[0]!;
  const keeper = game.home.players.find((line) => line.position === 'G')!;
  // A pulled starter: twenty minutes in net, then a reliever plays forty.
  const relief = { ...keeper, id: 'relief', name: 'Relief Goalie', toi: 40 };
  keeper.toi = 20;
  game.home.players.push(relief);
  const summary = summaryOf(game) as Record<string, unknown>;
  const shooter = game.away.players.find((line) => line.position !== 'G')!;
  const parsed = parseNhlSummary({ ...summary, plays: [
    { sequenceNumber: '12', period: { number: 2 }, participants: [{ athlete: { id: shooter.id } }, { athlete: { id: 'relief' } }] },
    { sequenceNumber: '3', period: { number: 1 }, participants: [{ athlete: { id: shooter.id } }, { athlete: { id: keeper.id } }] },
  ] });
  assert.ok(parsed);
  assert.equal(parsed.home.starter, keeper.id);
  assert.equal(starterOf(parsed.home)!.id, keeper.id);
  assert.equal(parsed.away.starter, undefined, 'a side with one goalie records nothing extra');
  // The start survives the cache, and a box with no play naming either goalie leaves it unknown.
  const names: Record<string, string> = {};
  const cache = { schema_version: 1 as const, season: 2027, through: null, names, games: [packGame(parsed, names)] };
  const back = unpackGame(parseNhlCache(serializeNhlCache(cache))!.games[0]!, cache);
  assert.equal(starterOf(back.home)!.id, keeper.id);
  const unknown = parseNhlSummary(summary)!;
  assert.equal(unknown.home.starter, null);
  assert.equal(starterOf(unknown.home), null);
});

test('a lineup from a roster dresses twelve forwards and six defensemen and sits injured players', () => {
  const { games } = nhlSeason(20, 8, 4);
  const last = games.at(-1)!;
  const side = last.home;
  const roster = [...playedRoster(side), { id: 'extra-f', name: 'Depth Forward', position: 'C', status: null }, { id: 'extra-d', name: 'Depth Defender', position: 'D', status: null }];
  roster[0] = { ...roster[0]!, status: 'Out' };
  const plan = planGame(games, side.abbr, last.away.abbr, false, Date.parse(last.start_time) + 86_400_000, { home: roster, away: null });
  assert.equal(plan.home.skaters.filter((skater) => skater.position !== 'D').length, 12);
  assert.equal(plan.home.skaters.filter((skater) => skater.position === 'D').length, 6);
  assert.equal(plan.home.skaters.some((skater) => skater.id === roster[0]!.id), false);
  assert.ok(plan.home.skaters.some((skater) => skater.id === 'extra-f'));
  assert.equal(playedDayBefore(games, side.abbr, Date.parse(last.start_time) + 20 * 3_600_000), true);
  assert.equal(playedDayBefore(games, side.abbr, Date.parse(last.start_time) + 3 * 86_400_000), false);
});

test('the NHL pregame plan cannot read the target box to select goalies or skaters', () => {
  const { games } = nhlSeason(24, 13, 8);
  const target = games.at(-1)!;
  const plan = pregamePlan(games, target, DEFAULT_SETTINGS);
  assert.ok(plan.home.goalies.length > 1 && plan.home.goalies.every((goalie) => goalie.start < 1));
  const swapped = structuredClone(target);
  swapped.home.players = [];
  swapped.away.players = [];
  swapped.home.starter = 'introduced-after-puck-drop';
  assert.deepEqual(pregamePlan([...games.slice(0, -1), swapped], swapped, DEFAULT_SETTINGS), plan);
  assert.equal(playedDayBefore(games, target.home.abbr, Date.parse(target.start_time) + 48 * 3_600_000), false);
});

test('held-out game scores and ranges are invariant to changed inputs from the final evaluation date', () => {
  const { games } = nhlSeason(18, 6, 6);
  const original = walkForward(games, 60, [0.1, 0.25]);
  const changed = structuredClone(games);
  for (const game of changed.filter((game) => game.start_time === changed.at(-1)!.start_time)) {
    for (const side of [game.home, game.away]) {
      side.shots += 150;
      side.goals += 20;
      side.players = [];
    }
  }
  const rescored = walkForward(changed, 60, [0.1, 0.25]);
  assert.ok(original.games > 0 && Number.isFinite(original.baselineCombinedMae));
  for (const field of ['games', 'from', 'through', 'winBrier', 'winLogLoss', 'marginMae', 'combinedMae', 'baselineCombinedMae'] as const) {
    assert.equal(rescored[field], original[field], field);
  }
  assert.deepEqual(rescored.meanGoals, original.meanGoals);
  assert.deepEqual(rescored.overtime, original.overtime);
  assert.equal(rescored.coverage.margin, original.coverage.margin);
  assert.equal(rescored.coverage.combined, original.coverage.combined);
});

test('overtime compares regulation ties to OT and shootout finishes in the same held-out games', () => {
  const { games } = nhlSeason(2, 8, 8);
  const history = games.slice(0, 4);
  const heldOut = games.slice(4);
  heldOut[0]!.home.abbr = 'NEW'; // No previous lineup, so this game cannot be replayed.
  heldOut[3]!.periods = 4;
  const played = heldOut.slice(1);
  assert.deepEqual(played.map((game) => game.periods), [5, 3, 4]);
  const draws = 200;
  const walk = walkForward(games, draws, [0.1], 0.5);
  assert.equal(walk.games, played.length);
  assert.equal(walk.oneGoal.observed, 1, 'all three games finished one goal apart');
  assert.equal(walk.fourPlus.observed, 0);
  assert.equal(walk.winningMargin.observed, 1);

  // With one day of history there are no earlier games to fit a calibration on.
  const { settings } = chooseSettings(history, 2);
  let tiedAtSixty = 0;
  for (const game of played) {
    const plan = pregamePlan(history, game, settings);
    const sim = simulateGame(plan.home, plan.away, game.neutral, draws, nhlSeed(game.id));
    tiedAtSixty += sim.projection.regulation.tie;
    assert.ok(sim.raw.margins.every((margin) => margin !== 0));
    assert.equal(sim.raw.margins.filter((margin) => margin > 0).length / draws, sim.raw.homeWin);
  }
  assert.deepEqual(walk.overtime, { projected: Number((tiedAtSixty / played.length).toFixed(3)), observed: 0.667 });
});

test('the NHL historical check rejects tied finals before scoring a winner', () => {
  const { games } = nhlSeason(4, 3, 6);
  const game = games.at(-1)!;
  game.home.score = game.away.score;
  assert.equal(parseNhlSummary(summaryOf(game)), null);
  assert.throws(() => walkForward(games, 60, [0.1]), /Tied NHL final/);
  assert.throws(() => finalMarginShares(Float64Array.of(2, 0, -1)), /Invalid simulated NHL final margin/);
});

test('CRPS rewards a sample centered on what happened', () => {
  assert.ok(crps([2, 3, 3, 4], 3) < crps([5, 6, 6, 7], 3));
  assert.equal(crps([3, 3, 3], 3), 0);
});

test('the walk-forward check scores earlier games only and publishes a valid slate', () => {
  const { games } = nhlSeason(36, 12, 10);
  const walk = walkForward(games, 200, [0.1, 0.2]);
  assert.ok(walk.games > 100);
  assert.ok(Number.isFinite(walk.winBrier) && walk.winBrier < 0.27);
  assert.ok(Number.isFinite(walk.baselineBrier));
  assert.ok(walk.coverage.combined! > 0.6);
  assert.ok(walk.mae.shots! > 0 && walk.mae.shots! < 2);
  assert.ok([0.1, 0.2].includes(walk.calibration.sigma));
  assert.equal(simulationEarned(null), false);
  assert.equal(simulationEarned({ ...walk, games: 10 }), false);
  assert.equal(simulationEarned({ ...walk, winBrier: 0.24, baselineBrier: 0.249 }), true);
  assert.equal(simulationEarned({ ...walk, winBrier: 0.249, baselineBrier: 0.24 }), false);

  const last = games.at(-1)!;
  const plan = planGame(games, last.home.abbr, last.away.abbr, false, Date.parse(last.start_time), { home: playedRoster(last.home), away: playedRoster(last.away) }, walk.settings);
  const sim = simulateGame(plan.home, plan.away, false, 1000, 3, walk.calibration);
  const side = { logo_url: null, color: null, alternate_color: null };
  const now = new Date(last.start_time);
  const slate = {
    sport: 'nhl',
    source: 'ESPN NHL scoreboard and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: ['2026-11-12', '2026-11-13'],
    games: [{
      id: last.id,
      start_time: last.start_time,
      status: 'final',
      away: { ...side, name: 'Away Team', abbreviation: last.away.abbr, score: last.away.score },
      home: { ...side, name: 'Home Team', abbreviation: last.home.abbr, score: last.home.score },
      venue: null,
      neutral_site: false,
      ended: null,
      projection: { kind: 'game', away_win: 0.5, home_win: 0.5, summary: 'even' },
      projection_note: 'Simulated.',
      sim: publishedSim(sim.projection, last),
    }],
    later: [],
    model: { fitted: true, name: 'nhl-sim-v1', note: 'Played 10,000 times.', validation: null },
  };
  const parsed = parseNhlSlate(JSON.stringify(slate));
  assert.ok(parsed);
  const first = parsed.games[0]!.sim!.players[0]!;
  assert.ok(first.actual && typeof first.actual.shots === 'number');
  const html = renderNhlSlate(parsed, now);
  assert.match(html, /Player projections/);
  assert.match(html, /After 60 minutes/);
  assert.match(html, new RegExp(first.name));
  assert.equal(parseNhlSlate(JSON.stringify({ ...slate, odds: 1 })), null);
  assert.equal(parseNhlSlate(JSON.stringify({ ...slate, sport: 'nfl' })), null);
  assert.doesNotMatch(html, /not checked against results/);
  const baseline = parseNhlSlate(JSON.stringify({ ...slate, model: { ...slate.model, fitted: false } }));
  assert.ok(baseline);
  assert.match(renderNhlSlate(baseline, now), /Early model, not checked against results yet/, 'a forecast from an unchecked model is labelled');
  assert.match(renderNhlSlate(baseline, now), /After 60 minutes/, 'and still shown');
});

test('an NHL check that misses home ice by a hair, or has too few games, still leaves every game a forecast', () => {
  const { games } = nhlSeason(36, 12, 10);
  const walk = walkForward(games, 200, [0.1, 0.2]);
  const passing = simBasis({ ...walk, winBrier: 0.2499, baselineBrier: 0.25 });
  assert.equal(passing.verified, true);
  assert.equal(passing.calibration, walk.calibration);
  const last = games.at(-1)!;
  const asOf = Date.parse(last.start_time);
  for (const missed of [{ ...walk, winBrier: 0.2501, baselineBrier: 0.26 }, { ...walk, winBrier: 0.24, baselineBrier: 0.2399 }, { ...walk, games: 99 }, null]) {
    const basis = simBasis(missed);
    assert.equal(basis.verified, false);
    assert.equal(basis.calibration.temperature, 1, 'no win calibration on top');
    assert.deepEqual(basis.calibration.bias, {});
    assert.ok(hasHistory(games, last.home.abbr, asOf) && hasHistory(games, last.away.abbr, asOf));
    const plan = planGame(games, last.home.abbr, last.away.abbr, false, asOf, { home: playedRoster(last.home), away: playedRoster(last.away) }, basis.settings);
    const sim = simulateGame(plan.home, plan.away, false, 500, 3, basis.calibration);
    assert.ok(sim.projection.home_win > 0 && sim.projection.home_win < 1);
  }
  assert.equal(simBasis(null).calibration.sigma, IDENTITY_CALIBRATION.sigma);
  assert.equal(simBasis({ ...walk, games: 99 }).calibration.sigma, walk.calibration.sigma);
  assert.equal(hasHistory(games, last.home.abbr, Date.parse(games[0]!.start_time)), false, 'a team with no box score yet is not simulated');
});
