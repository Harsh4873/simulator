import test from 'node:test';
import assert from 'node:assert/strict';
import { blendChance, expectedReturnAt, MODEL_WEIGHT, noVigChance } from '../src/market-blend.ts';
import { fitMarginScale, MARGIN_SCALE_LIMITS, stretchPoints } from '../src/cbb/model.ts';

test('the market’s no-vig chance takes the book’s margin out of two prices', () => {
  assert.equal(noVigChance(-110, -110), 0.5);
  assert.ok(Math.abs(noVigChance(170, -205)! - 0.3553) < 1e-4);
  assert.equal(noVigChance(50, -110), null);
});

test('a blend runs from the market at weight 0 to the simulation at weight 1, in log-odds', () => {
  assert.ok(Math.abs(blendChance(0.8, 0.5, 0) - 0.5) < 1e-12);
  assert.ok(Math.abs(blendChance(0.8, 0.5, 1) - 0.8) < 1e-9);
  // Half the log-odds of 80% (4 to 1) is 2 to 1.
  assert.ok(Math.abs(blendChance(0.8, 0.5, 0.5) - 2 / 3) < 1e-9);
  assert.ok(Number.isNaN(blendChance(Number.NaN, 0.5, 0.5)));
  // The Dec 8 Wagner +39.5 read: 76.3% simulated against a -106/-114 price blends to a chance near the price.
  const wagner = blendChance(0.763, noVigChance(-106, -114)!, MODEL_WEIGHT.cbb_spread);
  assert.ok(wagner > 0.5 && wagner < 0.6);
});

test('a return is read at the price from the chance, with pushes and sit-outs returning the stake', () => {
  assert.ok(Math.abs(expectedReturnAt(0.5, 100) - 0) < 1e-12);
  assert.ok(Math.abs(expectedReturnAt(0.6, -150) - (0.6 / 1.5 - 0.4)) < 1e-12);
  assert.ok(Math.abs(expectedReturnAt(0.6, 120, 0.9) - 0.9 * (0.6 * 1.2 - 0.4)) < 1e-12);
});

test('every model weight is between the market and the simulation, and markets that never beat the price take none', () => {
  for (const weight of Object.values(MODEL_WEIGHT)) assert.ok(weight >= 0 && weight <= 1);
  assert.equal(MODEL_WEIGHT.nhl_shots, 0);
  assert.equal(MODEL_WEIGHT.nhl_saves, 0);
});

test('college basketball margins are stretched by a slope fitted on out-of-sample predictions, within limits', () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ predicted: (i % 40) - 20, actual: 1.12 * ((i % 40) - 20) }));
  assert.equal(fitMarginScale(rows), 1.12);
  assert.equal(fitMarginScale(rows.slice(0, MARGIN_SCALE_LIMITS.rows - 1)), 1, 'too few rows leave the margin alone');
  assert.equal(fitMarginScale(rows.map((row) => ({ ...row, actual: row.predicted * 3 }))), MARGIN_SCALE_LIMITS.max);
  assert.equal(fitMarginScale(rows.map((row) => ({ ...row, actual: 0 }))), MARGIN_SCALE_LIMITS.min);
  // A 20-point mismatch becomes 24 at 1.2, around the same 150-point total.
  assert.deepEqual(stretchPoints(85, 65, 1.2), [87, 63]);
  assert.deepEqual(stretchPoints(85, 65, 1), [85, 65]);
});
