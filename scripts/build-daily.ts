// Posts and grades the bets of the day: NBA team bets and player props, and NFL, NHL and college basketball team bets. The
// refresh job runs this after the picks step and the slates, on the card, slates, prices and box scores that same run
// wrote. NFL spreads are read from the NFL scoreboard here, because the NFL slate carries no prices. The NHL and college
// basketball slate builders leave today's simulated margins and current spreads in data/daily-lines. Each day's posted picks are kept in
// data/daily-ledger/<date>.json, and public/data/daily.json carries the slate's two days of picks and the record over every day.
// data/daily-ledger/spread-test.json keeps the simulation's side of every NBA game beside them, posted or not.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import {
  DAILY_CATEGORIES, DAILY_SLOTS, dailyFile, emptyDay, openSlots, parseDailyDay, postDailyPicks, serializeDailyDay, settleDailyPicks, stamp,
  type DailyCategory, type DailyFile, type DailyFinal, type DailyLedgerDay, type DailySlots, type PostedDailyPick,
} from '../src/daily-ledger.ts';
import { dailyLineSpread, dailyLinesPath, dailyNhlProp, parseDailyLines, type DailyLinesFile, type LineLeague } from '../src/daily-lines.ts';
import { dailyNflSpreadForGame } from '../src/daily-nfl.ts';
import { currentDailyPrice, nflUpcomingToday, upcomingToday, type DailyOffer } from '../src/daily-price.ts';
import { dailyPropForGame, dailyPropOffer } from '../src/daily-prop.ts';
import { dailySpreadForGame } from '../src/daily-spread.ts';
import { parseFeedSlate, type FeedGame } from '../src/feed.ts';
import { parseNhlCache, unpackGame, type NhlBoxGame } from '../src/nhl/boxscore.ts';
import type { CompletedEvent } from '../src/parse-summary.ts';
import { parsePicksFile, type PicksFile } from '../src/picks.ts';
import { parsePublishedPropCalibration } from '../src/prop-calibration.ts';
import { gameSeed } from '../src/rng.ts';
import { ITERATIONS, simulate, type Simulation } from '../src/simulate.ts';
import { marginsOf } from '../src/boxscore.ts';
import { isSpreadTestRow, spreadTestRow, spreadTestSummary, updateSpreadTest, type SpreadTestRow } from '../src/spread-test.ts';
import { pregameSpreadQuotes, type PregameQuotes } from '../src/spread-quotes.ts';
import type { RateCard, RateGame, Slate } from '../src/types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard';
export const NFL_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
export const NHL_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard';
/** Every Division I game, not only the default featured ones. */
export const CBB_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?groups=50&limit=500';
/** Where each category's finals are read. */
export const FINALS_SCOREBOARD: Readonly<Record<DailyCategory, string>> = {
  prop: SCOREBOARD, spread: SCOREBOARD, nfl_spread: NFL_SCOREBOARD, nhl_spread: NHL_SCOREBOARD, cbb_spread: CBB_SCOREBOARD, nhl_prop: NHL_SCOREBOARD,
};
const LINE_CATEGORY: Readonly<Record<LineLeague, 'nhl_spread' | 'cbb_spread'>> = { nhl: 'nhl_spread', cbb: 'cbb_spread' };
const FETCH_TIMEOUT_MS = 20000;

export interface DailyInput {
  slate: Slate;
  card: RateCard;
  picks: PicksFile | null;
  calibration: ReturnType<typeof parsePublishedPropCalibration>;
  events: ReadonlyMap<string, CompletedEvent>;
  /** Final scores read from the scoreboard, by event. The event cache fills in the rest. */
  finals: ReadonlyMap<string, DailyFinal>;
  /** Every ledger day, by date. Updated in place. */
  days: Map<string, DailyLedgerDay>;
  /** The every-game NBA spread test so far. */
  spreadTest?: readonly SpreadTestRow[];
  /** How many picks each category may keep open; the published limits unless a test sets its own. */
  slots?: DailySlots;
  now: Date;
  /** Draws a game with the seed and draw count the page uses. */
  draw?: (rate: RateGame) => Simulation;
  /** The NFL slate's games, and the scoreboard's current spreads for those still to kick off, by event. */
  nfl?: { games: readonly FeedGame[]; quotes: ReadonlyMap<string, PregameQuotes> } | null;
  /** Replays an NFL game's published plan; by default the same draws as its box score. */
  nflDraw?: (game: FeedGame) => readonly number[] | null;
  /** Today's NHL and college basketball games with their simulated margins and current spreads, from the slate builders. */
  lines?: Partial<Record<LineLeague, DailyLinesFile | null>>;
  /** Finished NHL box scores by event, which grade the NHL player props. */
  nhlBoxes?: ReadonlyMap<string, NhlBoxGame>;
}

