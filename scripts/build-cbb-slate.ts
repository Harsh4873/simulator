import { freezeStarted } from '../src/feed-freeze.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeDailyLines } from './daily-lines-file.ts';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import { lineGame, type DailyLineGame } from '../src/daily-lines.ts';
import { parseCbbCache, serializeCbbCache, type CbbCache, type CbbResult } from '../src/cbb/cache.ts';
import { MAJOR_CONFERENCES, parseCbbRoster, parseCbbScoreboard, parseCbbSummary, parseMajorTeams, type CbbBoxGame, type CbbGame, type CbbRosterPlayer, type CbbTeam } from '../src/cbb/espn.ts';
import {
  cbbSeed,
  chicagoDay,
  DEFAULT_CALIBRATION,
  expectedPoints,
  stretchPoints,
  fitPlayRates,
  fitRatings,
  leagueRates,
  playCbbPlan,
  publishCbbCalibration,
  publishCbbLeague,
  publishCbbPlan,
  publishCbbPoints,
  teamPlan,
  walkForward,
  PLAYER_STATS,
  type Band,
  type Calibration,
  type OutsideTest,
  type PlayerStat,
  type PriorRatings,
  type SimulatedGame,
  type TeamRatings,
  type WalkForwardResult,
} from '../src/cbb/model.ts';
import { parseCbbSlate, type CbbBand, type CbbCard, type CbbFeedPlan, type CbbGameSim, type CbbPlayerCard, type CbbRatingRow, type CbbSlate, type CbbSlateSide } from '../src/cbb/slate.ts';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball';
const OUT = 'public/data/cbb.json';
const CACHE = 'data/cbb-cache.json';
const PRIOR = 'data/cbb-prior.json';
export const CBB_MODEL_NAME = 'cbb-sim-v2';
const SIM_DRAWS = 10_000;
const CHECK_DRAWS = 400;
/** A first run reads the whole season so far; later runs read only new finals. */
const NEW_SUMMARIES_PER_RUN = 1200;
const MIN_CHECKED_GAMES = 60;
const CONCURRENCY = 8;
const SKIPPED = /POSTPONED|CANCELED|CANCELLED|FORFEIT|SUSPENDED/;

async function getJson(url: string): Promise<unknown> {
  let last: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (response.ok) return response.json();
      last = new Error(`ESPN college basketball request failed (${response.status})`);
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
  }
  throw last instanceof Error ? last : new Error('ESPN college basketball request failed');
}

const stamp = (day: string) => day.replaceAll('-', '');
const message = (error: unknown) => (error instanceof Error ? error.message : 'unknown error');
const round1 = (value: number) => Math.round(value * 10) / 10;
const round3 = (value: number) => Math.round(value * 1000) / 1000;

async function eachLimited<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (cursor < items.length) await work(items[cursor++]!);
    }),
  );
}

function scoreboardUrl(day: string): string {
  return `${BASE}/scoreboard?dates=${stamp(day)}&groups=50&limit=500`;
}

/** Days the league's calendar lists up to `through`, or every day from November 1 when it lists none. */
export function seasonDays(payload: unknown, season: number, through: string): string[] {
  const leagues = (payload as { leagues?: unknown[] } | null)?.leagues;
  const calendar = Array.isArray(leagues) ? (leagues[0] as { calendar?: unknown } | undefined)?.calendar : undefined;
  const listed = Array.isArray(calendar)
    ? calendar.flatMap((entry) => (typeof entry === 'string' && !Number.isNaN(Date.parse(entry)) ? [chicagoDate(new Date(Date.parse(entry) + 12 * 3600_000))] : []))
    : [];
  const days = new Set(listed.filter((day) => day <= through));
  if (!days.size) {
    for (let day = `${season - 1}-11-01`; day <= through; day = shiftChicagoDate(day, 1)) days.add(day);
  }
  return [...days].sort();
}

