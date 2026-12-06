import { marginCounts, nhlPropChance, type DailyLineGame, type NhlPropMarket } from '../daily-lines.ts';
import { marketObservations } from '../market-evaluation.ts';

/**
 * A record of what the NHL model said next to what the books offered, for each of today's games before it starts: the
 * first snapshot a refresh saw and the latest one before puck drop. It is only read later to grade the model against
 * the market. Nothing here feeds the simulation, the page, or the bets of the day.
 */

export interface ArchivedMarket {
  book: string;
  home_ml: number | null;
  away_ml: number | null;
  /** Puck line from the home side, with both prices. */
  home_spread: number | null;
  home_spread_odds: number | null;
  away_spread_odds: number | null;
  total: number | null;
}

/** [athlete id, market, line, over odds, under odds, model chance of the over, model mean]. */
export type ArchivedProp = [string, NhlPropMarket, number, number, number, number, number];

export interface ArchivedSnapshot {
  at: string;
  markets: ArchivedMarket[];
  model: {
    home_win: number;
    /** Home final margin and how many draws ended with it. */
    margins: [number, number][];
    /** Both teams' final goals and how many draws ended with it. */
    totals: [number, number][];
  };
  props: ArchivedProp[];
}

export interface ArchivedGame {
  event_id: string;
  start: string;
  home: string;
  away: string;
  open: ArchivedSnapshot;
  last: ArchivedSnapshot;
}

export interface NhlLineArchive {
  schema_version: 1;
  date: string;
  games: ArchivedGame[];
}

export const nhlLineArchivePath = (date: string) => `data/nhl-lines/${date}.json`;

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** One snapshot of a priced game: the scoreboard's markets for it, the simulated outcomes, and every two-sided prop. */
export function lineSnapshot(entry: DailyLineGame, scoreboard: unknown, homeWin: number, combined: ArrayLike<number>, at: string): ArchivedSnapshot {
  const markets: ArchivedMarket[] = marketObservations(scoreboard, at)
    .filter((row) => row.event_id === entry.eventId)
    .map((row) => {
      const spread = entry.quotes.find((quote) => quote.book === row.book);
      return {
        book: row.book,
        home_ml: row.home_moneyline,
        away_ml: row.away_moneyline,
        home_spread: spread?.home_spread ?? row.home_spread,
        home_spread_odds: spread?.home_odds ?? null,
        away_spread_odds: spread?.away_odds ?? null,
        total: row.total,
      };
    });
  const players = new Map((entry.props?.players ?? []).map((player) => [player.id, player]));
  const props: ArchivedProp[] = [];
  for (const quote of entry.props?.quotes ?? []) {
    const player = players.get(quote.athlete_id);
    const read = player ? nhlPropChance(player, quote) : null;
    if (!read) continue;
    props.push([quote.athlete_id, quote.market, quote.line, quote.over_odds, quote.under_odds, round4(read.over), round4(read.mean)]);
  }
  return { at, markets, model: { home_win: round4(homeWin), margins: entry.margins, totals: marginCounts(combined) }, props };
}

export function parseNhlLineArchive(text: string, date: string): NhlLineArchive {
  try {
    const file = JSON.parse(text) as Partial<NhlLineArchive> | null;
    if (file && file.schema_version === 1 && file.date === date && Array.isArray(file.games)) return { schema_version: 1, date, games: file.games };
  } catch {
    // A missing or unreadable file starts a new day.
  }
  return { schema_version: 1, date, games: [] };
}

/**
 * Adds a snapshot taken before the game starts: a game seen for the first time keeps it as both its open and its last,
 * a later one replaces only the last. A snapshot at or after the start, or older than the last kept, changes nothing.
 */
export function archiveSnapshot(archive: NhlLineArchive, game: { eventId: string; start: string; home: string; away: string }, snapshot: ArchivedSnapshot): NhlLineArchive {
  if (!(Date.parse(snapshot.at) < Date.parse(game.start))) return archive;
  const found = archive.games.find((row) => row.event_id === game.eventId);
  if (!found) {
    const added: ArchivedGame = { event_id: game.eventId, start: game.start, home: game.home, away: game.away, open: snapshot, last: snapshot };
    return { ...archive, games: [...archive.games, added].sort((a, b) => a.start.localeCompare(b.start) || a.event_id.localeCompare(b.event_id)) };
  }
  if (!(Date.parse(snapshot.at) > Date.parse(found.last.at))) return archive;
  return { ...archive, games: archive.games.map((row) => (row === found ? { ...row, start: game.start, last: snapshot } : row)) };
}

export function serializeNhlLineArchive(archive: NhlLineArchive): string {
  return `${JSON.stringify(archive)}\n`;
}
