import type { CbbBoxGame, CbbLine, CbbPosition, CbbTeamBox } from './espn.ts';

/** A final score from the Division I scoreboard. Every one of them feeds the team ratings. */
export interface CbbResult {
  id: string;
  start_time: string;
  home: string;
  away: string;
  home_score: number;
  away_score: number;
  neutral: boolean;
}

export interface CbbTeamInfo {
  abbr: string;
  name: string;
  /** ESPN conference id; null for a team the scoreboard lists without one (non-Division I opponents). */
  conf: string | null;
}

/**
 * Off the site: season scores, the major-conference box scores, and the days already read in full. A run reads only
 * the days and box scores it does not hold yet.
 */
export interface CbbCache {
  schema_version: 1;
  season: number;
  /** Chicago dates whose scoreboard was read after every game on it ended. */
  days: string[];
  teams: Record<string, CbbTeamInfo>;
  results: CbbResult[];
  games: CbbBoxGame[];
}

type PackedLine = [string, string, CbbPosition, 0 | 1, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
type PackedSide = [string, string, number, PackedLine[]];
type PackedGame = [string, string, number, number, 0 | 1, PackedSide, PackedSide];
type PackedResult = [string, string, string, string, number, number, 0 | 1];

const LINE_STATS = ['min', 'pts', 'fgm', 'fga', 'tpm', 'tpa', 'ftm', 'fta', 'oreb', 'dreb', 'ast', 'stl', 'blk', 'tov', 'pf'] as const;

function packSide(side: CbbTeamBox): PackedSide {
  return [
    side.id,
    side.abbr,
    side.points,
    side.players.map((line) => [line.id, line.name, line.position, line.starter ? 1 : 0, ...LINE_STATS.map((stat) => line[stat])] as PackedLine),
  ];
}

function unpackSide(side: PackedSide): CbbTeamBox {
  return {
    id: side[0],
    abbr: side[1],
    points: side[2],
    players: side[3].map((row) => {
      const line = { id: row[0], name: row[1], position: row[2], starter: row[3] === 1 } as CbbLine;
      LINE_STATS.forEach((stat, index) => {
        line[stat] = row[4 + index] as number;
      });
      return line;
    }),
  };
}

export function packGame(game: CbbBoxGame): PackedGame {
  return [game.id, game.start_time, game.season, game.season_type, game.neutral ? 1 : 0, packSide(game.home), packSide(game.away)];
}

export function unpackGame(row: PackedGame): CbbBoxGame {
  return { id: row[0], start_time: row[1], season: row[2], season_type: row[3], neutral: row[4] === 1, home: unpackSide(row[5]), away: unpackSide(row[6]) };
}

function packResult(result: CbbResult): PackedResult {
  return [result.id, result.start_time, result.home, result.away, result.home_score, result.away_score, result.neutral ? 1 : 0];
}

function unpackResult(row: PackedResult): CbbResult {
  return { id: row[0], start_time: row[1], home: row[2], away: row[3], home_score: row[4], away_score: row[5], neutral: row[6] === 1 };
}

/** One game or result per line, so a run's change reads as added lines. */
export function serializeCbbCache(cache: CbbCache): string {
  const results = [...cache.results].sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const games = [...cache.games].sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const teams = Object.keys(cache.teams).sort((a, b) => Number(a) - Number(b));
  return [
    `{"schema_version":1,"season":${cache.season},"days":${JSON.stringify([...new Set(cache.days)].sort())},"teams":{`,
    teams.map((id) => `${JSON.stringify(id)}:${JSON.stringify(cache.teams[id])}`).join(',\n'),
    '},"results":[',
    results.map((result) => JSON.stringify(packResult(result))).join(',\n'),
    '],"games":[',
    games.map((game) => JSON.stringify(packGame(game))).join(',\n'),
    ']}',
    '',
  ].join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseCbbCache(text: string): CbbCache | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.schema_version !== 1 || typeof raw.season !== 'number' || !Array.isArray(raw.days) || !isRecord(raw.teams)) return null;
  if (!Array.isArray(raw.results) || !Array.isArray(raw.games)) return null;
  try {
    const teams: Record<string, CbbTeamInfo> = {};
    for (const [id, info] of Object.entries(raw.teams)) {
      if (!isRecord(info) || typeof info.abbr !== 'string' || typeof info.name !== 'string') return null;
      teams[id] = { abbr: info.abbr, name: info.name, conf: typeof info.conf === 'string' ? info.conf : null };
    }
    return {
      schema_version: 1,
      season: raw.season,
      days: raw.days.filter((day): day is string => typeof day === 'string'),
      teams,
      results: (raw.results as PackedResult[]).map(unpackResult),
      games: (raw.games as PackedGame[]).map(unpackGame),
    };
  } catch {
    return null;
  }
}
