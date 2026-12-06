// Settle frozen offers from official finals independently of model fitting or posting new offers.
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchFinals, FINALS_SCOREBOARD, nhlBoxesOf, readDays, publishedText } from './build-daily.ts';
import { readLedgers, serializePicks } from './build-picks.ts';
import { dailyRecord, serializeDailyDay, settleDailyPick, stamp, type DailyCategory, type DailyFile } from '../src/daily-ledger.ts';
import { parseCompletedSummary } from '../src/parse-summary.ts';
import { serializeLedger, settle, type GradingEvent } from '../src/pick-ledger.ts';
import { buildRecord, type PicksFile } from '../src/picks.ts';
import { parsePublishedPropCalibration } from '../src/prop-calibration.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUMMARY = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** ESPN sometimes publishes an all-zero box line with '--' minutes despite flagging the player active.
 * Ignore that undetermined participant during team reconciliation, then withhold his individual grades.
 * Every other played row, both final scores and the regulation/overtime minutes must still reconcile.
 * This copy is only used by the grader and is never written to the simulation's event cache. */
export function gradingBox(raw: unknown, id: string): GradingEvent {
  const summary = structuredClone(raw);
  const teams = object(summary) && object(summary.boxscore) ? summary.boxscore.players : null;
  const unknownMinutes = new Set<string>();
  for (const team of Array.isArray(teams) ? teams : []) {
    if (!object(team) || !Array.isArray(team.statistics)) continue;
    for (const group of team.statistics) {
      if (!object(group) || !Array.isArray(group.keys) || !Array.isArray(group.athletes)) continue;
      const keys = group.keys;
      const minutes = keys.indexOf('minutes');
      if (minutes < 0) continue;
      group.athletes = group.athletes.filter((row: unknown) => {
        if (!object(row) || !object(row.athlete) || !row.athlete.id || row.didNotPlay === true || !Array.isArray(row.stats)) return true;
        if (row.stats.length !== keys.length || row.stats[minutes] !== '--') return true;
        if (!row.stats.every((stat, i) => i === minutes || stat === '0' || stat === '0-0')) return true;
        unknownMinutes.add(String(row.athlete.id));
        return false;
      });
    }
  }
  const event = parseCompletedSummary(summary, id);
  return unknownMinutes.size ? { ...event, unknownMinutes } : event;
}

async function fetchBox(id: string): Promise<GradingEvent> {
  const response = await fetch(`${SUMMARY}?event=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return gradingBox(await response.json(), id);
}

function write(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

export async function gradePosted(root: string, now: Date = new Date()): Promise<void> {
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const days = readDays(join(root, 'data/daily-ledger'));
  const comparisons = readLedgers(join(root, 'data/pick-ledger'));
  const cache = JSON.parse(read('data/shooting-cache.json')) as { events?: GradingEvent[] };
  const events = new Map((cache.events ?? []).map(event => [event.event_id, event]));
  const nbaDates = new Set<string>();
  /** Other leagues' dates by scoreboard; NBA dates also feed the box-score fetch below. */
  const leagueDates = new Map<string, Set<string>>();
  const needed = new Set<string>();
  for (const ledger of comparisons.values()) {
    for (const row of ledger.rows) {
      if (!row.result && !events.has(row.e) && Date.parse(row.tip) < now.getTime()) {
        nbaDates.add(ledger.date);
        needed.add(row.e);
      }
    }
  }
  for (const day of days.values()) {
    for (const pick of day.picks) {
      if (pick.result || Date.parse(pick.tip) >= now.getTime()) continue;
      if (pick.category === 'prop' || pick.category === 'spread') nbaDates.add(day.date);
      else {
        const board = FINALS_SCOREBOARD[pick.category as DailyCategory];
        leagueDates.set(board, (leagueDates.get(board) ?? new Set<string>()).add(day.date));
      }
      if (pick.category === 'prop' && !events.has(pick.eventId)) needed.add(pick.eventId);
    }
  }
  const [nbaFinals, ...leagueFinals] = await Promise.all([fetchFinals([...nbaDates]), ...[...leagueDates].map(([board, dates]) => fetchFinals([...dates], board))]);
  const finals = new Map([...nbaFinals, ...leagueFinals.flatMap((map) => [...map])]);
  const ids = [...needed].filter(id => nbaFinals.has(id));
  for (let i = 0; i < ids.length; i += 4) {
    await Promise.all(ids.slice(i, i + 4).map(async id => {
      try {
        const event = await fetchBox(id);
        const final = nbaFinals.get(id)!;
        if (event.home_pts !== final.home || event.away_pts !== final.away) throw new Error('Final scores disagree');
        events.set(id, event);
      } catch (error) {
        console.warn(`NBA final box ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }));
  }
  let comparisonCount = 0;
  for (const ledger of comparisons.values()) {
    const count = settle(ledger, events);
    if (count) write(join(root, 'data/pick-ledger', `${ledger.date}.json`), serializeLedger(ledger));
    comparisonCount += count;
  }
  const nhlCache = join(root, 'data/nhl-cache.json');
  const nhlBoxes = nhlBoxesOf(existsSync(nhlCache) ? readFileSync(nhlCache, 'utf8') : '');
  let dailyCount = 0;
  for (const day of days.values()) {
    let changed = false;
    for (const pick of day.picks) {
      if (pick.result || Date.parse(pick.tip) >= now.getTime()) continue;
      if (!finals.has(pick.eventId) && !events.has(pick.eventId)) continue;
      const result = settleDailyPick(pick, finals, events, now, nhlBoxes);
      if (result) {
        pick.result = result;
        dailyCount++;
        changed = true;
      }
    }
    if (changed) write(join(root, 'data/daily-ledger', `${day.date}.json`), serializeDailyDay(day));
  }

  // Reconcile the two public records even after a previous interrupted grade pass.
  const picksPath = join(root, 'public/data/picks.json');
  if (existsSync(picksPath)) {
    const picks = JSON.parse(readFileSync(picksPath, 'utf8')) as PicksFile;
    const calibrationPath = join(root, 'public/data/prop-calibration.json');
    const calibration = existsSync(calibrationPath) ? parsePublishedPropCalibration(readFileSync(calibrationPath, 'utf8')) : undefined;
    if (calibration === null) throw new Error('Invalid published prop calibration');
    const record = buildRecord([...comparisons.values()], calibration?.table);
    if (JSON.stringify(record) !== JSON.stringify(picks.record)) {
      write(picksPath, serializePicks({ ...picks, built_at: stamp(now), record }));
    }
  }
  const dailyPath = join(root, 'public/data/daily.json');
  if (existsSync(dailyPath)) {
    const dailyText = readFileSync(dailyPath, 'utf8');
    const daily = JSON.parse(dailyText) as DailyFile;
    const publicPicks = daily.picks.map(pick => {
      const archived = days.get(pick.date)?.picks.find(other => other.eventId === pick.eventId && other.category === pick.category);
      return archived?.result ? { ...pick, result: archived.result } : pick;
    });
    const text = publishedText({ ...daily, built_at: stamp(now), picks: publicPicks, record: dailyRecord(days.values()) }, dailyText);
    if (text) write(dailyPath, text);
  }
  console.log(JSON.stringify({ daily_settled: dailyCount, comparisons_settled: comparisonCount }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  gradePosted(ROOT).catch(error => { console.error(error); process.exitCode = 1; });
}
