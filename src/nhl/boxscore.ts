/**
 * Completed NHL games from ESPN game summaries: final score, shots, and every skater's and goalie's line. Odds objects
 * on the summary are never read.
 */

export type NhlPosition = 'C' | 'W' | 'D' | 'G';

export interface NhlLine {
  id: string;
  name: string;
  position: NhlPosition;
  /** Minutes on the ice. */
  toi: number;
  goals: number;
  assists: number;
  /** Shots on goal. */
  shots: number;
  blocks: number;
  /** Goalies only: shots faced and saved, shootout excluded. */
  shots_against: number;
  saves: number;
}

export interface NhlTeamBox {
  id: string;
  abbr: string;
  /** The final score, which counts a shootout win as one goal. */
  score: number;
  /** Team goals scored in regulation and overtime, including goals by a goalie. */
  goals: number;
  shots: number;
  pp_goals: number;
  pp_chances: number;
  players: NhlLine[];
  /**
   * The goalie who started, read from the first play that names one of the side's goalies. Set only when more than one
   * goalie played; otherwise the lone goalie started. Null when two played and no play named either.
   */
  starter?: string | null;
}

export interface NhlBoxGame {
  id: string;
  start_time: string;
  season: number;
  season_type: number;
  /** 3 regulation, 4 overtime, 5 shootout. */
  periods: number;
  neutral: boolean;
  home: NhlTeamBox;
  away: NhlTeamBox;
}

/**
 * Cached games stay off the site. Rows are arrays and names are listed once, to keep the file small: a skater is
 * [id, position, minutes, goals, assists, shots, blocks] and a goalie [id, "G", minutes, shots faced, saves].
 */
export interface NhlCache {
  schema_version: 1;
  season: number;
  /** The last Chicago date whose scoreboard had only final or postponed games. Later dates are read again. */
  through: string | null;
  names: Record<string, string>;
  games: NhlCachedGame[];
}

type CachedSkater = [string, Exclude<NhlPosition, 'G'>, number, number, number, number, number];
type CachedGoalie = [string, 'G', number, number, number];
/** The ninth slot, when present, is the starting goalie's id for a side where two goalies played (null when unknown). */
type CachedTeam = [string, string, number, number, number, number, number, (CachedSkater | CachedGoalie)[], (string | null)?];

export interface NhlCachedGame {
  id: string;
  start_time: string;
  season_type: number;
  periods: number;
  neutral: boolean;
  home: CachedTeam;
  away: CachedTeam;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** "23:12" as minutes. */
export function minutesOf(value: unknown): number {
  if (typeof value !== 'string') return num(value) ?? 0;
  const match = /^(\d{1,3}):(\d{2})$/.exec(value.trim());
  if (!match) return 0;
  return Math.round((Number(match[1]) + Number(match[2]) / 60) * 100) / 100;
}

export function normalizePosition(value: unknown, group?: string): NhlPosition {
  const text = typeof value === 'string' ? value.toUpperCase() : '';
  if (text === 'G' || group === 'goalies') return 'G';
  if (text === 'D' || group === 'defenses') return 'D';
  if (text === 'C') return 'C';
  if (text === 'LW' || text === 'RW' || text === 'W' || text === 'F') return 'W';
  return 'W';
}

function teamStat(stats: unknown, name: string): number | null {
  if (!Array.isArray(stats)) return null;
  for (const item of stats) {
    const row = record(item);
    if (row?.name === name) return num(row.displayValue ?? row.value);
  }
  return null;
}

/** Reads one team's player groups by key name, so a reordered column cannot shift a value. */
function teamLines(groups: unknown): NhlLine[] {
  const lines = new Map<string, NhlLine>();
  if (!Array.isArray(groups)) return [];
  for (const item of groups) {
    const group = record(item);
    const keys = Array.isArray(group?.keys) ? group.keys.map(String) : [];
    const name = typeof group?.name === 'string' ? group.name : '';
    for (const entry of Array.isArray(group?.athletes) ? group.athletes : []) {
      const row = record(entry);
      const athlete = record(row?.athlete);
      const stats = Array.isArray(row?.stats) ? row.stats : [];
      const id = typeof athlete?.id === 'string' ? athlete.id : typeof athlete?.id === 'number' ? String(athlete.id) : null;
      const display = typeof athlete?.displayName === 'string' ? athlete.displayName.trim() : '';
      if (!id || !display || !stats.length || lines.has(id)) continue;
      const at = (key: string) => {
        const index = keys.indexOf(key);
        return index >= 0 ? stats[index] : null;
      };
      const position = normalizePosition(record(athlete?.position)?.abbreviation, name);
      const toi = minutesOf(at('timeOnIce'));
      if (position === 'G') {
        const against = num(at('shotsAgainst')) ?? 0;
        const saves = num(at('saves')) ?? Math.max(0, against - (num(at('goalsAgainst')) ?? 0));
        if (toi <= 0 && against <= 0) continue;
        lines.set(id, { id, name: display, position, toi, goals: 0, assists: 0, shots: 0, blocks: 0, shots_against: against, saves });
        continue;
      }
      if (toi <= 0) continue;
      lines.set(id, {
        id,
        name: display,
        position,
        toi,
        goals: num(at('goals')) ?? 0,
        assists: num(at('assists')) ?? 0,
        shots: num(at('shotsTotal')) ?? 0,
        blocks: num(at('blockedShots')) ?? 0,
        shots_against: 0,
        saves: 0,
      });
    }
  }
  return [...lines.values()];
}

/**
 * The goalie in net at the start for each team that used more than one: the first play, in game order, naming one of
 * its goalies as a participant. Ice time alone credits a reliever who played longer than a pulled starter.
 */
export function startersFromPlays(plays: unknown, goaliesByTeam: ReadonlyMap<string, ReadonlySet<string>>): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(plays)) return out;
  const ordered = plays
    .map((item, index) => {
      const play = record(item);
      const period = num(record(play?.period)?.number) ?? 99;
      const sequence = num(play?.sequenceNumber) ?? index;
      return { play, period, sequence };
    })
    .filter((item) => item.play !== null)
    .sort((a, b) => a.period - b.period || a.sequence - b.sequence);
  for (const { play } of ordered) {
    for (const entry of Array.isArray(play?.participants) ? play.participants : []) {
      const athlete = record(record(entry)?.athlete);
      const id = athlete?.id === undefined || athlete.id === null ? null : String(athlete.id);
      if (!id) continue;
      for (const [team, goalies] of goaliesByTeam) if (!out.has(team) && goalies.has(id)) out.set(team, id);
    }
    if (out.size === goaliesByTeam.size) break;
  }
  return out;
}

