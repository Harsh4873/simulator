import assert from 'node:assert/strict';
import test from 'node:test';
import { bookLine, pct, signedLine, signedPoints, signedWhole, units, whole } from '../src/format.ts';

test('counts read as whole numbers, lines as a book posts them, chances as whole percents', () => {
  assert.equal(whole(2.37), '2');
  assert.equal(whole(14.83), '15');
  assert.equal(whole(-0.2), '0');
  assert.equal(signedWhole(-2.6), '−3');
  assert.equal(signedWhole(0.4), '0');
  assert.equal(bookLine(24), '24');
  assert.equal(bookLine(24.5), '24.5');
  assert.equal(bookLine(148.6), '148.5');
  assert.equal(bookLine(148.8), '149');
  assert.equal(signedLine(-1.3, '-'), '-1.5');
  assert.equal(signedLine(5.3), '+5.5');
  assert.equal(pct(0.523), '52%');
  assert.equal(pct(0.002), '<1%');
  assert.equal(pct(0.996), '>99%');
  assert.equal(pct(0), '0%');
  assert.equal(signedPoints(0.031), '+3 pp');
  assert.equal(units(2.86), '+2.9u');
  assert.equal(units(-1), '−1u');
  assert.equal(units(0), '0u');
});