function loadCache(season: number): CbbCache {
  if (existsSync(CACHE)) {
    const parsed = parseCbbCache(readFileSync(CACHE, 'utf8'));
    if (parsed && parsed.season === season) return parsed;
  }
  return { schema_version: 1, season, days: [], teams: {}, results: [], games: [] };
}

/** Adds a scoreboard's teams and finals to the cache. True when every game on it is over. */
function absorb(cache: CbbCache, games: readonly CbbGame[], season: number): boolean {
  const known = new Map(cache.results.map((result) => [result.id, result]));
  let settled = true;
  for (const game of games) {
    for (const team of [game.home, game.away]) cache.teams[team.id] = { abbr: team.abbreviation, name: team.short_name, conf: team.conference_id };
    if (game.season_year !== null && game.season_year !== season) continue;
    // Exhibitions do not count.
    if (game.season_type !== null && game.season_type !== 2 && game.season_type !== 3) continue;
    if (game.status !== 'final') {
      if (!SKIPPED.test(game.status_name)) settled = false;
      continue;
    }
    if (game.home.score === null || game.away.score === null || known.has(game.id)) continue;
    const result: CbbResult = { id: game.id, start_time: game.start_time, home: game.home.id, away: game.away.id, home_score: game.home.score, away_score: game.away.score, neutral: game.neutral_site };
    cache.results.push(result);
    known.set(game.id, result);
  }
  return settled;
}

/** Scores and counts are whole numbers: the range is widened out to whole values, which is how the check counted it. */
export function publishedBand(value: Band): CbbBand {
  return { mean: round1(value.mean), p10: Math.floor(value.p10 + 1e-9), p50: Math.round(value.p50), p90: Math.ceil(value.p90 - 1e-9) };
}

/**
 * The card's simulation: the team bands, every player in the plan of a side seen in two or more box scores (with what
 * he did once the game is final), and the plan itself, which the page replays when Simulate is pressed.
 */
export function publishedCbbSim(sim: SimulatedGame, plan: CbbFeedPlan, box: CbbBoxGame | undefined): CbbGameSim {
  const projection = sim.projection;
  const lines = new Map(box ? [...box.home.players, ...box.away.players].map((line) => [line.id, line]) : []);
  const players: CbbPlayerCard[] = [];
  for (const side of ['away', 'home'] as const) {
    // An opponent seen in fewer than two box scores has too little to show players from.
    if (plan[side].games < 2) continue;
    for (const player of projection.players.filter((row) => row.side === side)) {
      const line = lines.get(player.id);
      const actual = box
        ? line
          ? { min: line.min, pts: line.pts, reb: line.oreb + line.dreb, ast: line.ast, tpm: line.tpm, pra: line.pts + line.oreb + line.dreb + line.ast }
          : null
        : undefined;
      players.push({
        id: player.id,
        name: player.name,
        side,
        position: player.position,
        play: round3(player.play),
        stats: Object.fromEntries(PLAYER_STATS.map((stat) => [stat, publishedBand(player.stats[stat])])) as Record<PlayerStat, CbbBand>,
        ...(actual !== undefined ? { actual } : {}),
      });
    }
  }
  return {
    draws: projection.draws,
    away_points: publishedBand(projection.away_points),
    home_points: publishedBand(projection.home_points),
    margin: publishedBand(projection.margin),
    combined: publishedBand(projection.combined),
    home_win: round3(projection.home_win),
    players,
    plan,
  };
}

function sideOf(team: CbbTeam, conference: string | null): CbbSlateSide {
  return {
    id: team.id,
    name: team.name,
    short_name: team.short_name,
    abbreviation: team.abbreviation,
    score: team.score,
    logo_url: team.logo_url,
    color: team.color,
    alternate_color: team.alternate_color,
    record: team.record,
    rank: team.rank,
    conference,
  };
}

function recordOf(results: readonly CbbResult[], team: string): string | null {
  let wins = 0;
  let losses = 0;
  for (const result of results) {
    if (result.home === team) result.home_score > result.away_score ? (wins += 1) : (losses += 1);
    else if (result.away === team) result.away_score > result.home_score ? (wins += 1) : (losses += 1);
  }
  return wins + losses ? `${wins}-${losses}` : null;
}

