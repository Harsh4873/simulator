import { createHash } from 'node:crypto';
// Compares the published card with posted sportsbook lines, logs each comparison before its game tips, grades
// earlier ones from final box scores, and writes what the page shows. Prices are read after the draws exist and
// never enter fitting or sampling. A failure here leaves the rate card untouched.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { bookKey, parseBookLines, postedLines, type BookLine } from '../src/book-lines.ts';
import { emptyLedger, ledgerKey, mergeOpen, openRows, parseLedger, refreshLast, serializeLedger, settle, updateClose } from '../src/pick-ledger.ts';
import { buildRecord, gameLeans, LEAN_BUCKETS, MIN_PLAY_SHARE, type Lean, type LedgerFile, type LedgerRow, type PicksFile } from '../src/picks.ts';
import { chicagoDate } from '../src/date.ts';
import { groupOf, mapIsCurrent, MAP_MAX_AGE_DAYS, type PropCalibrationArtifact, type PropCalibrationGroup } from '../src/prop-calibration.ts';
import { gameSeed } from '../src/rng.ts';
import { ITERATIONS, simulate } from '../src/simulate.ts';
import type { CompletedEvent } from '../src/parse-summary.ts';
import type { PlayerSample, PropMarket } from '../src/props.ts';
import type { RateCard, RateGame, Slate, SlateGame } from '../src/types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PRICE_FEED = 'https://raw.githubusercontent.com/Harsh4873/pickledger/main/data/nba_prop_prices';
const FEED_TIMEOUT_MS = 30_000;

export type Draws = (game: SlateGame, rate: RateGame) => ReadonlyMap<string, PlayerSample>;

const round = (value: number, places: number) => Number(value.toFixed(places));

/** One day of posted prices. A day the feed has not written yet is an empty list, not an error. */
export async function fetchPriceDay(date: string, base = PRICE_FEED): Promise<BookLine[]> {
  const response = await fetch(`${base}/${date}.jsonl.gz`, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
  if (response.status === 404) {
    await response.body?.cancel();
    return [];
  }
  if (!response.ok) throw new Error(`Price feed returned ${response.status} for ${date}`);
  return parseBookLines(gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8'));
}

export function readLedgers(dir: string): Map<string, LedgerFile> {
  const files = new Map<string, LedgerFile>();
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir).sort()) {
    if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(name)) continue;
    const file = parseLedger(readFileSync(join(dir, name), 'utf8'));
    if (`${file.date}.json` !== name) throw new Error(`Pick ledger ${name} holds another date`);
    files.set(file.date, file);
  }
  return files;
}

function trimLean(lean: Lean): Lean {
  return {
    ...lean,
    model: round(lean.model, 4),
    need: round(lean.need, 4),
    claimed: round(lean.claimed, 4),
    projection: round(lean.projection, 2),
    minutes: round(lean.minutes, 1),
    play: round(lean.play, 3),
    ...(lean.modelRaw !== undefined ? { modelRaw: round(lean.modelRaw, 4) } : {}),
  };
}

function sameLines(a: PicksFile['lines'][string] | undefined, b: PicksFile['lines'][string]): boolean {
  // Index 5 is the capture stamp and index 6 is the opening number. Neither is the price being compared.
  const strip = (rows: PicksFile['lines'][string]) => JSON.stringify(rows.map((row) => row.slice(0, 5)));
  return a !== undefined && strip(a) === strip(b);
}

export interface PicksInput {
  slate: Slate;
  card: RateCard;
  /** One list per day file, so each day's last capture is judged on its own. */
  feed: readonly (readonly BookLine[])[];
  ledgers: Map<string, LedgerFile>;
  events: ReadonlyMap<string, CompletedEvent>;
  previous: PicksFile | null;
  now: Date;
  clock?: () => Date;
  draws: Draws;
  calibration?: ReadonlyMap<PropCalibrationGroup, PropCalibrationArtifact>;
}

