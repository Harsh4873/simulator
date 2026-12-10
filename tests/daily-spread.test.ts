import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dailySpreadForGame } from '../src/daily-spread.ts';
import { currentDailyPrice } from '../src/daily-price.ts';
import { blendChance, expectedReturnAt, MODEL_WEIGHT, noVigChance } from '../src/market-blend.ts';
import type { RateCard, Slate, SpreadQuote } from '../src/types.ts';

const fixture = 'tests/fixtures/generation-2026-11-02';
const card: RateCard = JSON.parse(readFileSync(join(fixture, 'rate-card.json'), 'utf8'));
const slate: Slate = JSON.parse(readFileSync(join(fixture, 'slate.json'), 'utf8'));
const now = new Date('2026-11-02T22:30:00Z');
const quote: SpreadQuote = { source: 'ESPN scoreboard', book: 'Book A', captured_at: '2026-11-02T22:15:00Z', home_spread: -3, home_odds: -110, away_odds: -110 };
const game = { ...slate.games[0], status_state: 'pre', completed: false, date: '2026-11-02', start_time: '2026-11-03T00:00:00Z', spread_quotes: [quote] };
const pregameCard = { ...card, generated_at: '2026-11-02T22:00:00Z' };
const sim = { margins: [...Array(550).fill(5), ...Array(400).fill(2), ...Array(50).fill(3)], awayTotals: [], homeTotals: [] };

test('spread ranking compares the actual price, counts pushes as refunds, and uses the correct handicap for either team', () => {
  const better = { ...quote, book: 'Book B', home_odds: 110 };
  const winner = dailySpreadForGame({ ...game, spread_quotes: [better, quote] }, pregameCard, sim, now);
  assert.ok(winner);
  assert.equal(winner.book, 'Book B');
  assert.equal(winner.title, game.home.name + ' -3');
  // No graded record and no released margins: the best spread is an unproven edge, never a lean.
  assert.equal(winner.grade, 'EDGE');
  assert.match(winner.evidence ?? '', /^Not a qualified pick: spread leans are not graded against results yet/);
  // The simulation's 57.9% is pulled toward Book B's no-vig 47.6% by the NBA spread weight, then priced at +110 with
  // the 5% of pushes returned.
  const blended = blendChance(550 / 950, noVigChance(110, -110)!, MODEL_WEIGHT.nba_spread);
  assert.equal(winner.modelProbability, blended);
  assert.ok(Math.abs(winner.modelProbability - 0.5124) < 1e-4);
  assert.ok(Math.abs(winner.expectedReturn - expectedReturnAt(blended, 110, 0.95)) < 1e-12);
  assert.ok(Math.abs(winner.expectedReturn - 0.0722) < 1e-4);
  assert.equal(winner.breakEven, 100 / 210);
  assert.deepEqual(winner.settle, { kind: 'spread', side: 'home', home_spread: -3, home: game.home.abbreviation, away: game.away.abbreviation });
  const away = dailySpreadForGame(game, pregameCard, { ...sim, margins: [...Array(620).fill(-1), ...Array(380).fill(8)] }, now);
  assert.equal(away?.title, game.away.name + ' +3');
  assert.equal(away?.modelProbability, blendChance(0.62, 0.5, MODEL_WEIGHT.nba_spread));
  assert.equal(away?.grade, 'THIN');
  assert.deepEqual(away?.settle, { kind: 'spread', side: 'away', home_spread: -3, home: game.home.abbreviation, away: game.away.abbreviation });
  assert.equal(dailySpreadForGame(game, pregameCard, { ...sim, margins: Array(1000).fill(3) }, now), null);
});

