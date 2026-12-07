import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { CompletedEvent } from '../src/parse-summary.ts';
import { allocateGap, fitMinutesAllocation, MIN_ALLOCATION_TEAM_GAMES, selectRolePrior, type MinutesAllocation } from '../src/role-model.ts';
import { iterationSeed, mulberry32 } from '../src/rng.ts';
import { ALLOCATION_FLOOR, drawGame, expectedMinutes, roleStretch, shiftMinutes, simulate } from '../src/simulate.ts';
import { MODEL_VERSION } from '../src/team-model.ts';
import { validateGame } from '../src/validate-card.ts';
import type { RateCard, RateGame } from '../src/types.ts';

const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
const fitted = (add: number, cut: number): MinutesAllocation => ({ status: 'fitted', add, cut, team_games: 1000, heldout_team_games: 300, mse: 30, baseline_mse: 33, reason: null });
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

test('minutes teammates leave go mostly to the smaller roles, and a crowded rotation is cut mostly from the larger ones', () => {
  // Two starters out: the eight who play hold 196 role minutes, so 44 are missing.
  const short = [34, 33, 30, 28, 26, 20, 15, 10];
  const limits = short.map(() => 48);
  const proportional = expectedMinutes(short, limits, 240);
  const allocated = expectedMinutes(short, limits, 240, fitted(-0.5, 0.5));
  assert.ok(Math.abs(sum(allocated) - 240) < 1e-9);
  // Rescaling every role by one factor gave the 34-minute starter about 41.6; the fitted rule gives him far less,
  // and the 10-minute reserve far more.
  assert.ok(proportional[0] > 41);
  assert.ok(allocated[0] - short[0] < 0.6 * (proportional[0] - short[0]), `starter ${allocated[0]}`);
  assert.ok(allocated[7] - short[7] > 2 * (proportional[7] - short[7]), `reserve ${allocated[7]}`);
  for (let i = 1; i < short.length; i += 1) assert.ok(allocated[i] - short[i] > allocated[i - 1] - short[i - 1]);

  // Eleven healthy players with 262 role minutes: 22 too many. The cut takes more from a starter than a reserve, but
  // less of his role than a common factor would.
  const crowded = [35, 34, 32, 30, 28, 26, 22, 18, 15, 12, 10];
  const cut = expectedMinutes(crowded, crowded.map(() => 48), 240, fitted(-0.5, 0.5));
  const scaled = expectedMinutes(crowded, crowded.map(() => 48), 240);
  assert.ok(Math.abs(sum(cut) - 240) < 1e-9);
  assert.ok(crowded[0] - cut[0] > crowded[10] - cut[10]);
  assert.ok(cut[0] > scaled[0] && cut[10] < scaled[10]);
  assert.ok(cut.every((value, i) => value >= crowded[i] * ALLOCATION_FLOOR - 1e-9));

  // Powers of one are the proportional rescale, and a player held at his limit leaves the rest to the others.
  const same = shiftMinutes(short, short, short.map(() => 0), limits, 240, { add: 1, cut: 1 });
  same.forEach((value, i) => assert.ok(Math.abs(value - proportional[i]) < 1e-9));
  const stretch = short.map((role) => roleStretch({ minutes_weight: 1, games_2026: 60, games_2027: 10, current_team_games: 10, minutes_mean: role, questionable_widen: false }));
  const held = expectedMinutes(short, stretch.map((limit, i) => (i === 7 ? 12 : limit)), 240, fitted(-1, 0.5));
  assert.equal(held[7], 12);
  assert.ok(Math.abs(sum(held) - 240) < 1e-9);
  // With every player at his limit and minutes still missing, the limits relax in proportion.
  const tight = expectedMinutes([20, 20, 20, 20, 20], [30, 30, 30, 30, 30], 240, fitted(-0.5, 0.5));
  tight.forEach((value) => assert.ok(Math.abs(value - 48) < 1e-9));
  assert.deepEqual(allocateGap([30, 10], 60, 1, 1), [45, 15]);
});

test('the allocation powers are fitted on earlier team games and kept only when later ones agree', () => {
  const cache = JSON.parse(readFileSync('data/shooting-cache.json', 'utf8')) as { events: CompletedEvent[] };
  const events = cache.events.filter((event) => event.season_type === 2 && Date.parse(event.start_time) < Date.parse('2026-11-01T00:00:00Z'));
  const selection = selectRolePrior(events, 2027);
  const allocation = fitMinutesAllocation(events, 2027, selection);
  assert.equal(allocation.status, 'fitted');
  assert.ok(allocation.team_games >= MIN_ALLOCATION_TEAM_GAMES);
  // Missing minutes go to the smaller roles; the proportional rescale is the baseline the later games must beat.
  assert.ok(allocation.add < 0, `add ${allocation.add}`);
  assert.ok(allocation.cut < 1, `cut ${allocation.cut}`);
  assert.ok(allocation.mse! < allocation.baseline_mse!);
  assert.equal(fitMinutesAllocation(events.slice(0, 20), 2027, selection).status, 'unknown');
  assert.equal(fitMinutesAllocation(events, 2027, { ...selection, source: 'labelled-prior' }).status, 'unknown');
});

