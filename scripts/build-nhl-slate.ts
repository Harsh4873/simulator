import { captureNhlForecasts, type PregameNhlRecord } from '../src/nhl/forecast-record.ts';
import { freezeStarted } from '../src/feed-freeze.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeDailyLines } from './daily-lines-file.ts';
import { archiveSnapshot, matchingPregameCompetition, lineSnapshot, nhlLineArchivePath, parseNhlLineArchive, serializeNhlLineArchive, type ArchivedSnapshot } from '../src/nhl/line-archive.ts';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import { lineGame, nhlPropBetsUrl, nhlPropPlayers, parseNhlPropBets, type DailyLineGame } from '../src/daily-lines.ts';
import type { FeedProjection } from '../src/feed.ts';
import { parseEspnScoreboard, parseInjuries, type EspnGame } from '../src/nfl/espn.ts';
import { packGame, parseNhlCache, type NhlPosition, parseNhlSummary, serializeNhlCache, unpackGame, type NhlBoxGame, type NhlCache } from '../src/nhl/boxscore.ts';
import { datesBetween, nhlStatuses, parseNhlRoster, type NhlRosterPlayer } from '../src/nhl/espn.ts';
import { parseNhlSlate, type NhlBand, type NhlFeedGame, type NhlFeedPlayer, type NhlFeedSim, type NhlFeedSlate, type NhlFeedStat, type NhlFeedValidation } from '../src/nhl/feed.ts';
import { playerDists, recentLog } from '../src/nhl/props-data.ts';
import {
  biasFor,
  DEFAULT_SETTINGS,
  IDENTITY_CALIBRATION,
  leagueAssistsPerGoal,
  NHL_SCORING_VERSION,
  nhlSeed,
  planGame,
  playedDayBefore,
  playedRoster,
  publishCalibration,
  publishPlan,
  simulateGame,
  starterOf,
  walkForward,
  type Band,
  type GameProjection,
  type ModelSettings,
  type NhlCalibration,
  type RosterEntry,
  type SimulatedGame,
  type WalkForwardResult,
} from '../src/nhl/projection.ts';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl';
const SCOREBOARD = `${BASE}/scoreboard`;
const SUMMARY = `${BASE}/summary`;
const TEAMS = `${BASE}/teams`;
const OUT = 'public/data/nhl.json';
const CACHE = 'data/nhl-cache.json';
export const NHL_MODEL_NAME = `nhl-sim-${NHL_SCORING_VERSION}`;
const SIM_DRAWS = 10_000;
/** A first run reads the season's scoreboards and box scores so far; later runs read only what finished since. */
const SCOREBOARD_DAYS_PER_RUN = 300;
const NEW_SUMMARIES_PER_RUN = 700;
/** Until the historical check has enough games and beats home ice, show the baseline forecast. */
const MIN_BOX_GAMES = 150;
const MIN_CHECKED_GAMES = 100;
/** Days after today whose games are listed beneath the window. */
const LATER_DAYS = 1;

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`ESPN NHL request failed (${response.status})`);
  return response.json();
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

const stamp = (date: string) => date.replaceAll('-', '');
const round1 = (value: number) => Math.round(value * 10) / 10;
const round3 = (value: number) => Math.round(value * 1000) / 1000;

async function pool<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (cursor < items.length) await work(items[cursor++]!);
    }),
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The season's year and first day from a scoreboard payload. */
export function seasonOf(payload: unknown): { year: number | null; start: string | null } {
  const leagues = record(payload)?.leagues;
  const season = record(record(Array.isArray(leagues) ? leagues[0] : null)?.season);
  const year = typeof season?.year === 'number' ? season.year : null;
  const startDate = typeof season?.startDate === 'string' && !Number.isNaN(Date.parse(season.startDate)) ? chicagoDate(new Date(season.startDate)) : null;
  return { year, start: startDate };
}

