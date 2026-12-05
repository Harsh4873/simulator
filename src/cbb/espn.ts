/**
 * ESPN men's college basketball: scoreboard rows, box scores and rosters.
 *
 * Every Division I score feeds the team ratings. Box scores, player projections and the page cover games with at least
 * one team from the five major conferences.
 */

export type CbbStatus = 'scheduled' | 'in_progress' | 'final';

/** ESPN conference ids of the five major conferences. */
export const MAJOR_CONFERENCES: Readonly<Record<string, string>> = {
  '2': 'ACC',
  '4': 'Big East',
  '7': 'Big Ten',
  '8': 'Big 12',
  '23': 'SEC',
};

/** The same conferences as ESPN's groups listing abbreviates them. */
export const MAJOR_GROUP_ABBREVIATIONS: Readonly<Record<string, string>> = {
  acc: 'ACC',
  bige: 'Big East',
  big10: 'Big Ten',
  big12: 'Big 12',
  sec: 'SEC',
};

export interface CbbTeam {
  id: string;
  name: string;
  /** School name without the nickname, such as "Kansas State". */
  short_name: string;
  abbreviation: string;
  score: number | null;
  logo_url: string | null;
  color: string | null;
  alternate_color: string | null;
  record: string | null;
  conference_id: string | null;
  /** AP or coaches poll rank, 1 to 25. */
  rank: number | null;
}

export interface CbbGame {
  id: string;
  start_time: string;
  status: CbbStatus;
  /** ESPN's status name, such as STATUS_POSTPONED. */
  status_name: string;
  venue: string | null;
  neutral_site: boolean;
  conference_game: boolean;
  season_year: number | null;
  season_type: number | null;
  home: CbbTeam;
  away: CbbTeam;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function idOf(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  return typeof value === 'string' && /^\d+$/.test(value.trim()) ? value.trim() : null;
}

function numberOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function colorOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hex = value.trim().replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : null;
}

export function cbbLogoUrl(teamId: string): string {
  return `https://a.espncdn.com/i/teamlogos/ncaa/500/${teamId}.png`;
}

function logoOf(value: unknown, teamId: string): string {
  return typeof value === 'string' && value.startsWith('https://a.espncdn.com/') ? value : cbbLogoUrl(teamId);
}

const RECORD = /^\d{1,2}-\d{1,2}$/;

function recordOf(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const rows = value.map(record).filter((row) => row !== null);
  const total = rows.find((row) => row.type === 'total' || row.name === 'overall') ?? rows[0];
  const summary = typeof total?.summary === 'string' ? total.summary.trim() : '';
  return RECORD.test(summary) ? summary : null;
}

export function statusOf(value: unknown): { status: CbbStatus; name: string } {
  const type = record(record(value)?.type);
  const name = typeof type?.name === 'string' ? type.name : '';
  if (type?.completed === true) return { status: 'final', name };
  if (type?.state === 'in') return { status: 'in_progress', name };
  return { status: 'scheduled', name };
}

function teamOf(value: unknown, status: CbbStatus): { team: CbbTeam; homeAway: 'home' | 'away' } | null {
  const row = record(value);
  const team = record(row?.team);
  const id = idOf(team?.id);
  const name = text(team?.displayName);
  const abbreviation = text(team?.abbreviation);
  const homeAway = row?.homeAway === 'home' || row?.homeAway === 'away' ? row.homeAway : null;
  if (!row || !team || !id || !name || !abbreviation || !homeAway) return null;
  const score = status === 'scheduled' ? null : numberOf(row.score);
  if (status !== 'scheduled' && score === null) return null;
  const rank = numberOf(record(row.curatedRank)?.current);
  return {
    homeAway,
    team: {
      id,
      name,
      short_name: text(team.shortDisplayName) ?? text(team.location) ?? name,
      abbreviation,
      score,
      logo_url: logoOf(team.logo, id),
      color: colorOf(team.color),
      alternate_color: colorOf(team.alternateColor),
      record: recordOf(row.records),
      conference_id: idOf(team.conferenceId),
      rank: rank !== null && rank >= 1 && rank <= 25 ? rank : null,
    },
  };
}