function currentBookOffers({ feed, now, slate }: PicksInput): PicksFile['offers'] {
  const books = new Set(feed.flatMap(day => day.map(line => line.book)));
  if (books.size < 2) return undefined;
  const offers: NonNullable<PicksFile['offers']> = {};
  const tips = new Map(slate.games.map(game => [game.event_id, Date.parse(game.start_time)]));
  for (const book of [...books].sort()) {
    for (const day of feed) {
      const posted = postedLines(day.filter(line => line.book === book), now.toISOString());
      for (const line of posted.values()) {
        if (!(Date.parse(line.priced_at) < (tips.get(line.event_id) ?? NaN))) continue;
        (offers[line.event_id] ??= []).push([book, line.athlete_id, line.market, line.line, line.over_odds, line.under_odds, line.priced_at]);
      }
    }
  }
  for (const rows of Object.values(offers)) rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2]));
  return offers;
}

/**
 * Pure step: every file the job writes follows from these inputs. A game is simulated only before its tip, and only
 * when its card or its posted lines changed, or a line it can log is not in the ledger yet.
 */
export function buildPicks(input: PicksInput): { picks: PicksFile; simulated: number; opened: number; refreshed: number; settled: number } {
  const { slate, card, feed, ledgers, events, previous, now } = input;
  const cardAt = card.generated_at;
  // Only rows from each day's last capture before a tip count as posted: an older row is a market the book pulled.
  const latest = new Map<string, BookLine>();
  for (const day of feed) for (const [key, line] of postedLines(day, now.toISOString())) latest.set(key, line);
  const lines: PicksFile['lines'] = {};
  const byEvent = new Map<string, Map<string, BookLine>>();
  for (const line of latest.values()) {
    const game = slate.games.find((item) => item.event_id === line.event_id);
    // A stamp at or after the scoreboard tip is not a pre-game price for this slate.
    if (!game || !(Date.parse(line.priced_at) < Date.parse(game.start_time))) continue;
    (byEvent.get(line.event_id) ?? byEvent.set(line.event_id, new Map()).get(line.event_id)!).set(bookKey(line), line);
  }
  for (const [eventId, map] of [...byEvent].sort(([a], [b]) => a.localeCompare(b))) {
    lines[eventId] = [...map.values()]
      .sort((a, b) => a.athlete_id.localeCompare(b.athlete_id) || a.market.localeCompare(b.market))
      .map((line) => {
        const row: [string, PropMarket, number, number, number, string, number?] = [line.athlete_id, line.market as PropMarket, line.line, line.over_odds, line.under_odds, line.priced_at];
        if (line.open_line !== undefined && line.open_line !== line.line) row[6] = line.open_line;
        return row;
      });
  }

  const summary = calibrationSummary(input.calibration);
  // A refitted or withdrawn map changes every comparison, even on the same card.
  const sameMaps = JSON.stringify(previous?.calibration ?? null) === JSON.stringify(summary ?? null);
  const sameCard = previous !== null && previous.generated_at === cardAt && previous.model_hash === (card.model_hash ?? null) && sameMaps;
  const readClock = input.clock ?? (() => now);
  const candidates: Lean[] = [];
  const pending: { date: string; tip: number; rows: LedgerRow[] }[] = [];
  let simulated = 0;
  let opened = 0;
  let refreshed = 0;
  for (const game of slate.games) {
    const posted = byEvent.get(game.event_id);
    const rate = card.games.find((item) => item.event_id === game.event_id);
    const tip = Date.parse(game.start_time);
    if (!posted || !rate || rate.simulation_error || !cardAt) continue;
    // Only a game that has not started can be compared: afterwards the card already knows who played.
    if (game.status_state !== 'pre' || game.completed || rate.frozen_at || rate.rebuilt || !(now.getTime() < tip) || !(Date.parse(cardAt) <= now.getTime())) continue;
    const ledger = ledgers.get(game.date) ?? emptyLedger(game.date);
    const known = new Set(ledger.rows.filter(row => (row.last ?? row.open).issued).map(ledgerKey));
    const roster = new Map(rate.players.map((player) => [player.athlete_id, player]));
    // A posted price for a player who is out or off the card is never logged, so it must not force another draw.
    const logged = [...posted.values()].every((line) => {
      if (known.has(bookKey(line))) return true;
      const player = roster.get(line.athlete_id);
      return !player || player.replacement_level || player.minutes_weight === 0;
    });
    if (sameCard && logged && previous.book === [...posted.values()][0]?.book && sameLines(previous!.lines[game.event_id], lines[game.event_id])) {
      // Keep the quote timestamp of the issued comparison, even when an unchanged price is observed again.
      candidates.push(...previous.leans.filter(lean => lean.event_id === game.event_id));
      continue;
    }
    const draws = input.draws(game, rate);
    simulated += 1;
    if (!(readClock().getTime() < tip)) continue;
    const comparisons = gameLeans(game, rate, draws, posted, input.calibration, card.model_version);
    // A replayed day is history rebuilt after the fact. Nothing logged live is ever added to it.
    if (ledger.source === 'live') {
      const rows = openRows(game, rate, draws, posted, cardAt, card.model_hash, card.model_version);
      const decisions = new Map(comparisons.map(lean => [bookKey(lean), lean]));
      for (const row of rows) {
        const lean = decisions.get(ledgerKey(row))!;
        const group = groupOf(lean.market);
        const mapId = lean.calibrationMethod && group ? summary?.[group]?.id : null;
        if (lean.calibrationMethod && !mapId) throw new Error('Issued map has no identity');
        row.open.issued = {
          at: now.toISOString(), book: lean.book, side: lean.side,
          pOver: lean.side === 'over' ? lean.model : 1 - lean.model, mapId: mapId ?? null,
        };
        row.open.play = lean.play;
      }
      pending.push({ date: game.date, tip, rows });
    }
    for (const lean of comparisons) {
      if (lean.claimed >= LEAN_BUCKETS[1] && lean.play >= MIN_PLAY_SHARE) candidates.push(trimLean(lean));
    }
  }

  // A later game's draws can cross an earlier tip. Commit all decisions against one clock after the entire slate is ready.
  const issuedAt = readClock();
  const leans = candidates.filter(lean => Date.parse(lean.tip) > issuedAt.getTime());
  for (const batch of pending) {
    if (!(issuedAt.getTime() < batch.tip)) continue;
    const ledger = ledgers.get(batch.date) ?? emptyLedger(batch.date);
    for (const row of batch.rows) row.open.issued!.at = issuedAt.toISOString();
    opened += mergeOpen(ledger, batch.rows);
    refreshed += refreshLast(ledger, batch.rows);
    if (ledger.rows.length) ledgers.set(batch.date, ledger);
  }

  let settled = 0;
  const everyRow = feed.flat();
  for (const ledger of ledgers.values()) {
    updateClose(ledger, everyRow);
    settled += settle(ledger, events);
  }
  leans.sort((a, b) => b.claimed - a.claimed || a.name.localeCompare(b.name) || a.market.localeCompare(b.market));
  const picks: PicksFile = {
    schema_version: 1,
    generated_at: cardAt,
    input_hash: card.input_hash ?? null,
    model_hash: card.model_hash ?? null,
    built_at: issuedAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    book: [...latest.values()][0]?.book ?? previous?.book ?? null,
    lines,
    leans,
    record: buildRecord([...ledgers.values()].sort((a, b) => a.date.localeCompare(b.date))),
  };
  if (summary) picks.calibration = summary;
  const offers = currentBookOffers(input);
  if (offers) picks.offers = offers;
  // Nothing new to say: keep the earlier stamp so an idle run does not rewrite the file.
  if (previous && JSON.stringify({ ...picks, built_at: '' }) === JSON.stringify({ ...previous, built_at: '' })) picks.built_at = previous.built_at;
  return { picks, simulated, opened, refreshed, settled };
}