/** "Final/OT" and "Final/SO" from a scoreboard event, else null. */
export function endedOf(payload: unknown, id: string): 'OT' | 'SO' | null {
  const events = record(payload)?.events;
  for (const item of Array.isArray(events) ? events : []) {
    const event = record(item);
    if (event?.id !== id) continue;
    const detail = record(record(record(Array.isArray(event.competitions) ? event.competitions[0] : null)?.status)?.type)?.shortDetail;
    if (typeof detail !== 'string') return null;
    return /SO/i.test(detail) ? 'SO' : /OT/i.test(detail) ? 'OT' : null;
  }
  return null;
}

function loadCache(season: number): NhlCache {
  if (existsSync(CACHE)) {
    const parsed = parseNhlCache(readFileSync(CACHE, 'utf8'));
    if (parsed && parsed.season === season) return parsed;
  }
  return { schema_version: 1, season, through: null, names: {}, games: [] };
}

/**
 * Reads each day's scoreboard after the cache's last settled date through yesterday, and returns this season's finished
 * game ids. A day whose games are all final or postponed is settled, so the next run starts after it.
 */
async function finishedGames(cache: NhlCache, seasonStart: string, yesterday: string): Promise<{ id: string; day: string }[]> {
  const from = cache.through ? shiftChicagoDate(cache.through, 1) : seasonStart;
  const days = datesBetween(from, yesterday, SCOREBOARD_DAYS_PER_RUN);
  const settled = new Map<string, boolean>();
  const ids: { id: string; day: string }[] = [];
  await pool(days, 4, async (day) => {
    try {
      const games = parseEspnScoreboard(await getJson(`${SCOREBOARD}?dates=${stamp(day)}`));
      let open = false;
      for (const game of games) {
        if (game.status !== 'final') {
          if (game.status === 'in_progress') open = true;
          continue;
        }
        if (game.season_year !== cache.season || (game.season_type !== 2 && game.season_type !== 3)) continue;
        ids.push({ id: game.id, day });
      }
      settled.set(day, !open);
    } catch (error) {
      settled.set(day, false);
      console.error(`NHL scoreboard ${day} was not loaded: ${message(error)}`);
    }
  });
  // The settled date only moves past days that were read in full, in order.
  for (const day of days) {
    if (!settled.get(day)) break;
    cache.through = day;
  }
  return ids;
}

/** Adds box scores for finished games the cache does not hold yet. A summary that fails is tried again next run. */
async function fillCache(cache: NhlCache, finished: readonly { id: string; day: string }[]): Promise<number> {
  const known = new Set(cache.games.map((game) => game.id));
  const all = [...new Map(finished.map((item) => [item.id, item])).values()].filter((item) => !known.has(item.id)).sort((x, y) => x.day.localeCompare(y.day));
  const missing = all.slice(0, NEW_SUMMARIES_PER_RUN);
  let added = 0;
  // Games past this run's cap are read next run: their days count as not yet settled.
  let earliestFailure: string | null = all[NEW_SUMMARIES_PER_RUN]?.day ?? null;
  await pool(missing, 4, async ({ id, day }) => {
    try {
      const game = parseNhlSummary(await getJson(`${SUMMARY}?event=${id}`));
      if (!game) throw new Error('Incomplete NHL final');
      if (game.season !== cache.season) return;
      cache.games.push(packGame(game, cache.names));
      added += 1;
    } catch (error) {
      if (earliestFailure === null || day < earliestFailure) earliestFailure = day;
      console.error(`NHL box score ${id} was not loaded: ${message(error)}`);
    }
  });
  // A box score that failed has to be found again, so the scoreboard for its day is read again next run.
  const failedDay = earliestFailure as string | null;
  if (failedDay && cache.through && cache.through >= failedDay) cache.through = shiftChicagoDate(failedDay, -1);
  return added;
}

function publishedBand(band: Band, floor = 0): NhlBand {
  return { mean: round1(Math.max(floor, band.mean)), p10: Math.max(floor, Math.round(band.p10)), p50: Math.max(floor, Math.round(band.p50)), p90: Math.max(floor, Math.round(band.p90)) };
}

