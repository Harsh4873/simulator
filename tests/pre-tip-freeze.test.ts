import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freezeTippedGames } from '../scripts/build-rate-card.ts';
import { gameSeed } from '../src/rng.ts';
import type { ForecastArchive } from '../src/forecast-archive.ts';
import type { RateCard, SlateGame } from '../src/types.ts';

const DAY = 'data/forecast-archive/2026-12-04';
const PHI_ATL = '401909450';
const last = JSON.parse(readFileSync(join(DAY, '2026-12-04T23-10-44Z.json'), 'utf8')) as ForecastArchive;
const shown = last.card.games.find((g) => g.event_id === PHI_ATL)!;
const slateGame = last.slate.games.find((g) => g.event_id === PHI_ATL)!;

function setup(): string {
  const root = mkdtempSync(join(tmpdir(), 'freeze-'));
  cpSync(DAY, join(root, '2026-12-04'), { recursive: true });
  return root;
}

/** The next morning's refit: it has seen the final box, a later injury report and a newer model. */
function refitCard(): RateCard {
  const refit = structuredClone(shown);
  refit.context!.home_log_advantage += 0.05;
  refit.players[0]!.minutes_mean += 4;
  return { ...last.card, generated_at: '2026-12-05T15:00:00Z', model_version: 'possessions-v10', games: [refit] };
}

test('a finished game serves the last pre-tip card and its seed, whatever the refit learned', () => {
  const card = refitCard();
  const final: SlateGame = { ...slateGame, status_state: 'post', completed: true };
  freezeTippedGames(card, [final], setup(), new Date('2026-12-05T15:00:00Z'));
  const frozen = card.games[0]!;
  assert.equal(frozen.frozen_at, '2026-12-04T23:10:44Z');
  assert.equal(frozen.rebuilt, undefined);
  const { frozen_at: _f, ...rest } = frozen;
  assert.deepEqual(rest, shown);
  assert.equal(gameSeed(frozen, card.generated_at), gameSeed(shown, last.card.generated_at));
});

test('a tipped game with no saved pre-tip card is marked rebuilt', () => {
  const card = refitCard();
  const live: SlateGame = { ...slateGame, status_state: 'in' };
  freezeTippedGames(card, [live], mkdtempSync(join(tmpdir(), 'empty-')), new Date('2026-12-05T00:30:00Z'));
  assert.equal(card.games[0]!.rebuilt, true);
  assert.equal(card.games[0]!.frozen_at, undefined);
});

test('an upcoming game keeps the fresh card', () => {
  const card = refitCard();
  const before = structuredClone(card.games[0]);
  freezeTippedGames(card, [slateGame], setup(), new Date('2026-12-04T23:30:00Z'));
  assert.deepEqual(card.games[0], before);
});
