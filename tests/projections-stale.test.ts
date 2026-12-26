import assert from 'node:assert/strict';
import test from 'node:test';
import { bootPage, fixtureGeneration, wait } from './helpers/page-harness.ts';

test('a stale card sends Projections to the notice on Games instead of a board that never loads', async () => {
  // Seven hours old: past the six-hour limit whatever the tip times.
  const { card, slate } = fixtureGeneration(7 * 3600000);
  const page = await bootPage(card, slate);
  try {
    await wait(80);
    page.navigate('#projections');
    await wait(20);
    const desk = page.document.querySelector('#desk');
    assert.notEqual(desk?.getAttribute('data-mode'), 'projections');
    assert.match(page.document.querySelector('#slate')?.textContent ?? '', /too old to simulate with/);
    assert.equal(page.document.querySelector('[data-projection-board]'), null);
    assert.equal(page.asked.length, 0, 'nothing is drawn from a stale card');
  } finally {
    page.cleanup();
  }
});