function signedBand(band: Band): NhlBand {
  return { mean: round1(band.mean), p10: Math.round(band.p10), p50: Math.round(band.p50), p90: Math.round(band.p90) };
}

/** What the page shows: a skater's shots and points, a goalie's saves and goals against. Goals and assists show as chances. */
const SHOWN: Record<'skater' | 'goalie', { ranges: NhlFeedStat[]; recorded: NhlFeedStat[] }> = {
  skater: { ranges: ['shots', 'points'], recorded: ['shots', 'goals', 'assists', 'points'] },
  goalie: { ranges: ['saves', 'goals_against'], recorded: ['saves', 'goals_against'] },
};

/** What the projections tab reads beside the game card: each player's histograms and recent game log. */
export interface PropsExtras {
  dists: ReturnType<typeof playerDists>;
  recent: Map<string, Partial<Record<NhlFeedStat, (number | null)[]>>>;
  games: NonNullable<NhlFeedSim['recent']>;
}

export function propsExtras(result: SimulatedGame, boxGames: readonly NhlBoxGame[], away: string, home: string, asOf: number): PropsExtras {
  const listed = (side: 'away' | 'home') => result.projection.players.filter((player) => player.side === side);
  const awayLog = recentLog(boxGames, away, asOf, listed('away'));
  const homeLog = recentLog(boxGames, home, asOf, listed('home'));
  return { dists: playerDists(result), recent: new Map([...awayLog.values, ...homeLog.values]), games: { away: awayLog.games, home: homeLog.games } };
}

function players(projection: GameProjection, actual: NhlBoxGame | null, extras?: PropsExtras): NhlFeedPlayer[] {
  const lines = new Map(actual ? [...actual.home.players, ...actual.away.players].map((line) => [line.id, line]) : []);
  return projection.players
    .filter((player) => player.position === 'G' ? player.play >= 0.05 : true)
    .map((player) => {
      const shown = SHOWN[player.position === 'G' ? 'goalie' : 'skater'];
      const stats: Partial<Record<NhlFeedStat, NhlBand>> = {};
      for (const stat of shown.ranges) {
        const band = player.stats[stat];
        if (band) stats[stat] = publishedBand(band);
      }
      const line = lines.get(player.id);
      const recorded = line
        ? (Object.fromEntries(
            shown.recorded.map((stat) => [stat, stat === 'points' ? line.goals + line.assists : stat === 'goals_against' ? Math.max(0, line.shots_against - line.saves) : line[stat]]),
          ) as Partial<Record<NhlFeedStat, number>>)
        : null;
      return {
        id: player.id,
        name: player.name,
        side: player.side,
        position: player.position,
        status: player.status,
        play: round3(player.play),
        stats,
        goal: round3(player.goal),
        point: round3(player.point),
        assist: round3(player.assist),
        ...(actual ? { actual: recorded } : {}),
        ...(extras?.dists.get(player.id) ? { dist: extras.dists.get(player.id)! } : {}),
        ...(extras?.recent.get(player.id) ? { recent: extras.recent.get(player.id)! } : {}),
      };
    });
}

export function publishedSim(projection: GameProjection, actual: NhlBoxGame | null, extras?: PropsExtras): NhlFeedSim {
  return {
    draws: projection.draws,
    away_goals: publishedBand(projection.away_goals),
    home_goals: publishedBand(projection.home_goals),
    away_shots: publishedBand(projection.away_shots),
    home_shots: publishedBand(projection.home_shots),
    margin: signedBand(projection.margin),
    combined: publishedBand(projection.combined),
    home_win: round3(projection.home_win),
    regulation: { home: round3(projection.regulation.home), tie: round3(projection.regulation.tie), away: round3(projection.regulation.away) },
    players: players(projection, actual, extras),
    ...(extras ? { recent: extras.games } : {}),
  };
}