/** Reads a scoreboard's games. Odds and broadcast objects are ignored. */
export function parseCbbScoreboard(payload: unknown): CbbGame[] {
  const events = record(payload)?.events;
  if (!Array.isArray(events)) throw new Error('Invalid college basketball scoreboard');
  const games: CbbGame[] = [];
  for (const event of events) {
    const row = record(event);
    const competition = record(Array.isArray(row?.competitions) ? row.competitions[0] : null);
    const id = idOf(row?.id);
    if (!row || !competition || !id || typeof row.date !== 'string' || Number.isNaN(Date.parse(row.date))) continue;
    const { status, name } = statusOf(competition.status ?? row.status);
    const sides = (Array.isArray(competition.competitors) ? competition.competitors : []).map((item) => teamOf(item, status)).filter((side) => side !== null);
    const home = sides.find((side) => side.homeAway === 'home')?.team;
    const away = sides.find((side) => side.homeAway === 'away')?.team;
    if (!home || !away) continue;
    const season = record(row.season);
    games.push({
      id,
      start_time: new Date(row.date).toISOString(),
      status,
      status_name: name,
      venue: text(record(competition.venue)?.fullName),
      neutral_site: competition.neutralSite === true,
      conference_game: competition.conferenceCompetition === true,
      season_year: numberOf(season?.year),
      season_type: numberOf(season?.type),
      home,
      away,
    });
  }
  return games;
}

/** Team id to the major conference's name, from ESPN's groups listing. Other teams are left out. */
export function parseMajorTeams(payload: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const groups = record(payload)?.groups;
  if (!Array.isArray(groups)) return out;
  const visit = (node: unknown, depth: number) => {
    const row = record(node);
    if (!row || depth > 4) return;
    const abbreviation = typeof row.abbreviation === 'string' ? row.abbreviation.trim().toLowerCase() : '';
    const conference = MAJOR_GROUP_ABBREVIATIONS[abbreviation];
    if (conference && Array.isArray(row.teams)) {
      for (const team of row.teams) {
        const id = idOf(record(team)?.id);
        if (id) out.set(id, conference);
      }
    }
    if (Array.isArray(row.children)) for (const child of row.children) visit(child, depth + 1);
  };
  for (const group of groups) visit(group, 0);
  return out;
}

export type CbbPosition = 'G' | 'F' | 'C';

/** One player's line. Minutes are whole minutes as ESPN lists them. */
export interface CbbLine {
  id: string;
  name: string;
  position: CbbPosition;
  starter: boolean;
  min: number;
  pts: number;
  fgm: number;
  fga: number;
  tpm: number;
  tpa: number;
  ftm: number;
  fta: number;
  oreb: number;
  dreb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  pf: number;
}

export interface CbbTeamBox {
  id: string;
  abbr: string;
  points: number;
  players: CbbLine[];
}

export interface CbbBoxGame {
  id: string;
  start_time: string;
  season: number;
  season_type: number;
  neutral: boolean;
  home: CbbTeamBox;
  away: CbbTeamBox;
}

export function positionOf(value: unknown): CbbPosition {
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (raw.startsWith('C')) return 'C';
  if (raw.startsWith('F')) return 'F';
  return 'G';
}

const KEY_COLUMNS: Readonly<Record<string, readonly (keyof CbbLine)[]>> = {
  minutes: ['min'],
  points: ['pts'],
  'fieldGoalsMade-fieldGoalsAttempted': ['fgm', 'fga'],
  'threePointFieldGoalsMade-threePointFieldGoalsAttempted': ['tpm', 'tpa'],
  'freeThrowsMade-freeThrowsAttempted': ['ftm', 'fta'],
  offensiveRebounds: ['oreb'],
  defensiveRebounds: ['dreb'],
  assists: ['ast'],
  steals: ['stl'],
  blocks: ['blk'],
  turnovers: ['tov'],
  fouls: ['pf'],
};

const REQUIRED = ['minutes', 'points', 'fieldGoalsMade-fieldGoalsAttempted', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'freeThrowsMade-freeThrowsAttempted', 'assists'];

function count(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  if (!/^\d{1,3}$/.test(raw)) return null;
  return Number(raw);
}