/** A completed game from an ESPN summary, or null when the game is not final or a side is missing. */
export function parseNhlSummary(payload: unknown): NhlBoxGame | null {
  const root = record(payload);
  const header = record(root?.header);
  const competition = record(Array.isArray(header?.competitions) ? header.competitions[0] : null);
  const status = record(competition?.status);
  const type = record(status?.type);
  if (!competition || !(type?.completed === true || type?.state === 'post')) return null;
  const id = typeof competition.id === 'string' ? competition.id : typeof header?.id === 'string' ? header.id : null;
  const date = typeof competition.date === 'string' ? competition.date : null;
  if (!id || !date || Number.isNaN(Date.parse(date))) return null;
  const season = record(header?.season);
  const competitors = Array.isArray(competition.competitors) ? competition.competitors.map(record) : [];
  const box = record(root?.boxscore);
  const teamStats = Array.isArray(box?.teams) ? box.teams.map(record) : [];
  const playerGroups = Array.isArray(box?.players) ? box.players.map(record) : [];
  const side = (homeAway: 'home' | 'away'): NhlTeamBox | null => {
    const competitor = competitors.find((item) => item?.homeAway === homeAway);
    const team = record(competitor?.team);
    const teamId = team?.id === undefined ? null : String(team.id);
    const abbr = typeof team?.abbreviation === 'string' ? team.abbreviation : null;
    const score = num(competitor?.score);
    if (!teamId || !abbr || score === null) return null;
    const stats = teamStats.find((item) => String(record(item?.team)?.id ?? '') === teamId)?.statistics;
    const players = teamLines(playerGroups.find((item) => String(record(item?.team)?.id ?? '') === teamId)?.statistics);
    const skaterShots = players.reduce((sum, line) => sum + line.shots, 0);
    return {
      id: teamId,
      abbr,
      score,
      goals: score,
      shots: teamStat(stats, 'shotsTotal') ?? skaterShots,
      pp_goals: teamStat(stats, 'powerPlayGoals') ?? 0,
      pp_chances: teamStat(stats, 'powerPlayOpportunities') ?? 0,
      players,
    };
  };
  const home = side('home');
  const away = side('away');
  if (!home || !away || home.score === away.score || !home.players.length || !away.players.length) return null;
  const split = new Map<string, Set<string>>();
  for (const team of [home, away]) {
    const goalies = team.players.filter((line) => line.position === 'G').map((line) => line.id);
    if (goalies.length > 1) split.set(team.id, new Set(goalies));
  }
  if (split.size) {
    const starters = startersFromPlays(root?.plays, split);
    for (const team of [home, away]) if (split.has(team.id)) team.starter = starters.get(team.id) ?? null;
  }
  const detail = typeof type?.shortDetail === 'string' ? type.shortDetail : typeof type?.detail === 'string' ? type.detail : '';
  const period = num(status?.period);
  const periods = /SO/i.test(detail) ? 5 : /OT/i.test(detail) ? 4 : period !== null && period >= 3 ? Math.min(5, period) : 3;
  const seasonType = num(season?.type) ?? 2;
  const shootout = seasonType === 2 && periods === 5;
  if (shootout) (home.score > away.score ? home : away).goals -= 1;
  return {
    id,
    start_time: new Date(date).toISOString(),
    season: num(season?.year) ?? new Date(date).getUTCFullYear(),
    season_type: seasonType,
    periods,
    neutral: competition.neutralSite === true,
    home,
    away,
  };
}

