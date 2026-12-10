import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freezeStarted } from '../src/feed-freeze.ts';
import { parseNhlSlate } from '../src/nhl/feed.ts';
import { parseCbbSlate } from '../src/cbb/slate.ts';

const nhl = parseNhlSlate(readFileSync('public/data/nhl.json', 'utf8'))!;
const cbb = parseCbbSlate(readFileSync('public/data/cbb.json', 'utf8'))!;

test('a started NHL game keeps its pre-start forecast and takes only the new results', () => {
  const next = nhl.games.find((g) => g.status === 'final' && g.sim)!;
  const before = new Date(Date.parse(next.start_time) - 3600_000).toISOString();
  const shown = structuredClone(next);
  shown.status = 'scheduled';
  delete shown.frozen_at;
  delete shown.rebuilt;
  shown.away.score = null;
  shown.home.score = null;
  shown.sim!.home_win = 0.42;
  const previous = { ...nhl, generated_at: before, games: [shown] };
  const [frozen] = freezeStarted([next], previous, ['projection', 'projection_note', 'sim']);
  assert.equal(frozen!.frozen_at, before);
  assert.equal(frozen!.sim!.home_win, 0.42);
  assert.equal(frozen!.home.score, next.home.score);
  assert.deepEqual(frozen!.sim!.players.map((p) => p.actual), next.sim!.players.map((p) => p.actual));
  const file = JSON.stringify({ ...nhl, games: [frozen] });
  assert.equal(parseNhlSlate(file)?.games[0]?.frozen_at, before);

  // The next refresh, made after the start, keeps the same frozen forecast.
  const again = freezeStarted([next], { ...nhl, generated_at: new Date().toISOString(), games: [frozen!] }, ['projection', 'projection_note', 'sim']);
  assert.equal(again[0]!.frozen_at, before);
  assert.equal(again[0]!.sim!.home_win, 0.42);
});

test('a started game first seen after its start is marked rebuilt, and upcoming games are untouched', () => {
  // The published slate late at night has no game still to start, and early in the day none started: fill the
  // missing one from the other so the check does not depend on the hour the refresh runs.
  const anyGame = cbb.games[0]!;
  const started = cbb.games.find((g) => g.status !== 'scheduled') ?? { ...anyGame, status: 'final' as const };
  const { frozen_at: _frozen, rebuilt: _rebuilt, ...unfrozen } = anyGame;
  const upcoming = cbb.games.find((g) => g.status === 'scheduled') ??
    { ...unfrozen, id: `${anyGame.id}9`, status: 'scheduled' as const, start_time: new Date(Date.now() + 86_400_000).toISOString() };
  const late = { ...cbb, generated_at: new Date(Date.parse(started.start_time) + 60_000).toISOString(), games: [{ ...started, status: 'scheduled' as const, frozen_at: undefined, rebuilt: undefined }] };
  const [rebuilt, same] = freezeStarted([started, upcoming], late, ['sim', 'note']);
  assert.equal(rebuilt!.rebuilt, true);
  assert.equal(rebuilt!.frozen_at, undefined);
  assert.deepEqual(same, upcoming);
  assert.equal(parseCbbSlate(JSON.stringify({ ...cbb, games: [rebuilt] }))?.games[0]?.rebuilt, true);
});