function publishedValidation(walk: WalkForwardResult): NhlFeedValidation {
  return {
    games: walk.games,
    from: walk.from,
    through: walk.through,
    win_brier: walk.winBrier,
    baseline_brier: walk.baselineBrier,
    margin_mae: walk.marginMae,
    combined_mae: walk.combinedMae,
    baseline_combined_mae: walk.baselineCombinedMae,
    mean_goals: { projected: round3(walk.meanGoals.projected), observed: round3(walk.meanGoals.observed) },
    overtime: walk.overtime,
    one_goal: walk.oneGoal,
    four_plus: walk.fourPlus,
    winning_margin: walk.winningMargin,
    goal_brier: walk.goalBrier,
    point_brier: walk.pointBrier,
    coverage: walk.coverage,
    mae: walk.mae,
  };
}

/** Whether the walk-forward check earned the simulation a place on the page. */
export function simulationEarned(walk: WalkForwardResult | null): boolean {
  return walk !== null && walk.games >= MIN_CHECKED_GAMES && Number.isFinite(walk.winBrier) && walk.winBrier < 0.25 && walk.winBrier < walk.baselineBrier;
}

/**
 * What the cards play with. A check that passed lends its settings and calibration. One that missed, or has too few
 * games to run, still leaves a forecast: the plain model with no calibration on top, which posts no bets.
 */
export function simBasis(walk: WalkForwardResult | null): { verified: boolean; settings: ModelSettings; calibration: NhlCalibration } {
  if (walk && simulationEarned(walk)) return { verified: true, settings: walk.settings, calibration: walk.calibration };
  const sigma = walk && walk.games > 0 ? walk.calibration.sigma : IDENTITY_CALIBRATION.sigma;
  return { verified: false, settings: walk?.settings ?? DEFAULT_SETTINGS, calibration: { ...IDENTITY_CALIBRATION, sigma } };
}

/** A side needs at least one box score before puck drop to be simulated. */
export function hasHistory(games: readonly NhlBoxGame[], abbr: string, asOf: number): boolean {
  return games.some((game) => (game.home.abbr === abbr || game.away.abbr === abbr) && Date.parse(game.start_time) < asOf);
}

function publish(slate: NhlFeedSlate, boxes: NhlBoxGame[], year: number, savedAt: Date): void {
  // A started game keeps the forecast it was published with before the start.
  const released = { ...slate, generated_at: savedAt.toISOString() };
  const previous = existsSync(OUT) ? parseNhlSlate(readFileSync(OUT, 'utf8')) : null;
  let games = freezeStarted(slate.games, previous, ['projection', 'projection_note', 'sim'], savedAt);
  let raw = `${JSON.stringify({ ...released, games })}\n`;
  if (!parseNhlSlate(raw)) {
    console.error('NHL pre-start forecasts failed validation; publishing the rebuild');
    games = freezeStarted(slate.games, null, ['projection', 'projection_note', 'sim'], savedAt);
    raw = `${JSON.stringify({ ...released, games })}\n`;
  }
  if (!parseNhlSlate(raw)) throw new Error('NHL slate failed validation');
  mkdirSync(dirname(OUT), { recursive: true });
  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, raw);
  renameSync(tmp, OUT);
  const path = `data/nhl-forecasts/${year}.json`;
  const stored: PregameNhlRecord[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
  const archived = captureNhlForecasts(stored, {...slate, games}, boxes, savedAt);
  const text = JSON.stringify(archived);
  if (archived.length && text !== JSON.stringify(stored)) {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(`${path}.tmp`, text + '\n');
    renameSync(`${path}.tmp`, path);
  }
}

async function rosterFor(teamId: string | null, summary: unknown, cache: Map<string, Promise<NhlRosterPlayer[] | null>>): Promise<RosterEntry[] | null> {
  if (!teamId) return null;
  let pending = cache.get(teamId);
  if (!pending) {
    pending = getJson(`${TEAMS}/${teamId}/roster`)
      .then((payload) => parseNhlRoster(payload, teamId))
      .catch((error: unknown) => {
        console.error(`NHL roster ${teamId} was not loaded: ${message(error)}`);
        return null;
      });
    cache.set(teamId, pending);
  }
  const roster = await pending;
  if (!roster) return null;
  const statuses = nhlStatuses(summary === undefined ? new Map() : parseInjuries(summary), roster);
  return roster.map(({ id, name, position }) => ({ id, name, position, status: statuses.get(id) ?? null }));
}

