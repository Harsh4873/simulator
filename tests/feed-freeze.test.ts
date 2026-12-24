import test from 'node:test';
import assert from 'node:assert/strict';
import { freezeStarted } from '../src/feed-freeze.ts';
import { parseNhlSlate } from '../src/nhl/feed.ts';
import { parseCbbSlate } from '../src/cbb/slate.ts';
import { slateFile } from './helpers/cbb-slate.ts';
import { plannedGame, slateWith } from './helpers/nhl-planned.ts';

test('a started NHL game keeps its pre-start forecast and takes only the new results', () => {
  // Built here, not read from the published file: the NHL has days off, and an empty slate must not fail the refresh.
  const now = new Date('2026-12-05T18:00:00Z');
  const next = plannedGame(now, 'final');
  const nhl = slateWith(next, now);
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
  const now = new Date('2026-12-05T18:00:00Z');
  const cbb = slateFile(now);
  const upcoming = cbb.games[0]!;
  const started = { ...upcoming, id: '9002', status: 'final' as const, start_time: new Date(now.getTime() - 7_200_000).toISOString() };
  const late = { ...cbb, generated_at: new Date(Date.parse(started.start_time) + 60_000).toISOString(), games: [{ ...started, status: 'scheduled' as const, frozen_at: undefined, rebuilt: undefined }] };
  const [rebuilt, same] = freezeStarted([started, upcoming], late, ['sim', 'note']);
  assert.equal(rebuilt!.rebuilt, true);
  assert.equal(rebuilt!.frozen_at, undefined);
  assert.deepEqual(same, upcoming);
  assert.equal(parseCbbSlate(JSON.stringify({ ...cbb, games: [rebuilt] }))?.games[0]?.rebuilt, true);
});
