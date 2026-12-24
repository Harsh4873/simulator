import assert from 'node:assert/strict';
import test from 'node:test';
import { captureNhlForecasts, nhlForwardScores } from '../src/nhl/forecast-record.ts';
import { plannedGame, slateWith } from './helpers/nhl-planned.ts';
import { nhlSeason, summaryOf } from './helpers/nhl-season.ts';
import { packGame, parseNhlSummary, unpackGame } from '../src/nhl/boxscore.ts';

test('started games cannot rewrite pregame history and successive model versions settle independently', () => {
  // Built here, not read from the published file: the NHL has days off, and an empty slate must not fail the refresh.
  const now = new Date('2026-12-06T15:00:00Z');
  const template = {...plannedGame(now), projection: {kind: 'game' as const, away_win: .4, home_win: .6, summary: 'Home by 0.6'}};
  const slate = slateWith(template, now);
  const fixture = nhlSeason(2, 9, 4).games[0]!;
  const tip = '2026-12-06T23:00:00Z';
  const scheduled = {...template, id: fixture.id, status: 'scheduled' as const, frozen_at: undefined, rebuilt: undefined,
    start_time: tip, home: {...template.home, abbreviation: fixture.home.abbr, score: null}, away: {...template.away, abbreviation: fixture.away.abbr, score: null}};
  const first = new Date('2026-12-06T15:00:00Z'), second = new Date('2026-12-06T20:00:00Z');
  const day = {...slate, generated_at: first.toISOString(), games: [scheduled], later: [], model: {...slate.model, name: 'first', fitted: true}};
  const r1 = captureNhlForecasts([], day, [], first);
  const updated = {...day, games: [{...scheduled, sim: {...scheduled.sim!, home_win: .75}}]};
  const r2 = captureNhlForecasts(r1, updated, [], second);
  assert.equal(r2[0]!.first.home_win, scheduled.sim!.home_win);
  assert.equal(r2[0]!.last.home_win, .75);
  const next = captureNhlForecasts(r2, {...updated, model: {...day.model, name: 'second'}}, [], second);
  assert.equal(next.length, 2);
  assert.deepEqual(captureNhlForecasts(next, updated, [], new Date(tip)), next);
  assert.deepEqual(captureNhlForecasts(next, {...day, games: [{...scheduled, status: 'final'}]}, [], first), next);
  const final = {...fixture, start_time: tip, home: {...fixture.home, score: 4}, away: {...fixture.away, score: 2}};
  const scored = nhlForwardScores(next, new Map([[fixture.id, final]]));
  assert.equal(scored.get('first')!.brier, .0625);
  const secondScore = scored.get('second')!;
  assert.equal(secondScore.settled, 1);
  assert.equal(secondScore.observedGoals, 6);
  assert.equal(secondScore.observedGoals + secondScore.bias, scheduled.sim!.combined.mean);
  assert.equal(nhlForwardScores(next, new Map([[fixture.id, {...final, start_time: second.toISOString()}]])).get('first')!.settled, 0);
});

test('a regulation goal missing from skater lines still counts in new summaries and historical cache reads', () => {
  const g = nhlSeason(2, 9, 4).games.find(game => game.periods === 3 && game.home.score > game.away.score)!;
  g.home.score = g.home.goals + 1;
  const parsed = parseNhlSummary(summaryOf(g))!;
  assert.equal(parsed.home.goals, g.home.score);
  const cache = {season: g.season, names: {}};
  const packed = packGame(parsed, cache.names);
  packed.home[3]--; // Old cache held the sum of skater goals.
  assert.equal(unpackGame(packed, cache).home.goals, g.home.score);
});
