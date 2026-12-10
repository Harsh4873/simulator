import { whole } from './format.ts';
import { bestSpreadOffer } from './daily-spread.ts';
import { compareOffers, currentDailyPrice, nflUpcomingToday, type DailyOffer } from './daily-price.ts';
import { withinDailyPropOdds } from './daily-prop.ts';
import { blendChance, expectedReturnAt, MODEL_WEIGHT } from './market-blend.ts';
import { americanBreakEven, PROP_POLICY } from './props.ts';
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
  /** NHL only: the players' simulated stats and DraftKings' current player totals. */
  props?: { players: NhlPropPlayer[]; quotes: NhlPropQuote[] };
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
 * One game's line entry, or null when the scoreboard moved its start or (unless kept for its player props) prices none
 * of its spreads now. The prices are
 * stamped with the build's clock, to the second.
 */
export function lineGame(game: LineSource, margins: ArrayLike<number>, scoreboard: unknown, now: Date, keepUnpriced = false): DailyLineGame | null {
  const priced = pregameSpreadQuotes(scoreboard, now.toISOString().replace(/\.\d{3}Z$/, 'Z')).get(game.id);
  if (priced && Date.parse(priced.start) !== Date.parse(game.start_time)) return null;
  if ((!priced && !keepUnpriced) || !margins.length) return null;
  const side = ({ name, abbreviation }: { name: string; abbreviation: string }) => ({ name, abbreviation });
  return {
    eventId: game.id, start: new Date(Date.parse(game.start_time)).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    home: side(game.home), away: side(game.away), margins: marginCounts(margins), quotes: priced?.quotes ?? [],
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
    expandMargins(game.margins), game.quotes, now, { released: false, evidence: UNRELEASED[league], weight: league === 'nhl' ? MODEL_WEIGHT.nhl_spread : MODEL_WEIGHT.cbb_spread },
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// NHL player props: DraftKings' two-sided player totals as ESPN carries them, priced from the same simulated draws.
// ---------------------------------------------------------------------------------------------------------------------

export const NHL_PROP_MARKETS = ['shots', 'points', 'assists', 'saves'] as const;
export type NhlPropMarket = (typeof NHL_PROP_MARKETS)[number];

const PROP_TYPE: Readonly<Record<string, NhlPropMarket>> = {
  'Total Shots on Goal': 'shots', 'Total Points': 'points', 'Total Assists': 'assists', 'Total Saves': 'saves',
};
const MARKET_WORD: Readonly<Record<NhlPropMarket, string>> = { shots: 'shots on goal', points: 'points', assists: 'assists', saves: 'saves' };

export interface NhlPropQuote {
  athlete_id: string;
  market: NhlPropMarket;
  line: number;
  over_odds: number;
  under_odds: number;
  book: string;
  captured_at: string;
}

export interface NhlPropPlayer {
  id: string;
  name: string;
  /** Share of draws he dressed, or for a goalie, started. */
  play: number;
  /** For each market, the stat and how many of his played draws ended with it. */
  counts: Partial<Record<NhlPropMarket, [number, number][]>>;
  /** Calibrated chances of a point and an assist when he plays, which a 0.5 line reads instead of the raw draws. */
  point?: number;
  assist?: number;
}

/** ESPN's odds feed for one NHL game's DraftKings player props. */
export function nhlPropBetsUrl(eventId: string): string {
  return `https://sports.core.api.espn.com/v2/sports/hockey/leagues/nhl/events/${eventId}/competitions/${eventId}/odds/100/propBets?limit=1000`;
}

function americanOf(value: unknown): number | null {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : typeof value === 'number' ? String(value) : '';
  if (text === 'EVEN' || text === 'EV') return 100;
  if (!/^[+-]?\d+$/.test(text)) return null;
  const odds = Number(text);
  return Number.isSafeInteger(odds) && Math.abs(odds) >= 100 ? odds : null;
}

/**
 * The two-sided player totals in one game's prop feed. The feed lists each player's line as two rows, the over first
 * and then the under: checked against the same player's one-sided milestone prices, the first row matched the over in
 * every pair whose prices differ. A line listed more or fewer than twice is skipped.
 */
export function parseNhlPropBets(payload: unknown, capturedAt: string): NhlPropQuote[] {
  const items = payload && typeof payload === 'object' && Array.isArray((payload as { items?: unknown }).items) ? (payload as { items: unknown[] }).items : [];
  const rows = new Map<string, number[]>();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { type?: { name?: unknown }; athlete?: { $ref?: unknown }; current?: { target?: { value?: unknown } }; odds?: { american?: { value?: unknown } } };
    const market = typeof item.type?.name === 'string' ? PROP_TYPE[item.type.name] : undefined;
    const athlete = typeof item.athlete?.$ref === 'string' ? /\/athletes\/(\d+)/.exec(item.athlete.$ref)?.[1] : undefined;
    const line = item.current?.target?.value;
    const odds = americanOf(item.odds?.american?.value);
    if (!market || !athlete || typeof line !== 'number' || !Number.isFinite(line) || line < 0 || !Number.isInteger(line * 2) || odds === null) continue;
    const key = `${athlete}|${market}|${line}`;
    rows.set(key, [...(rows.get(key) ?? []), odds]);
  }
  const quotes: NhlPropQuote[] = [];
  for (const [key, odds] of rows) {
    if (odds.length !== 2) continue;
    const [athlete_id, market, line] = key.split('|') as [string, NhlPropMarket, string];
    quotes.push({ athlete_id, market, line: Number(line), over_odds: odds[0]!, under_odds: odds[1]!, book: 'DraftKings', captured_at: capturedAt });
  }
  return quotes;
}

/**
 * The simulation's chance of the over on one player total, from his played draws: pushes are left out, and a half-point
 * line on points or assists reads the calibrated chance of one, checked on earlier games. Null without draws.
 */
export function nhlPropChance(player: NhlPropPlayer, quote: Pick<NhlPropQuote, 'market' | 'line'>): { over: number; decided: number; total: number; mean: number } | null {
  const counts = player.counts[quote.market];
  if (!counts?.length) return null;
  let over = 0;
  let under = 0;
  let total = 0;
  let sum = 0;
  for (const [value, count] of counts) {
    total += count;
    sum += value * count;
    if (value > quote.line) over += count;
    else if (value < quote.line) under += count;
  }
  const decided = over + under;
  if (!decided) return null;
  let chance = over / decided;
  const calibrated = quote.line === 0.5 ? (quote.market === 'points' ? player.point : quote.market === 'assists' ? player.assist : undefined) : undefined;
  if (calibrated !== undefined && calibrated > 0 && calibrated < 1) chance = calibrated;
  return { over: chance, decided, total, mean: sum / total };
}

/** Model weight per NHL prop market in the blend with the market's no-vig chance (see market-blend.ts). */
const NHL_PROP_WEIGHT: Readonly<Record<NhlPropMarket, number>> = {
  shots: MODEL_WEIGHT.nhl_shots, points: MODEL_WEIGHT.nhl_points, assists: MODEL_WEIGHT.nhl_assists, saves: MODEL_WEIGHT.nhl_saves,
};

/** Below this share of draws dressed (or started, for a goalie) a player's prop is not posted: he may not play. */
export const NHL_PROP_MIN_PLAY = 0.85;

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const points = (edge: number) => (Math.abs(edge) * 100).toFixed(1);

/**
 * The best NHL player prop on one game, by the same rules as a team bet: a current price inside the prop odds window,
 * enough decided draws, no extreme edge, and the edge, noise and return bars for an unproven edge, all read from the
 * simulation's chance blended with the market's by the market's model weight. Below the bar a prop is still offered as
 * THIN while that chance returns money at its price; a game with none posts no prop. Never a qualified pick: NHL prop
 * leans have no graded record.
 */
export function dailyNhlProp(game: DailyLineGame, now: Date): DailyOffer | null {
  if (!nflUpcomingToday({ status: 'scheduled', start_time: game.start }, now) || !game.props) return null;
  const players = new Map(game.props.players.map((player) => [player.id, player]));
  const offers: DailyOffer[] = [];
  for (const quote of game.props.quotes) {
    const player = players.get(quote.athlete_id);
    if (!player || player.play < NHL_PROP_MIN_PLAY || !currentDailyPrice(quote.captured_at, game.start, now)) continue;
    const read = nhlPropChance(player, quote);
    if (!read || read.decided < PROP_POLICY.minDecided) continue;
    const { over: overChance, decided, total, mean } = read;
    const overNeed = americanBreakEven(quote.over_odds);
    const underNeed = americanBreakEven(quote.under_odds);
    if (overNeed === null || underNeed === null) continue;
    const noVigOver = overNeed / (overNeed + underNeed);
    const weight = NHL_PROP_WEIGHT[quote.market];
    const sides = (['over', 'under'] as const).map((side) => {
      const odds = side === 'over' ? quote.over_odds : quote.under_odds;
      const simulated = side === 'over' ? overChance : 1 - overChance;
      const need = side === 'over' ? overNeed : underNeed;
      const market = side === 'over' ? noVigOver : 1 - noVigOver;
      const probability = blendChance(simulated, market, weight);
      return { side, odds, simulated, probability, need, edge: probability - need, rawEdge: simulated - need, ev: expectedReturnAt(probability, odds, decided / total), market };
    });
    if (sides.some((row) => row.rawEdge >= PROP_POLICY.extremeEdge)) continue;
    const word = MARKET_WORD[quote.market];
    for (const { side, odds, simulated, probability, need, edge, ev, market } of sides) {
      if (!withinDailyPropOdds(odds) || !(ev > 0 && edge > 0)) continue;
      const noise = Math.sqrt(simulated * (1 - simulated) / decided) * PROP_POLICY.noiseMultiple * weight;
      const said = `the simulation has it at ${percent(simulated)} against the market’s ${percent(market)}, which blend to ${percent(probability)}`;
      let grade: DailyOffer['grade'];
      let evidence: string;
      if (edge >= PROP_POLICY.leanEdge && edge > noise && ev >= PROP_POLICY.leanReturn) {
        grade = 'EDGE';
        evidence = `Not a qualified pick: ${said}, but NHL prop leans are not graded against results yet.`;
      } else {
        grade = 'THIN';
        evidence = `Below the edge bar: ${said}; that clears the ${percent(need)} break-even by ${points(edge)} points.`;
      }
      offers.push({
        eventId: game.eventId, title: `${player.name} ${side === 'over' ? 'Over' : 'Under'} ${quote.line} ${word}`,
        projectionLabel: `Model projection ${whole(mean)} ${word}`,
        matchup: `${game.away.abbreviation} at ${game.home.abbreviation}`, tip: game.start, pricedAt: quote.captured_at, book: quote.book,
        odds, modelProbability: probability, breakEven: need, expectedReturn: ev, grade, evidence, rank: probability - market,
        settle: { kind: 'nhl_prop', athlete_id: player.id, market: quote.market, side, line: quote.line },
      });
    }
  }
  return offers.sort(compareOffers)[0] ?? null;
}

/** How the page's ranges are calibrated on earlier games: a scale on the mean and a pull of each draw toward the median. */
export type NhlPropCalibration = (position: string, market: NhlPropMarket) => { scale: number; spread: number };

/** Counts of calibrated values, to a tenth: each draw scaled, then pulled toward the median like the page's ranges. */
export function calibratedCounts(values: readonly number[], scale: number, spread: number): [number, number][] {
  const scaled = values.map((value) => value * scale);
  const sorted = [...scaled].sort((a, b) => a - b);
  const median = sorted.length ? (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2 : 0;
  const counts = new Map<number, number>();
  for (const value of scaled) {
    const key = Math.round((median + (value - median) * spread) * 10) / 10;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]);
}

/**
 * The players' simulated prop stats from the draws each played, calibrated the way the page's ranges are, with the
 * calibrated point and assist chances.
 */
export function nhlPropPlayers(
  players: readonly { id: string; name: string; play: number; position: string; point: number; assist: number }[],
  tally: ReadonlyMap<string, { active: ArrayLike<number>; shots: ArrayLike<number>; goals: ArrayLike<number>; assists: ArrayLike<number>; saves: ArrayLike<number> }>,
  calibration: NhlPropCalibration,
): NhlPropPlayer[] {
  return players.flatMap((player): NhlPropPlayer[] => {
    const row = tally.get(player.id);
    if (!row) return [];
    const played = (value: (draw: number) => number) => {
      const out: number[] = [];
      for (let draw = 0; draw < row.active.length; draw += 1) if (row.active[draw]) out.push(value(draw));
      return out;
    };
    const counts = (market: NhlPropMarket, values: number[]) => {
      const { scale, spread } = calibration(player.position, market);
      return calibratedCounts(values, scale, spread);
    };
    if (player.position === 'G') return [{ id: player.id, name: player.name, play: player.play, counts: { saves: counts('saves', played((d) => row.saves[d]!)) } }];
    return [{
      id: player.id, name: player.name, play: player.play, point: player.point, assist: player.assist,
      counts: {
        shots: counts('shots', played((d) => row.shots[d]!)),
        points: counts('points', played((d) => row.goals[d]! + row.assists[d]!)),
        assists: counts('assists', played((d) => row.assists[d]!)),
      },
    }];
  });
}