/**
 * Last season's final ratings, the starting point for this season's. Read once a season from the previous season's
 * scoreboards and kept off the site.
 */
async function priorRatings(season: number): Promise<PriorRatings | null> {
  const previous = season - 1;
  if (existsSync(PRIOR)) {
    try {
      const saved = JSON.parse(readFileSync(PRIOR, 'utf8')) as PriorRatings & { schema_version?: number };
      if (saved.schema_version === 1 && saved.season === previous && saved.off && saved.def) return { season: saved.season, off: saved.off, def: saved.def };
    } catch {
      // Rebuilt below.
    }
  }
  const scratch: CbbCache = { schema_version: 1, season: previous, days: [], teams: {}, results: [], games: [] };
  const days: string[] = [];
  for (let day = `${previous - 1}-11-01`; day <= `${previous}-04-10`; day = shiftChicagoDate(day, 1)) days.push(day);
  let read = 0;
  await eachLimited(days, async (day) => {
    try {
      absorb(scratch, parseCbbScoreboard(await getJson(scoreboardUrl(day))), previous);
      read += 1;
    } catch (error) {
      console.error(`College basketball ${previous} scoreboard ${day} was not loaded: ${message(error)}`);
    }
  });
  if (read < days.length * 0.9 || scratch.results.length < 3000) {
    console.error(`College basketball ${previous} ratings were not built: ${read} of ${days.length} days, ${scratch.results.length} scores`);
    return null;
  }
  const end = Math.max(...scratch.results.map((result) => Date.parse(result.start_time))) + 86_400_000;
  const fit = fitRatings(scratch.results, end, (team) => !scratch.teams[team]?.conf, { ridge: 3, halfLifeDays: 60, carry: 0 });
  const off: Record<string, number> = {};
  const def: Record<string, number> = {};
  for (const [team, games] of fit.games) {
    if (games < 5 || !scratch.teams[team]?.conf) continue;
    off[team] = round1(fit.off.get(team) ?? 0);
    def[team] = round1(fit.def.get(team) ?? 0);
  }
  mkdirSync(dirname(PRIOR), { recursive: true });
  writeFileSync(PRIOR, `${JSON.stringify({ schema_version: 1, season: previous, scores: scratch.results.length, off, def })}\n`);
  console.log(`College basketball ${previous} ratings built from ${scratch.results.length} scores for ${Object.keys(off).length} teams`);
  return { season: previous, off, def };
}

/**
 * What the cards play with. A check that passed lends its calibration. One that missed, or could not run, still leaves a
 * forecast: the ratings and box scores with their measured scoring noise and nothing fitted on top, which posts no bets.
 */
export function cbbBasis(walk: WalkForwardResult | null): { verified: boolean; calibration: Calibration } {
  if (walk !== null && walk.games >= MIN_CHECKED_GAMES && walk.win_brier < 0.25 && walk.win_brier <= walk.base_brier) return { verified: true, calibration: walk.calibration };
  if (!walk) return { verified: false, calibration: DEFAULT_CALIBRATION };
  return { verified: false, calibration: { ...DEFAULT_CALIBRATION, shared_sd: walk.calibration.shared_sd, side_sd: walk.calibration.side_sd } };
}

function publish(slate: CbbSlate): void {
  // A started game keeps the forecast it was published with before the start.
  const previous = existsSync(OUT) ? parseCbbSlate(readFileSync(OUT, 'utf8')) : null;
  let games = freezeStarted(slate.games, previous, ['sim', 'note']);
  let raw = `${JSON.stringify({ ...slate, games })}\n`;
  if (!parseCbbSlate(raw)) {
    console.error('College basketball pre-start forecasts failed validation; publishing the rebuild');
    games = freezeStarted(slate.games, null, ['sim', 'note']);
    raw = `${JSON.stringify({ ...slate, games })}\n`;
  }
  if (!parseCbbSlate(raw)) throw new Error('College basketball slate failed validation');
  mkdirSync(dirname(OUT), { recursive: true });
  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, raw);
  renameSync(tmp, OUT);
}