function linesOf(side: Record<string, unknown>): CbbLine[] | null {
  const table = record(Array.isArray(side.statistics) ? side.statistics[0] : null);
  const keys = Array.isArray(table?.keys) ? table.keys.map((key) => (typeof key === 'string' ? key : '')) : [];
  if (!table || !REQUIRED.every((key) => keys.includes(key))) return null;
  const lines: CbbLine[] = [];
  for (const entry of Array.isArray(table.athletes) ? table.athletes : []) {
    const row = record(entry);
    const athlete = record(row?.athlete);
    const id = idOf(athlete?.id);
    const name = text(athlete?.displayName);
    const stats = Array.isArray(row?.stats) ? row.stats : [];
    if (!row || !id || !name || row.didNotPlay === true || stats.length !== keys.length) continue;
    const line: CbbLine = {
      id,
      name,
      position: positionOf(record(athlete?.position)?.abbreviation),
      starter: row.starter === true,
      min: 0, pts: 0, fgm: 0, fga: 0, tpm: 0, tpa: 0, ftm: 0, fta: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, pf: 0,
    };
    let valid = true;
    keys.forEach((key, index) => {
      const columns = KEY_COLUMNS[key];
      if (!columns?.length) return;
      const raw = stats[index];
      const parts = columns.length === 2 ? String(raw ?? '').split('-') : [raw];
      columns.forEach((column, part) => {
        const value = count(parts[part]);
        if (value === null) valid = false;
        else (line[column] as number) = value;
      });
    });
    // A player with no minutes did not take the floor.
    if (valid && line.min > 0) lines.push(line);
  }
  return lines;
}

/** A finished game's box score, or null when the summary is not a complete final. */
export function parseCbbSummary(payload: unknown): CbbBoxGame | null {
  const root = record(payload);
  const header = record(root?.header);
  const competition = record(Array.isArray(header?.competitions) ? header.competitions[0] : null);
  const id = idOf(header?.id);
  if (!root || !header || !competition || !id) return null;
  if (statusOf(competition.status).status !== 'final') return null;
  const date = typeof competition.date === 'string' ? competition.date : null;
  if (!date || Number.isNaN(Date.parse(date))) return null;
  const season = record(header.season);
  const competitors = Array.isArray(competition.competitors) ? competition.competitors.map(record) : [];
  const box = record(root.boxscore);
  const sides = Array.isArray(box?.players) ? box.players.map(record) : [];
  const teamBox = (homeAway: 'home' | 'away'): CbbTeamBox | null => {
    const competitor = competitors.find((row) => row?.homeAway === homeAway);
    const team = record(competitor?.team);
    const teamId = idOf(team?.id);
    const points = numberOf(competitor?.score);
    const abbr = text(team?.abbreviation);
    if (!teamId || points === null || !abbr) return null;
    const side = sides.find((row) => idOf(record(row?.team)?.id) === teamId);
    const players = side ? linesOf(side) : null;
    if (!players || players.length < 5) return null;
    return { id: teamId, abbr, points, players };
  };
  const home = teamBox('home');
  const away = teamBox('away');
  if (!home || !away) return null;
  return {
    id,
    start_time: new Date(date).toISOString(),
    season: numberOf(season?.year) ?? 0,
    season_type: numberOf(season?.type) ?? 2,
    neutral: competition.neutralSite === true,
    home,
    away,
  };
}

export interface CbbRosterPlayer {
  id: string;
  name: string;
  position: CbbPosition;
  /** ESPN's listed injury status, such as Out or Day-To-Day. Usually empty for college players. */
  injury: string | null;
}

/** The roster as ESPN lists it now. */
export function parseCbbRoster(payload: unknown): CbbRosterPlayer[] {
  const athletes = record(payload)?.athletes;
  if (!Array.isArray(athletes)) throw new Error('Invalid college basketball roster');
  const out: CbbRosterPlayer[] = [];
  for (const item of athletes) {
    const row = record(item);
    const id = idOf(row?.id);
    const name = text(row?.displayName) ?? text(row?.fullName);
    if (!row || !id || !name) continue;
    const injuries = Array.isArray(row.injuries) ? row.injuries.map(record) : [];
    const injury = text(injuries[0]?.status) ?? text(record(injuries[0]?.type)?.description) ?? null;
    out.push({ id, name, position: positionOf(record(row.position)?.abbreviation), injury });
  }
  return out;
}