function packTeam(team: NhlTeamBox, names: Record<string, string>): CachedTeam {
  const packed: CachedTeam = [
    team.id,
    team.abbr,
    team.score,
    team.goals,
    team.shots,
    team.pp_goals,
    team.pp_chances,
    team.players.map((line): CachedSkater | CachedGoalie => {
      names[line.id] = line.name;
      return line.position === 'G' ? [line.id, 'G', line.toi, line.shots_against, line.saves] : [line.id, line.position, line.toi, line.goals, line.assists, line.shots, line.blocks];
    }),
  ];
  if (team.starter !== undefined) packed.push(team.starter);
  return packed;
}

function unpackTeam(team: CachedTeam, names: Readonly<Record<string, string>>): NhlTeamBox {
  const [id, abbr, score, goals, shots, pp_goals, pp_chances, lines, starter] = team;
  return {
    ...(starter !== undefined ? { starter } : {}),
    id,
    abbr,
    score,
    goals,
    shots,
    pp_goals,
    pp_chances,
    players: lines.map((row): NhlLine => {
      const name = names[row[0]] ?? row[0];
      if (row[1] === 'G') {
        const [lineId, , toi, against, saves] = row as CachedGoalie;
        return { id: lineId, name, position: 'G', toi, goals: 0, assists: 0, shots: 0, blocks: 0, shots_against: against, saves };
      }
      const [lineId, position, toi, g, a, s, blocks] = row as CachedSkater;
      return { id: lineId, name, position, toi, goals: g, assists: a, shots: s, blocks, shots_against: 0, saves: 0 };
    }),
  };
}

/** Adds a game to the cache, recording its players' names. */
export function packGame(game: NhlBoxGame, names: Record<string, string>): NhlCachedGame {
  return { id: game.id, start_time: game.start_time, season_type: game.season_type, periods: game.periods, neutral: game.neutral, home: packTeam(game.home, names), away: packTeam(game.away, names) };
}

export function unpackGame(game: NhlCachedGame, cache: Pick<NhlCache, 'season' | 'names'>): NhlBoxGame {
  const home = unpackTeam(game.home, cache.names);
  const away = unpackTeam(game.away, cache.names);
  // Older cache entries summed skater lines, dropping goals scored by a goalie.
  home.goals = home.score;
  away.goals = away.score;
  if (game.season_type === 2 && game.periods === 5) (home.score > away.score ? home : away).goals -= 1;
  return {
    id: game.id,
    start_time: game.start_time,
    season: cache.season,
    season_type: game.season_type,
    periods: game.periods,
    neutral: game.neutral,
    home,
    away,
  };
}

/** A cache file that does not parse is treated as empty, so the next run rebuilds it. */
export function parseNhlCache(text: string): NhlCache | null {
  try {
    const value = JSON.parse(text) as NhlCache;
    if (value?.schema_version !== 1 || !Number.isInteger(value.season) || !Array.isArray(value.games)) return null;
    if (value.through !== null && (typeof value.through !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.through))) return null;
    if (!value.names || typeof value.names !== 'object' || Array.isArray(value.names)) return null;
    for (const game of value.games) {
      if (typeof game?.id !== 'string' || !Array.isArray(game.home) || !Array.isArray(game.away) || Number.isNaN(Date.parse(game.start_time))) return null;
    }
    return value;
  } catch {
    return null;
  }
}

export function serializeNhlCache(cache: NhlCache): string {
  const games = [...cache.games].sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const used = new Set<string>();
  for (const game of games) for (const team of [game.home, game.away]) for (const row of team[7]) used.add(row[0]);
  const names = Object.fromEntries(Object.entries(cache.names).filter(([id]) => used.has(id)).sort(([a], [b]) => a.localeCompare(b)));
  const nameLines = Object.entries(names).map(([id, name]) => `${JSON.stringify(id)}:${JSON.stringify(name)}`);
  return `{"schema_version":1,"season":${cache.season},"through":${JSON.stringify(cache.through)},"names":{\n${nameLines.join(',\n')}\n},"games":[\n${games.map((game) => JSON.stringify(game)).join(',\n')}\n]}\n`;
}
