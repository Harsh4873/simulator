import assert from 'node:assert/strict';
import test from 'node:test';
import { bootPage, fixtureGeneration, wait } from './helpers/page-harness.ts';

test('the projection board fills in on a browser without IndexedDB', async () => {
  const { card, slate } = fixtureGeneration();
  assert.equal((globalThis as Record<string, unknown>).indexedDB, undefined);
  const page = await bootPage(card, slate);
  try {
    await wait(80);
    page.navigate('#projections');
    assert.equal(page.document.querySelector('#desk')?.getAttribute('data-mode'), 'projections');
    // Waiting for a database it could not open used to leave every projection blank and the games "still loading".
    for (let i = 0; i < 60 && page.asked.length < card.games.length; i += 1) await wait(50);
    await wait(50);
    assert.ok(page.asked.length >= 2, `games drawn: ${page.asked.length}`);
    const projections = [...page.document.querySelectorAll('[data-projection-board] .pick-proj .pick-value')].map((cell) => cell.textContent ?? '');
    assert.ok(projections.some((text) => /^\d+\.\d$/.test(text)), `projections rendered: ${projections.slice(0, 4).join(', ')}`);
  } finally {
    page.cleanup();
  }
});
