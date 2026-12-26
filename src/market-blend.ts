import { americanBreakEven } from './props.ts';

/**
 * A daily pick's chance is the simulation's pulled toward the market's no-vig price, in log-odds, by how much the
 * simulation has added over that price on settled games. A raw simulation chance read straight against the break-even
 * claimed returns of 12% to 49% on NHL puck lines and NHL props and 70% to 76% covers on college basketball spreads of
 * 19.5 to 39.5 points; every one of those markets settled closer to the price than to the simulation.
 *
 * Model weights. Fitted ones minimize log loss of the blend over settled two-sided prices through 2026-12-08:
 * - NBA player props are not in this table: each prop map already blends its mapped chance with the market by its own
 *   fitted weight. For scale, the raw simulation fits 0.2 over 4,423 settled possessions-v10 rows (log loss 0.6860
 *   blended, 0.6868 market, 0.6969 model) and 0 over the 598 possessions-v11 rows so far.
 * - NHL points 0.2 (400 rows) and assists 0.3 (401 rows); NHL shots on goal and saves 0 (355 and 39 rows: the market
 *   alone scored best).
 * - NHL puck line: 22 graded games fit 0. Too few to set it to nothing, so it takes the floor used for unproven team
 *   markets, 0.15.
 * NBA spreads 0.35: over the 382 games from 2026-10-30 to 2026-12-25 the side of the forecast published before the tip
 * went 203-179, ahead of a -110 price but not by enough to raise the weight. spread-test.ts keeps the count.
 * Not fitted, for want of an archive of two-sided prices beside the simulation: NFL spreads 0.25, college basketball
 * spreads 0.2.
 */
export const MODEL_WEIGHT = {
  nba_spread: 0.35,
  nfl_spread: 0.25,
  nhl_spread: 0.15,
  cbb_spread: 0.2,
  nhl_shots: 0,
  nhl_points: 0.2,
  nhl_assists: 0.3,
  nhl_saves: 0,
} as const;

export type BlendMarket = keyof typeof MODEL_WEIGHT;

const EPSILON = 1e-6;
const logit = (p: number) => Math.log(p / (1 - p));
const clampChance = (p: number) => Math.min(1 - EPSILON, Math.max(EPSILON, p));

/** The first side's chance with the book's margin taken out of two prices, or null when either price is not one. */
export function noVigChance(firstOdds: number, secondOdds: number): number | null {
  const first = americanBreakEven(firstOdds);
  const second = americanBreakEven(secondOdds);
  return first === null || second === null || !(first + second > 0) ? null : first / (first + second);
}

/** The simulation's chance pulled toward the market's in log-odds: `weight` 1 is the simulation, 0 the market. */
export function blendChance(model: number, market: number, weight: number): number {
  if (!Number.isFinite(model) || !Number.isFinite(market)) return Number.NaN;
  const w = Math.min(1, Math.max(0, weight));
  const z = w * logit(clampChance(model)) + (1 - w) * logit(clampChance(market));
  return 1 / (1 + Math.exp(-z));
}

/**
 * Return per unit staked at American `odds` for a side that wins `chance` of the decided outcomes, when `decidedShare`
 * of all outcomes are decided and the rest (pushes, a player who sits) return the stake.
 */
export function expectedReturnAt(chance: number, odds: number, decidedShare = 1): number {
  const profit = odds > 0 ? odds / 100 : 100 / -odds;
  return decidedShare * (chance * profit - (1 - chance));
}
