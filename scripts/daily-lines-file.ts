import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { dailyLinesPath, type DailyLineGame, type LineLeague } from '../src/daily-lines.ts';

/** Replaces the league's line file, empty when no game is priced, so the bets step never reads an older run's prices. */
export function writeDailyLines(league: LineLeague, games: readonly (DailyLineGame | null)[], now: Date): void {
  const path = dailyLinesPath(league);
  mkdirSync(dirname(path), { recursive: true });
  const kept = games.filter((game): game is DailyLineGame => game !== null);
  writeFileSync(`${path}.tmp`, `${JSON.stringify({ schema_version: 1, league, built_at: now.toISOString(), games: kept })}\n`);
  renameSync(`${path}.tmp`, path);
}