export async function buildCbbSlate(now = new Date()): Promise<void> {
  const started = Date.now();
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const tomorrow = shiftChicagoDate(today, 1);
  const [yesterdayPayload, todayPayload, tomorrowPayload] = await Promise.all([getJson(scoreboardUrl(yesterday)), getJson(scoreboardUrl(today)), getJson(scoreboardUrl(tomorrow))]);
  const windowGames = [...parseCbbScoreboard(yesterdayPayload), ...parseCbbScoreboard(todayPayload)];
  const laterGames = parseCbbScoreboard(tomorrowPayload);
  const season = [...windowGames, ...laterGames].find((game) => game.season_year !== null)?.season_year ?? (Number(today.slice(5, 7)) >= 7 ? Number(today.slice(0, 4)) + 1 : Number(today.slice(0, 4)));

  let groupTeams = new Map<string, string>();
  try {
    groupTeams = parseMajorTeams(await getJson(`${BASE}/groups`));
  } catch (error) {
    console.error(`College basketball conference listing was not loaded: ${message(error)}`);
  }

  // 1. Every Division I score of the season, one scoreboard a day. A day read after all its games ended is not read again.
  const cache = loadCache(season);
  const done = new Set(cache.days);
  const missing = seasonDays(todayPayload, season, shiftChicagoDate(today, -2)).filter((day) => !done.has(day));
  let readDays = 0;
  await eachLimited(missing, async (day) => {
    try {
      const games = parseCbbScoreboard(await getJson(scoreboardUrl(day)));
      if (absorb(cache, games, season)) cache.days.push(day);
      readDays += 1;
    } catch (error) {
      console.error(`College basketball scoreboard ${day} was not loaded: ${message(error)}`);
    }
  });
  absorb(cache, windowGames, season);

  const conferenceOf = (team: string): string | null => {
    const info = cache.teams[team];
    return (info?.conf ? MAJOR_CONFERENCES[info.conf] : undefined) ?? groupTeams.get(team) ?? null;
  };
  const majors = new Set(Object.keys(cache.teams).filter((team) => conferenceOf(team) !== null));
  const outside: OutsideTest = (team) => !cache.teams[team]?.conf && !groupTeams.has(team);

  // 2. Box scores of finals with a major-conference team.
  const boxed = new Set(cache.games.map((game) => game.id));
  const wanted = cache.results.filter((result) => (majors.has(result.home) || majors.has(result.away)) && !boxed.has(result.id)).map((result) => result.id);
  const fetchNow = wanted.slice(0, NEW_SUMMARIES_PER_RUN);
  let added = 0;
  await eachLimited(fetchNow, async (id) => {
    try {
      const game = parseCbbSummary(await getJson(`${BASE}/summary?event=${id}`));
      if (!game) return;
      cache.games.push(game);
      added += 1;
    } catch (error) {
      console.error(`College basketball box score ${id} was not loaded: ${message(error)}`);
    }
  });
  mkdirSync(dirname(CACHE), { recursive: true });
  writeFileSync(CACHE, serializeCbbCache(cache));

  // 3. Check the simulation on earlier days before using it.
  let prior: PriorRatings | null = null;
  try {
    prior = await priorRatings(season);
  } catch (error) {
    console.error(`College basketball ${season - 1} ratings failed: ${message(error)}`);
  }
  let walk: WalkForwardResult | null = null;
  try {
    walk = walkForward(cache.results, cache.games, majors, outside, CHECK_DRAWS, 14, 900, prior);
  } catch (error) {
    console.error(`College basketball walk-forward check failed: ${message(error)}`);
  }
  const { verified: fitted, calibration } = cbbBasis(walk);

  // 4. Cards for games with a major-conference team.
  const ratingsAt = new Map<number, TeamRatings>();
  const ratingsFor = (asOf: number) => {
    let ratings = ratingsAt.get(asOf);
    if (!ratings) {
      ratings = fitRatings(cache.results, asOf, outside, walk?.settings, prior);
      ratingsAt.set(asOf, ratings);
    }
    return ratings;
  };
  const playRates = fitPlayRates(cache.games, majors, now.getTime());
  const rosters = new Map<string, Promise<CbbRosterPlayer[] | null>>();
  const rosterOf = (team: string) => {
    let pending = rosters.get(team);
    if (!pending) {
      pending = getJson(`${BASE}/teams/${team}/roster`)
        .then(parseCbbRoster)
        .catch((error: unknown) => {
          console.error(`College basketball roster ${team} was not loaded: ${message(error)}`);
          return null;
        });
      rosters.set(team, pending);
    }
    return pending;
  };
  const boxes = new Map(cache.games.map((game) => [game.id, game]));
  const involved = (game: CbbGame) => majors.has(game.home.id) || majors.has(game.away.id);

  // Today's games still to tip, with their simulated margins and current spreads, for the bets of the day.
  const priced: (DailyLineGame | null)[] = [];
  const card = async (game: CbbGame): Promise<CbbCard> => {
    const base = {
      id: game.id,
      start_time: game.start_time,
      status: game.status,
      venue: game.venue,
      neutral_site: game.neutral_site,
      conference_game: game.conference_game,
      away: sideOf(game.away, conferenceOf(game.away.id)),
      home: sideOf(game.home, conferenceOf(game.home.id)),
    };
    try {
      // A game that has tipped is projected as it stood at tip-off; one still to come, from now and today's roster.
      const tipped = game.status !== 'scheduled' || Date.parse(game.start_time) <= now.getTime();
      const asOf = tipped ? Date.parse(game.start_time) : now.getTime();
      const [homeRoster, awayRoster] = tipped ? [null, null] : await Promise.all([rosterOf(game.home.id), rosterOf(game.away.id)]);
      const league = leagueRates(cache.games, asOf);
      const home = teamPlan(cache.games, game.home.id, game.home.abbreviation, asOf, league, playRates, homeRoster);
      const away = teamPlan(cache.games, game.away.id, game.away.abbreviation, asOf, league, playRates, awayRoster);
      const ratings = ratingsFor(asOf);
      const venue = game.neutral_site ? 0 : 1;
      // A passed check's margin stretch widens the ratings' mismatches to what they have been ending at.
      const points = stretchPoints(
        expectedPoints(ratings, game.home.id, game.away.id, venue, outside),
        expectedPoints(ratings, game.away.id, game.home.id, -venue, outside),
        fitted && walk ? walk.margin_scale : 1,
      );
      // The page replays the published plan with the same seed when Simulate is pressed, so the card plays it too.
      const plan: CbbFeedPlan = {
        neutral: game.neutral_site,
        home_points: publishCbbPoints(points[0]),
        away_points: publishCbbPoints(points[1]),
        league: publishCbbLeague(league),
        home: publishCbbPlan(home),
        away: publishCbbPlan(away),
        calibration: publishCbbCalibration(calibration),
      };
      const sim = playCbbPlan(plan, SIM_DRAWS, cbbSeed(game.id));
      // Bets wait for a model that passed its check.
      if (fitted && !tipped && game.status === 'scheduled' && chicagoDay(game.start_time) === today) {
        priced.push(lineGame(game, sim.raw.homePoints.map((points, draw) => points - sim.raw.awayPoints[draw]!), todayPayload, now));
      }
      const result = publishedCbbSim(sim, plan, game.status === 'final' ? boxes.get(game.id) : undefined);
      return { ...base, sim: result, note: tipped ? 'Simulated from what was known at tip-off.' : 'Simulated from results before this game.' };
    } catch (error) {
      console.error(`College basketball simulation ${game.id} failed: ${message(error)}`);
      return { ...base, sim: null, note: 'This game could not be simulated this run.' };
    }
  };

  const unique = (games: readonly CbbGame[]) => [...new Map(games.map((game) => [game.id, game])).values()];
  const window = unique(windowGames)
    .filter((game) => involved(game) && [yesterday, today].includes(chicagoDay(game.start_time)))
    .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const later = unique(laterGames)
    .filter((game) => involved(game) && chicagoDay(game.start_time) === tomorrow)
    .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const cards: CbbCard[] = [];
  for (const game of window) cards.push(await card(game));
  const laterCards: CbbCard[] = [];
  for (const game of later) laterCards.push(await card(game));

  // 5. Ratings table: every major-conference team, from all scores before now.
  const current = ratingsFor(now.getTime());
  const ratings: CbbRatingRow[] = [...majors]
    .filter((team) => (current.games.get(team) ?? 0) > 0)
    .map((team) => {
      const offense = current.off.get(team) ?? 0;
      const defense = current.def.get(team) ?? 0;
      const info = cache.teams[team]!;
      return { id: team, abbreviation: info.abbr, name: info.name, conference: conferenceOf(team)!, record: recordOf(cache.results, team), games: current.games.get(team) ?? 0, offense: round1(offense), defense: round1(defense), net: round1(offense - defense) };
    })
    .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));

  const conferences = [...new Set(Object.values(MAJOR_CONFERENCES))];
  const note = fitted && walk
    ? `Each game is played ${SIM_DRAWS.toLocaleString('en-US')} times. Team points come from offense and defense ratings fitted on all ${cache.results.length.toLocaleString('en-US')} Division I scores this season, with a home-floor edge${walk.settings.halfLifeDays < 3650 ? ' and recent games counting more' : ''}${prior && walk.settings.carry ? `, each team starting from ${Math.round(walk.settings.carry * 100)}% of its rating at the end of last season` : ''}. Players' minutes, points, rebounds, assists and threes come from their recent box scores (${cache.games.length.toLocaleString('en-US')} games involving ${conferences.join(', ')} teams), split by minutes and per-minute rates. A player who missed his team's latest games plays only as often as such players have this season; ESPN publishes no college injury report. No market line was used.`
    : 'Baseline simulation from ratings and box scores, not yet checked against home court. No calibration and no bets.';
  writeDailyLines('cbb', priced, now);
  publish({
    sport: 'cbb',
    source: 'ESPN men\'s college basketball scoreboards and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    conferences,
    games: cards,
    later: laterCards,
    ratings,
    model: {
      fitted,
      name: CBB_MODEL_NAME,
      note,
      validation: walk && walk.games
        ? {
            games: walk.games,
            from: walk.from,
            through: walk.through,
            win_brier: walk.win_brier,
            base_brier: walk.base_brier,
            margin_mae: walk.margin_mae,
            combined_mae: walk.combined_mae,
            player_rows: walk.player_rows,
            coverage: walk.coverage,
            mae: walk.mae,
          }
        : null,
    },
  });
  console.log(
    `CBB slate: ${cards.length} games in ${yesterday}..${today}, ${laterCards.length} tomorrow; ${majors.size} major teams; ${cache.results.length} D1 results (${readDays} new days), ${cache.games.length} box scores (${added} new, ${Math.max(0, wanted.length - fetchNow.length)} waiting); ` +
      (walk ? `walk-forward ${walk.games} games, Brier ${walk.win_brier} vs home ${walk.base_brier}, margin MAE ${walk.margin_mae}, settings ${JSON.stringify(walk.settings)}, calibration ${JSON.stringify(walk.calibration)}, play ${JSON.stringify(walk.play_rates)}, coverage ${JSON.stringify(walk.coverage)}, mae ${JSON.stringify(walk.mae)}; ` : 'no walk-forward; ') +
      `prior ${prior ? Object.keys(prior.off).length + ' teams' : 'none'}; ${fitted ? 'simulated' : 'baseline'}; ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildCbbSlate().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