function quietGame(): RateGame {
  const game = structuredClone(card.games.find((item) => item.context && !item.simulation_error)!);
  // Hold the cast fixed so a change in minutes comes from the allocation alone.
  game.players = game.players.map((player) => (player.minutes_weight === 0 ? player : { ...player, play_probability: player.minutes_mean >= 14 ? 1 : 0, questionable_widen: false, injury_status: 'healthy' }));
  game.context!.rotation_state = { ...game.context!.rotation_state!, status: 'unknown' };
  game.context!.fouls = { ...game.context!.fouls!, status: 'unknown' };
  return game;
}

test('the sampler moves expected minutes by a fitted allocation, and a card without one draws as before', () => {
  const game = quietGame();
  const none = simulate(game, 21, 300);
  const unknown = structuredClone(game);
  unknown.context!.minutes_allocation = { ...fitted(-0.5, 0.5), status: 'unknown' };
  assert.deepEqual(simulate(unknown, 21, 300).awayTotals, none.awayTotals);

  // Rule out the away team's two biggest roles: the minutes they leave go mostly to the reserves.
  const away = game.players.filter((player) => player.team_id === game.away_team_id && player.minutes_weight !== 0 && player.minutes_mean >= 14).sort((a, b) => b.minutes_mean - a.minutes_mean);
  const out = new Set(away.slice(0, 2).map((player) => player.athlete_id));
  const short = structuredClone(game);
  short.players = short.players.map((player) => (out.has(player.athlete_id) ? { ...player, minutes_weight: 0, injury_status: 'out', play_probability: 0 } : player));
  const shifted = structuredClone(short);
  shifted.context!.minutes_allocation = fitted(-0.5, 0.5);
  assert.doesNotThrow(() => validateGame(shifted));
  const before = simulate(short, 21, 300);
  const after = simulate(shifted, 21, 300);
  const mean = (sim: ReturnType<typeof simulate>, id: string) => sum(Array.from(sim.playerDraws.get(id)!.min)) / 300;
  const star = away[2];
  const reserve = away.at(-1)!;
  assert.ok(mean(after, star.athlete_id) < mean(before, star.athlete_id), `${star.name} ${mean(after, star.athlete_id)} vs ${mean(before, star.athlete_id)}`);
  assert.ok(mean(after, reserve.athlete_id) > mean(before, reserve.athlete_id), `${reserve.name} ${mean(after, reserve.athlete_id)} vs ${mean(before, reserve.athlete_id)}`);
  // Every draw still plays exactly 240 regulation minutes a side.
  for (let i = 0; i < 20; i += 1) {
    const draw = drawGame(shifted, mulberry32(iterationSeed(21, i)));
    assert.equal(sum(draw.away.map((player) => player.min)), draw.budget);
  }

  const broken = structuredClone(shifted);
  broken.context!.minutes_allocation = fitted(Number.NaN, 0.5);
  assert.throws(() => validateGame(broken), /Invalid minutes allocation/);
  const wild = structuredClone(shifted);
  wild.context!.minutes_allocation = fitted(-0.5, 9);
  assert.throws(() => validateGame(wild), /Invalid minutes allocation/);
  assert.equal(MODEL_VERSION, 'possessions-v11');
});

test('turnovers and steals follow the team rate per possession when offensive rebounds extend possessions', () => {
  const game = quietGame();
  const context = game.context!;
  const draws = 400;
  let possessions = 0;
  const turnovers = { away: 0, home: 0 };
  const boxPossessions = { away: 0, home: 0 };
  let steals = 0;
  let expectedSteals = 0;
  const rates = new Map(game.players.map((player) => [player.athlete_id, player]));
  for (let i = 0; i < draws; i += 1) {
    const draw = drawGame(game, mulberry32(iterationSeed(5, i)));
    possessions += (draw.possessions ?? []).reduce((a, b) => a + b, 0);
    for (const side of ['away', 'home'] as const) {
      for (const line of draw[side]) {
        turnovers[side] += line.tov ?? 0;
        boxPossessions[side] += line.fga + 0.44 * line.fta - (line.orb ?? 0) + (line.tov ?? 0);
        steals += line.stl ?? 0;
        expectedSteals += line.min * (rates.get(line.athlete_id)?.stl_per_min ?? 0);
      }
    }
  }
  for (const side of ['away', 'home'] as const) {
    const rate = context[side].turnover_rate;
    // A chance after an offensive rebound used to turn over at the possession rate again: about 13% too many.
    const perPossession = turnovers[side] / possessions;
    assert.ok(Math.abs(perPossession / rate - 1) < 0.04, `${side} ${perPossession} vs ${rate}`);
    // The draws' own box-score possessions agree with the possessions they were given.
    assert.ok(Math.abs(boxPossessions[side] / possessions - 1) < 0.06, `${side} box possessions ${boxPossessions[side] / possessions}`);
  }
  // Steals are a share of turnovers sized to the defenders' steal rates, so they follow those rates.
  assert.ok(Math.abs(steals / expectedSteals - 1) < 0.06, `steals ${steals} vs ${expectedSteals}`);
});