export function serializePicks(picks: PicksFile): string {
  return `${JSON.stringify(picks)}\n`;
}

const CALIBRATION_GROUPS = ['points', 'rebAst', 'tpm', 'defense'] as const;

function calibrationSummary(map: ReadonlyMap<PropCalibrationGroup, PropCalibrationArtifact> | undefined): PicksFile['calibration'] {
  if (!map?.size) return undefined;
  const summary: NonNullable<PicksFile['calibration']> = {};
  for (const [group, artifact] of map) {
    summary[group] = {
      id: createHash('sha256').update(JSON.stringify(artifact)).digest('hex'),
      method: artifact.method,
      fitted_through: artifact.fitted_through,
      validated_through: artifact.validated_through,
      ece: artifact.metrics_validated.eceWidth10,
      status: artifact.status,
      w: artifact.w,
    };
  }
  return summary;
}

/** Maps of the card's simulation family that are fitted and were checked within the last week. */
export function loadCalibration(root: string, family: string | null | undefined, today: string): Map<PropCalibrationGroup, PropCalibrationArtifact> {
  const map = new Map<PropCalibrationGroup, PropCalibrationArtifact>();
  for (const group of CALIBRATION_GROUPS) {
    const path = join(root, 'data/prop-calibration', `${group}.json`);
    if (!existsSync(path)) continue;
    let artifact: PropCalibrationArtifact;
    try {
      artifact = JSON.parse(readFileSync(path, 'utf8')) as PropCalibrationArtifact;
    } catch {
      console.warn(`skip ${group}: unreadable prop calibration`);
      continue;
    }
    if (!mapIsCurrent(artifact, family, today)) {
      const why = artifact.status !== 'fitted' ? 'status is not fitted' : artifact.model_version !== family ? 'fitted for another simulation family' : `held-out block ended more than ${MAP_MAX_AGE_DAYS} days ago`;
      console.warn(`skip ${group}: ${why}`);
      continue;
    }
    map.set(group, artifact);
  }
  return map;
}