test('a daily spread requires a pregame card and a current offer, posts only a side that returns money at its price, and below the edge bar it is a thin edge', () => {
  assert.equal(dailySpreadForGame({ ...game, status_state: 'in' }, pregameCard, sim, now), null);
  assert.equal(dailySpreadForGame(game, { ...pregameCard, generated_at: game.start_time }, sim, now), null);
  assert.equal(dailySpreadForGame({ ...game, date: '2026-11-01' }, pregameCard, sim, now), null);
  assert.equal(dailySpreadForGame({ ...game, spread_quotes: [] }, pregameCard, sim, now), null);
  assert.equal(dailySpreadForGame({ ...game, spread_quotes: [{ ...quote, captured_at: '2026-11-02T16:00:00Z' }] }, pregameCard, sim, now), null, 'a stale price posts nothing');
  // A coin flip at -110 on both sides loses money on either side, so no spread is posted.
  assert.equal(dailySpreadForGame(game, pregameCard, { ...sim, margins: [...Array(500).fill(1), ...Array(500).fill(7)] }, now), null);
  // A raw 54% blends to 51.4%, under the 52.4% break-even: nothing is posted either.
  assert.equal(dailySpreadForGame(game, pregameCard, { ...sim, margins: [...Array(540).fill(5), ...Array(460).fill(1)] }, now), null);
  // A raw 60% blends to 53.5%, 1.2 points over the break-even and short of the 3-point lean bar.
  const thin = dailySpreadForGame(game, pregameCard, { ...sim, margins: [...Array(600).fill(5), ...Array(400).fill(1)] }, now)!;
  assert.equal(thin.grade, 'THIN');
  assert.equal(thin.title, game.home.name + ' -3');
  assert.ok(thin.expectedReturn > 0);
  assert.equal(thin.evidence, 'Below the edge bar: the simulation’s cover chance of 60.0% and the market’s 50.0% blend to 53.5%, 1.2 points over the 52.4% break-even, short of the 3.0 a lean needs.');
  // A model 25 points or more off the market is more likely wrong than right, so neither side is posted.
  assert.equal(dailySpreadForGame(game, pregameCard, { ...sim, margins: [...Array(800).fill(5), ...Array(200).fill(1)] }, now), null);
  // The prop feed is checked a few times a day, so a price stays current as long as a card does: six hours.
  assert.equal(currentDailyPrice('2026-11-02T16:30:00Z', game.start_time, now), true);
  assert.equal(currentDailyPrice('2026-11-02T16:29:59Z', game.start_time, now), false);
  assert.equal(currentDailyPrice('2026-11-02T22:30:01Z', game.start_time, now), false);
  assert.equal(currentDailyPrice('not a time', game.start_time, now), false);
  assert.equal(currentDailyPrice(quote.captured_at, game.start_time, new Date(game.start_time)), false);
});

test('released margin calibration lets a spread be a lean or a bet instead of an unproven edge', () => {
  const released = { model_version: card.model_version ?? '', input_hash: 'a'.repeat(64), training_cutoff: '2026-10-01', evaluated_through: '2026-10-30',
    games: 600, settled_markets: 2200, margin_bias: 0, total_bias: 0, coverage80: 0.8, coverage90: 0.9, ece: 0.01,
    baseline_improvement: true, market_noninferiority: true, markets: ['spread'], status: 'passed' as const };
  const releasedCard = { ...pregameCard, calibration: released, source_cutoff: pregameCard.generated_at };
  // A raw 66% at -110 blends to 55.8%: it clears the lean bar of 3 points but not the bet bar of 8.
  const leanSim = { ...sim, margins: [...Array(660).fill(5), ...Array(340).fill(1)] };
  const lean = dailySpreadForGame(game, releasedCard, leanSim, now)!;
  assert.equal(lean.grade, 'LEAN');
  assert.equal(lean.evidence, 'The simulated margins have passed their release checks against settled games. The simulation’s cover chance of 66.0% and the market’s 50.0% blend to 55.8%, 3.4 points over the 52.4% break-even.');
  // A raw 77% blends to 60.4%, over the bet bar.
  const bet = dailySpreadForGame(game, releasedCard, { ...sim, margins: [...Array(770).fill(5), ...Array(230).fill(1)] }, now)!;
  assert.equal(bet.grade, 'BET');
  assert.equal(dailySpreadForGame(game, { ...releasedCard, calibration: { ...released, markets: ['total'] } }, leanSim, now)?.grade, 'EDGE');
});
