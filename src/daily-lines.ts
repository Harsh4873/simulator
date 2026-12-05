import { bestSpreadOffer } from './daily-spread.ts';
import { nflUpcomingToday, type DailyOffer } from './daily-price.ts';
import { pregameSpreadQuotes } from './spread-quotes.ts';
import type { SpreadQuote } from './types.ts';

/**
 * The NHL and college basketball team bets read the simulated margins of today's games still to start, at the
 * scoreboard's current spreads (the puck line in the NHL). The slate builders write both to data/daily-lines/<league>.json
 * in the refresh job, right before the bets step reads them. The file stays off the site and is never committed.
 */

export type LineLeague = 'nhl' | 'cbb';

export interface DailyLineGame {
  eventId: string;
  start: string;
  home: { name: string; abbreviation: string };
  away: { name: string; abbreviation: string };
  /** Home final margin and how many draws ended with it. */
  margins: [number, number][];
  quotes: SpreadQuote[];
}

export interface DailyLinesFile {
  schema_version: 1;
  league: LineLeague;
  built_at: string;
  games: DailyLineGame[];
}

export const dailyLinesPath = (league: LineLeague) => `data/daily-lines/${league}.json`;

/** Draws counted by integer margin, in margin order. */
export function marginCounts(values: ArrayLike<number>): [number, number][] {
  const counts = new Map<number, number>();
  for (let index = 0; index < values.length; index += 1) {
    const margin = Math.round(values[index]!);
    if (Number.isFinite(margin)) counts.set(margin, (counts.get(margin) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]);
}

export function expandMargins(counts: readonly (readonly [number, number])[]): number[] {
  return counts.flatMap(([margin, count]) => Array<number>(count).fill(margin));
}

interface LineSource {
  id: string;
  start_time: string;
  home: { name: string; abbreviation: string };
  away: { name: string; abbreviation: string };
}

/**
 * One game's line entry, or null when the scoreboard prices none of its spreads now or moved its start. The prices are
 * stamped with the build's clock, to the second.
 */
export function lineGame(game: LineSource, margins: ArrayLike<number>, scoreboard: unknown, now: Date): DailyLineGame | null {
  const priced = pregameSpreadQuotes(scoreboard, now.toISOString().replace(/\.\d{3}Z$/, 'Z')).get(game.id);
  if (!priced || Date.parse(priced.start) !== Date.parse(game.start_time) || !margins.length) return null;
  const side = ({ name, abbreviation }: { name: string; abbreviation: string }) => ({ name, abbreviation });
  return {
    eventId: game.id, start: new Date(Date.parse(game.start_time)).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    home: side(game.home), away: side(game.away), margins: marginCounts(margins), quotes: priced.quotes,
  };
}

function isQuote(value: unknown): value is SpreadQuote {
  const quote = value as Partial<SpreadQuote> | null;
  return !!quote && typeof quote.book === 'string' && typeof quote.captured_at === 'string' && Number.isFinite(Date.parse(quote.captured_at)) &&
    [quote.home_spread, quote.home_odds, quote.away_odds].every((number) => typeof number === 'number' && Number.isFinite(number));
}

function isLineGame(value: unknown): value is DailyLineGame {
  const game = value as Partial<DailyLineGame> | null;
  const side = (team: unknown) => !!team && typeof (team as { name?: unknown }).name === 'string' && typeof (team as { abbreviation?: unknown }).abbreviation === 'string';
  return !!game && typeof game.eventId === 'string' && typeof game.start === 'string' && Number.isFinite(Date.parse(game.start)) &&
    side(game.home) && side(game.away) && Array.isArray(game.quotes) && game.quotes.every(isQuote) && Array.isArray(game.margins) &&
    game.margins.every((row) => Array.isArray(row) && row.length === 2 && Number.isInteger(row[0]) && Number.isInteger(row[1]) && row[1] > 0);
}

export function parseDailyLines(text: string, league: LineLeague): DailyLinesFile | null {
  try {
    const file = JSON.parse(text) as Partial<DailyLinesFile> | null;
    if (!file || file.schema_version !== 1 || file.league !== league || typeof file.built_at !== 'string' || !Array.isArray(file.games)) return null;
    return { schema_version: 1, league, built_at: file.built_at, games: file.games.filter(isLineGame) };
  } catch {
    return null;
  }
}

const UNRELEASED: Readonly<Record<LineLeague, string>> = {
  nhl: 'Not a qualified pick: NHL puck line leans are not graded against results yet. The simulation is checked on earlier games’ winners and score ranges, not on spreads.',
  cbb: 'Not a qualified pick: college basketball spread leans are not graded against results yet. The simulation is checked on earlier games’ winners and score ranges, not on spreads.',
};

/** The game's best spread, while it is today's and still to start. */
export function dailyLineSpread(game: DailyLineGame, league: LineLeague, now: Date): DailyOffer | null {
  if (!nflUpcomingToday({ status: 'scheduled', start_time: game.start }, now) || !game.quotes.length) return null;
  return bestSpreadOffer(
    { eventId: game.eventId, start: game.start, home: game.home, away: game.away },
    expandMargins(game.margins), game.quotes, now, { released: false, evidence: UNRELEASED[league] },
  );
}