function publishedCalibration(map: ReadonlyMap<PropCalibrationGroup, PropCalibrationArtifact>): string {
  const groups: Record<string, PropCalibrationArtifact> = {};
  for (const [group, artifact] of map) groups[group] = artifact;
  return `${JSON.stringify({ schema_version: 1, groups })}\n`;
}

function writeIfChanged(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

async function main(): Promise<void> {
  const root = process.env.PICKS_ROOT ?? ROOT;
  const slate = JSON.parse(readFileSync(join(root, 'public/data/slate.json'), 'utf8')) as Slate;
  const card = JSON.parse(readFileSync(join(root, 'public/data/rate-card.json'), 'utf8')) as RateCard;
  const picksPath = join(root, 'public/data/picks.json');
  const ledgerDir = join(root, 'data/pick-ledger');
  const now = new Date();
  const dates = [...new Set(slate.games.map((game) => game.date))].sort();
  // PICK_LINES=off stops the price read. The ledger is still graded and the record still published.
  const feed = process.env.PICK_LINES === 'off' ? [] : await Promise.all(dates.map((date) => fetchPriceDay(date)));
  const cache = JSON.parse(readFileSync(join(root, 'data/shooting-cache.json'), 'utf8')) as { events?: CompletedEvent[] };
  const events = new Map((cache.events ?? []).map((event) => [event.event_id, event]));
  const ledgers = readLedgers(ledgerDir);
  let previous: PicksFile | null = null;
  try {
    previous = JSON.parse(readFileSync(picksPath, 'utf8')) as PicksFile;
    if (previous?.schema_version !== 1 || !Array.isArray(previous.leans) || typeof previous.lines !== 'object') previous = null;
  } catch {
    previous = null;
  }
  const calibration = loadCalibration(root, card.model_version, chicagoDate(now));
  const result = buildPicks({
    slate,
    card,
    feed,
    ledgers,
    events,
    previous,
    now,
    clock: () => new Date(),
    calibration,
    draws: (_game, rate) => simulate(rate, gameSeed(rate, card.generated_at), ITERATIONS).playerDraws,
  });
  let written = 0;
  for (const ledger of ledgers.values()) if (writeIfChanged(join(ledgerDir, `${ledger.date}.json`), serializeLedger(ledger))) written += 1;
  writeIfChanged(picksPath, serializePicks(result.picks));
  const calibrationPath = join(root, 'public/data/prop-calibration.json');
  // An empty file is not a map. Leaving it in public/ fails the publication check and blocks the rate card.
  if (calibration.size) writeIfChanged(calibrationPath, publishedCalibration(calibration));
  else if (existsSync(calibrationPath)) unlinkSync(calibrationPath);
  console.log(JSON.stringify({ price_rows: feed.reduce((sum, day) => sum + day.length, 0), priced_games: Object.keys(result.picks.lines).length, simulated: result.simulated, opened: result.opened, refreshed: result.refreshed, settled: result.settled, leans: result.picks.leans.length, graded: result.picks.record.settled, ledger_files_written: written }));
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