/** Pure step: posts what each category needs, grades what has finished, and builds the published file. */
export function buildDaily(input: DailyInput): { posted: PostedDailyPick[]; settled: number; changed: string[]; file: DailyFile; spreadTest: SpreadTestRow[] } {
  const { slate, card, picks, calibration, events, finals, days, now } = input;
  const slots = input.slots ?? DAILY_SLOTS;
  const draw = input.draw ?? ((rate: RateGame) => simulate(rate, gameSeed(rate, card.generated_at), ITERATIONS));
  const today = chicagoDate(now);
  const before = new Map([...days].map(([date, day]) => [date, serializeDailyDay(day)]));
  const day = days.get(today) ?? emptyDay(today);
  const needed = DAILY_CATEGORIES.filter((category) => openSlots(day, category, now, slots) > 0);
  const taken = (category: DailyCategory) => new Set(day.picks.filter((pick) => pick.category === category).map((pick) => pick.eventId));
  const candidates: Record<DailyCategory, DailyOffer[]> = { prop: [], spread: [], nfl_spread: [], nhl_spread: [], cbb_spread: [], nhl_prop: [] };
  const nbaNeeded = needed.filter((category) => category === 'spread' || category === 'prop');
  const reads: SpreadTestRow[] = [];
  if (slate.date === today) {
    const takenBy = new Map(nbaNeeded.map((category) => [category, taken(category)]));
    for (const game of slate.games) {
      if (!upcomingToday(game, now)) continue;
      const wanted = nbaNeeded.filter((category) => !takenBy.get(category)!.has(game.event_id));
      const rate = card.games.find((item) => item.event_id === game.event_id);
      const quote = game.spread_quotes?.find((item) => currentDailyPrice(item.captured_at, game.start_time, now));
      if ((!wanted.length && !quote) || !rate || rate.simulation_error) continue;
      const simulation = draw(rate);
      const read = quote ? spreadTestRow(game, marginsOf(simulation), quote, card.model_version ?? '', now) : null;
      if (read) reads.push(read);
      if (wanted.includes('spread')) {
        const spread = dailySpreadForGame(game, card, simulation, now);
        if (spread) candidates.spread.push(spread);
      }
      if (wanted.includes('prop')) {
        const prop = dailyPropForGame(game, rate, simulation, picks, card, calibration, now);
        if (prop) candidates.prop.push(dailyPropOffer(prop));
      }
    }
  }
  if (needed.includes('nfl_spread') && input.nfl) {
    const takenNfl = taken('nfl_spread');
    for (const game of input.nfl.games) {
      if (takenNfl.has(game.id) || !nflUpcomingToday(game, now)) continue;
      const priced = input.nfl.quotes.get(game.id);
      // The scoreboard and the slate must agree on the kickoff; a moved game waits for the next slate.
      if (!priced || Date.parse(priced.start) !== Date.parse(game.start_time)) continue;
      const offer = dailyNflSpreadForGame(game, priced.quotes, now, input.nflDraw);
      if (offer) candidates.nfl_spread.push(offer);
    }
  }
  for (const league of ['nhl', 'cbb'] as const) {
    const category = LINE_CATEGORY[league];
    const file = input.lines?.[league];
    if (!needed.includes(category) || !file) continue;
    const takenLeague = taken(category);
    for (const game of file.games) {
      if (takenLeague.has(game.eventId)) continue;
      const offer = dailyLineSpread(game, league, now);
      if (offer) candidates[category].push(offer);
    }
  }
  if (needed.includes('nhl_prop') && input.lines?.nhl) {
    const takenProps = taken('nhl_prop');
    for (const game of input.lines.nhl.games) {
      if (takenProps.has(game.eventId)) continue;
      const offer = dailyNhlProp(game, now);
      if (offer) candidates.nhl_prop.push(offer);
    }
  }
  const posted = postDailyPicks(day, candidates, now, slots);
  if (posted.length) days.set(today, day);
  const settled = settleDailyPicks(days.values(), finals, events, now, input.nhlBoxes);
  const changed = [...days.keys()].filter((date) => before.get(date) !== serializeDailyDay(days.get(date)!)).sort();
  const margins = new Map([...events.values()].map((event) => [event.event_id, event.home_pts - event.away_pts]));
  for (const [id, final] of finals) margins.set(id, final.home - final.away);
  const spreadTest = updateSpreadTest(input.spreadTest ?? [], reads, margins, now);
  return { posted, settled, changed, spreadTest, file: dailyFile(days, [shiftChicagoDate(today, -1), today], now, spreadTestSummary(spreadTest)) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Final scores of the scoreboard's completed games. A postponed or unfinished game has none. */
export function finalsFromScoreboard(payload: unknown): Map<string, DailyFinal> {
  const finals = new Map<string, DailyFinal>();
  const events = isRecord(payload) && Array.isArray(payload.events) ? payload.events : [];
  for (const event of events) {
    if (!isRecord(event) || event.id === undefined) continue;
    const competition = Array.isArray(event.competitions) && isRecord(event.competitions[0]) ? event.competitions[0] : null;
    const type = isRecord(competition?.status) && isRecord(competition.status.type) ? competition.status.type
      : isRecord(event.status) && isRecord(event.status.type) ? event.status.type : null;
    if (!type || type.completed !== true || type.state !== 'post') continue;
    const sides = Array.isArray(competition?.competitors) ? competition.competitors.filter(isRecord) : [];
    const score = (homeAway: string) => {
      const side = sides.find((item) => item.homeAway === homeAway);
      const raw = isRecord(side?.score) ? side.score.value : side?.score;
      const value = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
      return Number.isInteger(value) && value >= 0 ? value : null;
    };
    const home = score('home');
    const away = score('away');
    if (home !== null && away !== null) finals.set(String(event.id), { home, away });
  }
  return finals;
}

/** Dates whose posted spreads in the category have started and still wait on a final. */
export function pendingSpreadDates(days: Iterable<DailyLedgerDay>, now: Date, category: Exclude<DailyCategory, 'prop'> = 'spread'): string[] {
  const dates = new Set<string>();
  for (const day of days) {
    for (const pick of day.picks) if (pick.category === category && !pick.result && Date.parse(pick.tip) < now.getTime()) dates.add(pick.date);
  }
  return [...dates].sort();
}

export async function fetchFinals(dates: readonly string[], scoreboard = SCOREBOARD): Promise<Map<string, DailyFinal>> {
  const finals = new Map<string, DailyFinal>();
  for (const date of dates) {
    try {
      const response = await fetch(`${scoreboard}${scoreboard.includes('?') ? '&' : '?'}dates=${date.replaceAll('-', '')}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      for (const [id, final] of finalsFromScoreboard(await response.json())) finals.set(id, final);
    } catch (error) {
      // A missed scoreboard leaves the pick pending; the next run or the box-score cache grades it.
      console.error(`scoreboard ${date} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return finals;
}

/** The NFL scoreboard's current spreads for the day's games still to kick off, stamped with the run's clock. */
async function fetchNflQuotes(date: string, now: Date): Promise<Map<string, PregameQuotes>> {
  try {
    const response = await fetch(`${NFL_SCOREBOARD}?dates=${date.replaceAll('-', '')}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return pregameSpreadQuotes(await response.json(), stamp(now));
  } catch (error) {
    // Without prices no NFL spread is posted this run; the next run reads them again.
    console.error(`NFL scoreboard ${date} failed: ${error instanceof Error ? error.message : String(error)}`);
    return new Map();
  }
}

/** The NFL slate's games, each once. A missing or invalid file posts no NFL spread. */
export function nflGamesOf(text: string): FeedGame[] {
  const slate = text ? parseFeedSlate(text, 'nfl') : null;
  // A baseline slate has not passed its check: it is shown, but it posts no bets.
  if (!slate || !slate.model.fitted) return [];
  const seen = new Set<string>();
  return [...slate.games, ...slate.later].filter((game) => {
    if (seen.has(game.id)) return false;
    seen.add(game.id);
    return true;
  });
}

/** The NHL cache's finished box scores by event. A missing or invalid cache leaves NHL props waiting. */
export function nhlBoxesOf(text: string): Map<string, NhlBoxGame> {
  const cache = text ? parseNhlCache(text) : null;
  return new Map(cache ? cache.games.map((game) => [game.id, unpackGame(game, cache)]) : []);
}

export function readDays(dir: string): Map<string, DailyLedgerDay> {
  const days = new Map<string, DailyLedgerDay>();
  if (!existsSync(dir)) return days;
  for (const name of readdirSync(dir).filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file)).sort()) {
    const day = parseDailyDay(readFileSync(join(dir, name), 'utf8'));
    // A malformed day stops the run: rewriting it from nothing would erase its posted picks.
    if (!day || `${day.date}.json` !== name) throw new Error(`Invalid daily ledger file ${name}`);
    days.set(day.date, day);
  }
  return days;
}

/** The published file only changes when its picks or record do, so an idle run does not rewrite it. */
export function publishedText(file: DailyFile, previous: string | null): string | null {
  const text = `${JSON.stringify(file)}\n`;
  if (previous !== null) {
    try {
      const old = JSON.parse(previous) as DailyFile;
      if (JSON.stringify({ ...old, built_at: '' }) === JSON.stringify({ ...file, built_at: '' })) return null;
    } catch {
      // An unreadable file is replaced.
    }
  }
  return text;
}

async function main(): Promise<void> {
  const root = process.env.DAILY_ROOT ?? ROOT;
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const optional = (path: string) => (existsSync(join(root, path)) ? read(path) : '');
  const now = new Date();
  const slate = JSON.parse(read('public/data/slate.json')) as Slate;
  const card = JSON.parse(read('public/data/rate-card.json')) as RateCard;
  const picks = parsePicksFile(optional('public/data/picks.json'));
  const calibration = parsePublishedPropCalibration(optional('public/data/prop-calibration.json'));
  const cache = JSON.parse(read('data/shooting-cache.json')) as { events?: CompletedEvent[] };
  const events = new Map((cache.events ?? []).map((event) => [event.event_id, event]));
  const ledgerDir = join(root, 'data/daily-ledger');
  const days = readDays(ledgerDir);
  const testPath = join(ledgerDir, 'spread-test.json');
  const testText = existsSync(testPath) ? readFileSync(testPath, 'utf8') : '';
  const spreadTest = testText ? (JSON.parse(testText) as { rows: unknown[] }).rows.filter(isSpreadTestRow) : [];
  const nbaDates = new Set(pendingSpreadDates(days.values(), now));
  for (const row of spreadTest) if (row.margin === undefined && Date.parse(row.tip) < now.getTime()) nbaDates.add(row.date);
  for (const day of days.values()) {
    if (day.picks.some(p => p.category === 'prop' && !p.result && Date.parse(p.tip) < now.getTime())) nbaDates.add(day.date);
  }
  const finals = await fetchFinals([...nbaDates]);
  // ESPN event ids are unique across sports, so the NFL finals share the map.
  for (const category of ['nfl_spread', 'nhl_spread', 'cbb_spread', 'nhl_prop'] as const) {
    for (const [id, final] of await fetchFinals(pendingSpreadDates(days.values(), now, category), FINALS_SCOREBOARD[category])) finals.set(id, final);
  }
  const today = chicagoDate(now);
  const nflGames = nflGamesOf(optional('public/data/nfl.json'));
  const nflWanted = openSlots(days.get(today) ?? emptyDay(today), 'nfl_spread', now) > 0 && nflGames.some((game) => nflUpcomingToday(game, now));
  const nfl = { games: nflGames, quotes: nflWanted ? await fetchNflQuotes(today, now) : new Map<string, PregameQuotes>() };
  const lines = { nhl: parseDailyLines(optional(dailyLinesPath('nhl')), 'nhl'), cbb: parseDailyLines(optional(dailyLinesPath('cbb')), 'cbb') };
  const nhlBoxes = nhlBoxesOf(optional('data/nhl-cache.json'));
  const result = buildDaily({ slate, card, picks, calibration, events, finals, days, now, nfl, lines, nhlBoxes, spreadTest });
  mkdirSync(ledgerDir, { recursive: true });
  for (const date of result.changed) writeFileSync(join(ledgerDir, `${date}.json`), serializeDailyDay(days.get(date)!));
  const nextTest = `${JSON.stringify({ rows: result.spreadTest })}\n`.replaceAll('},{"event_id"', '},\n{"event_id"');
  if (nextTest !== testText) writeFileSync(testPath, nextTest);
  const publishedPath = join(root, 'public/data/daily.json');
  const text = publishedText(result.file, existsSync(publishedPath) ? readFileSync(publishedPath, 'utf8') : null);
  if (text) writeFileSync(publishedPath, text);
  const { all } = result.file.record;
  console.log(JSON.stringify({
    posted: result.posted.map((pick) => `${pick.category}: ${pick.title} ${pick.odds > 0 ? '+' : ''}${pick.odds}`),
    settled: result.settled, record: `${all.wins}-${all.losses}-${all.pushes}`, units: all.units, pending: all.pending, files_written: result.changed.length,
  }));
}

function runningAsCli(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runningAsCli()) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