export async function buildNhlSlate(now = new Date()): Promise<void> {
  const began = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - began));
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const laterDays = Array.from({ length: LATER_DAYS }, (_, index) => shiftChicagoDate(today, index + 1));
  const [todayBoard, yesterdayPayload, ...laterPayloads] = await Promise.all([
    getJson(`${SCOREBOARD}?dates=${stamp(today)}`).then((payload) => ({ payload, observedAt: clock() })),
    getJson(`${SCOREBOARD}?dates=${stamp(yesterday)}`),
    ...laterDays.map((day) =>
      getJson(`${SCOREBOARD}?dates=${stamp(day)}`).catch((error: unknown) => {
        console.error(`NHL scoreboard ${day} was not loaded: ${message(error)}`);
        return null;
      }),
    ),
  ]);
  const todayPayload = todayBoard.payload;
  const seen = new Set<string>();
  const inWindow = (game: EspnGame, days: readonly string[]) => {
    if (seen.has(game.id)) return false;
    if (!days.includes(chicagoDate(new Date(game.start_time)))) return false;
    seen.add(game.id);
    return true;
  };
  const slateGames = [...parseEspnScoreboard(yesterdayPayload), ...parseEspnScoreboard(todayPayload)].filter((game) => inWindow(game, [yesterday, today]));
  const upcoming = laterPayloads.flatMap((payload) => (payload ? parseEspnScoreboard(payload) : [])).filter((game) => inWindow(game, laterDays));
  const season = seasonOf(todayPayload);
  const fallback = seasonOf(yesterdayPayload);
  const year = season.year ?? fallback.year ?? Number(today.slice(0, 4));
  const seasonStart = season.start ?? fallback.start ?? `${year - 1}-09-15`;

  const cache = loadCache(year);
  const before = cache.games.length;
  const throughBefore = cache.through;
  const finished = await finishedGames(cache, seasonStart, yesterday);
  // Today's and yesterday's finals are read from the window's own scoreboards as well.
  for (const game of slateGames) if (game.status === 'final' && game.season_year === year && (game.season_type === 2 || game.season_type === 3)) finished.push({ id: game.id, day: chicagoDate(new Date(game.start_time)) });
  const added = await fillCache(cache, finished);
  if (added || cache.through !== throughBefore || !existsSync(CACHE)) {
    mkdirSync(dirname(CACHE), { recursive: true });
    writeFileSync(CACHE, serializeNhlCache(cache));
  }
  const boxGames = cache.games.map((game) => unpackGame(game, cache));
  let walk: WalkForwardResult | null = null;
  try {
    walk = boxGames.length >= MIN_BOX_GAMES ? walkForward(boxGames) : null;
  } catch (error) {
    console.error(`NHL walk-forward check failed: ${message(error)}`);
  }
  const { verified, settings, calibration } = simBasis(walk);
  // Rounded as published, so the page's own draws match the card's.
  const assistsPerGoal = Math.round(leagueAssistsPerGoal(boxGames) * 10_000) / 10_000;
  const byId = new Map(boxGames.map((game) => [game.id, game]));
  const rosters = new Map<string, Promise<NhlRosterPlayer[] | null>>();
  const payloads = [todayPayload, yesterdayPayload, ...laterPayloads];
  const unfitted = 'Projection is not shown yet: no box scores for one of these teams this season.';

  // Today's games still to start, with their simulated margins and current puck lines, for the bets of the day.
  const priced: (DailyLineGame | null)[] = [];
  // The same games' markets beside the model's numbers, kept in data/nhl-lines to grade the model against the books later.
  const snapshots: { game: Parameters<typeof archiveSnapshot>[1]; snapshot: ArchivedSnapshot }[] = [];
  const card = async (game: EspnGame): Promise<NhlFeedGame> => {
    const ended = game.status === 'final' ? payloads.map((payload) => (payload ? endedOf(payload, game.id) : null)).find((value) => value !== null) ?? null : null;
    const base = { id: game.id, start_time: game.start_time, status: game.status, away: game.away, home: game.home, venue: game.venue, neutral_site: game.neutral_site, ended };
    const asOf = Math.min(now.getTime(), Date.parse(game.start_time));
    if (!hasHistory(boxGames, game.home.abbreviation, asOf) || !hasHistory(boxGames, game.away.abbreviation, asOf)) return { ...base, projection: null, projection_note: unfitted, sim: null };
    try {
      const played = game.status === 'final' ? byId.get(game.id) : undefined;
      let home: RosterEntry[] | null;
      let away: RosterEntry[] | null;
      let options: Parameters<typeof planGame>[7] = {};
      if (played) {
        // A final game is projected from who dressed and who was in net: today's roster can miss someone hurt in it.
        const side = (abbr: string) => (played.home.abbr === abbr ? played.home : played.away);
        home = playedRoster(side(game.home.abbreviation));
        away = playedRoster(side(game.away.abbreviation));
        options = { home: { starter: starterOf(side(game.home.abbreviation))?.id ?? null }, away: { starter: starterOf(side(game.away.abbreviation))?.id ?? null } };
      } else {
        let summary: unknown;
        try {
          summary = await getJson(`${SUMMARY}?event=${game.id}`);
        } catch (error) {
          console.error(`NHL injury report ${game.id} was not loaded: ${message(error)}`);
        }
        [home, away] = await Promise.all([rosterFor(game.home_id, summary, rosters), rosterFor(game.away_id, summary, rosters)]);
        options = {
          home: { backToBack: playedDayBefore(boxGames, game.home.abbreviation, Date.parse(game.start_time)) },
          away: { backToBack: playedDayBefore(boxGames, game.away.abbreviation, Date.parse(game.start_time)) },
        };
      }
      const built = planGame(boxGames, game.home.abbreviation, game.away.abbreviation, game.neutral_site, asOf, { home, away }, settings, options);
      // The page replays the published plan with the same seed when Simulate is pressed, so the card plays it too.
      const plans = { home: publishPlan(built.home), away: publishPlan(built.away) };
      const postseason = game.season_type === 3;
      const result = simulateGame(plans.home, plans.away, game.neutral_site, SIM_DRAWS, nhlSeed(game.id), calibration, assistsPerGoal, postseason);
      if (!played && game.status === 'scheduled' && chicagoDate(new Date(game.start_time)) === today) {
        const readAt = clock();
        const candidate = lineGame(game, result.raw.margins, todayPayload, todayBoard.observedAt, true);
        const entry = candidate && matchingPregameCompetition(candidate, todayPayload, readAt.toISOString()) ? candidate : null;
        // Bets wait for a model that passed its check; the market is still archived to grade it.
        if (entry && verified) {
          // DraftKings' player totals for the NHL player prop of the day. A missed feed posts no prop from this game.
          try {
            const response = await getJson(nhlPropBetsUrl(game.id));
            const quotes = parseNhlPropBets(response, clock().toISOString());
            if (quotes.length) entry.props = {
              players: nhlPropPlayers(result.projection.players, result.raw.tally, (position, market) => ({
                scale: biasFor(calibration, position as NhlPosition, market), spread: calibration.spread[market] ?? 1,
              })),
              quotes,
            };
          } catch (error) {
            console.error(`NHL player props ${game.id} were not loaded: ${message(error)}`);
          }
        }
        const at = clock().toISOString();
        if (entry && Date.parse(at) < Date.parse(entry.start)) {
          priced.push(verified ? entry : null);
          const snapshot = lineSnapshot(entry, todayPayload, result.projection.home_win, result.raw.combined, at, todayBoard.observedAt.toISOString());
          if (snapshot) snapshots.push({ game: { eventId: entry.eventId, start: entry.start, home: entry.home.abbreviation, away: entry.away.abbreviation }, snapshot });
        }
      }
      const homeWin = result.projection.home_win;
      const projection: FeedProjection = {
        kind: 'game',
        away_win: round3(1 - homeWin),
        home_win: round3(homeWin),
        summary: `${game.away.abbreviation} ${((1 - homeWin) * 100).toFixed(1)}% · ${game.home.abbreviation} ${(homeWin * 100).toFixed(1)}%`,
      };
      const note = played
        ? 'Simulated from box scores before puck drop, with the lineup and goalie that played. Not a spread or a total.'
        : 'Simulated from box scores before puck drop, with this game\'s injury report. The starting goalie is a chance, not a confirmation. Not a spread or a total.';
      const plan = { scoring: NHL_SCORING_VERSION, neutral: game.neutral_site, postseason, home: plans.home, away: plans.away, calibration: publishCalibration(calibration), assists_per_goal: assistsPerGoal } as const;
      return { ...base, projection, projection_note: note, sim: { ...publishedSim(result.projection, played ?? null, propsExtras(result, boxGames, game.away.abbreviation, game.home.abbreviation, asOf)), plan } };
    } catch (error) {
      console.error(`NHL simulation ${game.id} failed: ${message(error)}`);
      return { ...base, projection: null, projection_note: 'Projection failed for this game. It is tried again at the next refresh.', sim: null };
    }
  };
  const games: NhlFeedGame[] = [];
  for (const game of slateGames.sort((a, b) => a.start_time.localeCompare(b.start_time))) games.push(await card(game));
  const later: NhlFeedGame[] = [];
  for (const game of upcoming.sort((a, b) => a.start_time.localeCompare(b.start_time))) later.push(await card(game));
  const note = verified
    ? `Each game is played ${SIM_DRAWS.toLocaleString('en-US')} times from ${boxGames.length} completed ${year - 1}-${String(year).slice(2)} box scores. Goals and shots come from each team's offense and defense ratings and the likely starting goalie's save rate; a draw plays regulation and overtime, with shootouts in the regular season and sudden death in the playoffs. Each skater's shots, goals and assists come from his recent share of his team's. Injured players sit and day-to-day players dress three games in five. The retrospective check uses prior appearances and fits its settings and calibration before the evaluation dates. Fixed rules for scoring were developed using this season. No market line was used.`
    : 'Baseline simulation from box scores, not yet checked against home ice. No calibration and no bets.';
  writeDailyLines('nhl', priced, now);
  if (snapshots.length) {
    try {
      const path = nhlLineArchivePath(today);
      let archive = parseNhlLineArchive(existsSync(path) ? readFileSync(path, 'utf8') : '', today);
      for (const { game, snapshot } of snapshots) archive = archiveSnapshot(archive, game, snapshot);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, serializeNhlLineArchive(archive));
      renameSync(`${path}.tmp`, path);
    } catch (error) {
      console.error(`NHL line archive was not written: ${message(error)}`);
    }
  }
  publish({
    sport: 'nhl',
    source: 'ESPN NHL scoreboard and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    games,
    later,
    model: { fitted: verified, name: NHL_MODEL_NAME, note, validation: walk ? publishedValidation(walk) : null },
  }, boxGames, year, clock());
  console.log(
    `NHL slate: ${games.length} games in ${yesterday}..${today}, ${later.length} later; ${boxGames.length} box scores (${boxGames.length - before} new)${
      walk ? `, walk-forward Brier ${walk.winBrier} vs ${walk.baselineBrier} home ice on ${walk.games} games, settings ${JSON.stringify(walk.settings)}, calibration ${JSON.stringify(walk.calibration)}` : ''
    }; simulation ${verified ? 'checked' : 'baseline'}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildNhlSlate().catch((error: unknown) => {
    console.error(message(error));
    process.exit(1);
  });
}
