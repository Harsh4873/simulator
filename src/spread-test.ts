import { chicagoDate } from './date.ts';
import { americanBreakEven, profitPerStake } from './props.ts';

/**
 * The NBA spread test. Posted picks alone are too few to tell a good model from a lucky one, so the simulation's side of
 * every NBA game is kept here too: its cover chance at the book's spread, read in the same run, up to the last run before
 * the tip. Each game counts one unit on the likelier side at the book's price.
 */
export interface SpreadTestRow {
  event_id: string;
  date: string;
  tip: string;
  /** When the forecast and the spread were read. */
  at: string;
  model: string;
  /** The home team's spread. */
  line: number;
  /** The simulation's chance that the home team covers, pushes left out. */
  home: number;
  /** The book's odds for home and away; -110 both ways when the archive kept only the spread. */
  odds?: [number, number];
  /** Added later, by drawing the forecast that was on the site before the tip again. */
  replay?: true;
  /** The home team's final margin. */
  margin?: number;
}

export interface SpreadTestLine {
  games: number;
  wins: number;
  losses: number;
  pushes: number;
  units: number;
  from: string;
}

/** The record over every game, and over the games whose likelier side the simulation is surest of. */
export interface SpreadTestSummary {
  all: SpreadTestLine;
  sure: SpreadTestLine | null;
}

/** The likelier side's chance from which a game counts as one the simulation is sure of. */
export const SURE_CHANCE = 0.56;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function isSpreadTestRow(value: unknown): value is SpreadTestRow {
  const row = value as Partial<SpreadTestRow> | null;
  return !!row && typeof row.event_id === 'string' && /^\d+$/.test(row.event_id) && typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
    [row.tip, row.at].every((at) => typeof at === 'string' && Number.isFinite(Date.parse(at))) && typeof row.model === 'string' &&
    finite(row.line) && Number.isInteger(row.line * 2) && finite(row.home) && row.home > 0 && row.home < 1 &&
    (row.odds === undefined || (Array.isArray(row.odds) && row.odds.length === 2 && row.odds.every((odds) => finite(odds) && Math.abs(odds) >= 100))) &&
    (row.margin === undefined || Number.isInteger(row.margin));
}

/** The home side's cover chance from its simulated margins, pushes left out. Null when every draw pushes. */
export function coverChance(margins: readonly number[], homeSpread: number): number | null {
  let home = 0;
  let away = 0;
  for (const margin of margins) {
    if (margin + homeSpread > 0) home += 1;
    else if (margin + homeSpread < 0) away += 1;
  }
  return home + away ? home / (home + away) : null;
}

/** Adds the run's reads and any finals. A game's row is replaced until its tip, then only its margin is filled in. */
export function updateSpreadTest(
  rows: readonly SpreadTestRow[], fresh: readonly SpreadTestRow[], margins: ReadonlyMap<string, number>, now: Date,
): SpreadTestRow[] {
  const byEvent = new Map(rows.map((row) => [row.event_id, row]));
  for (const row of fresh) if (Date.parse(row.tip) > now.getTime() && isSpreadTestRow(row)) byEvent.set(row.event_id, row);
  for (const [eventId, row] of byEvent) {
    const margin = margins.get(eventId);
    if (row.margin === undefined && margin !== undefined && Date.parse(row.tip) < now.getTime()) byEvent.set(eventId, { ...row, margin });
  }
  return [...byEvent.values()].sort((a, b) => a.tip.localeCompare(b.tip) || a.event_id.localeCompare(b.event_id));
}

/** One unit on the likelier side of each finished game. An even 50% has no side and is left out. */
export function spreadTestLine(rows: readonly SpreadTestRow[]): SpreadTestLine | null {
  const line: SpreadTestLine = { games: 0, wins: 0, losses: 0, pushes: 0, units: 0, from: '' };
  for (const row of rows) {
    if (row.margin === undefined || row.home === 0.5) continue;
    const home = row.home > 0.5;
    const cover = (row.margin + row.line) * (home ? 1 : -1);
    line.games += 1;
    if (!line.from || row.date < line.from) line.from = row.date;
    if (cover === 0) line.pushes += 1;
    else if (cover > 0) {
      line.wins += 1;
      line.units += profitPerStake(row.odds?.[home ? 0 : 1] ?? -110) ?? 0;
    } else {
      line.losses += 1;
      line.units -= 1;
    }
  }
  return line.games ? { ...line, units: Math.round(line.units * 100) / 100 } : null;
}

export function spreadTestSummary(rows: readonly SpreadTestRow[]): SpreadTestSummary | undefined {
  const all = spreadTestLine(rows);
  return all ? { all, sure: spreadTestLine(rows.filter((row) => Math.max(row.home, 1 - row.home) >= SURE_CHANCE)) } : undefined;
}

function isLine(value: unknown): value is SpreadTestLine {
  const line = value as Partial<SpreadTestLine> | null;
  return !!line && [line.games, line.wins, line.losses, line.pushes, line.units].every(finite) && typeof line.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(line.from);
}

export function isSpreadTestSummary(value: unknown): value is SpreadTestSummary {
  const summary = value as Partial<SpreadTestSummary> | null;
  return !!summary && isLine(summary.all) && (summary.sure === null || isLine(summary.sure));
}

/** What a side has to win to break even at the usual -110. */
export const SPREAD_BREAK_EVEN = americanBreakEven(-110)!;

export function spreadTestRow(
  game: { event_id: string; start_time: string }, margins: readonly number[], quote: { home_spread: number; home_odds: number; away_odds: number }, model: string, now: Date,
): SpreadTestRow | null {
  const home = coverChance(margins, quote.home_spread);
  if (home === null) return null;
  const row: SpreadTestRow = {
    event_id: game.event_id, date: chicagoDate(new Date(game.start_time)), tip: new Date(game.start_time).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    at: now.toISOString().replace(/\.\d{3}Z$/, 'Z'), model, line: quote.home_spread, home: Math.min(0.9999, Math.max(0.0001, Math.round(home * 10000) / 10000)),
    odds: [quote.home_odds, quote.away_odds],
  };
  return isSpreadTestRow(row) ? row : null;
}
