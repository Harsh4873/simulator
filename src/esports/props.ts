import { chicagoDate, shiftChicagoDate } from '../date.ts';
import { whole } from '../format.ts';
import { CS2_STATS, DOTA_STATS, LOL_STATS, MIN_GAMES } from './config.ts';

export const ESPORTS_MODEL_NAME = 'esports-player-projections-v2';
/** Files published before the opponent adjustment, and before projections, carry these names and still parse. */
export const PREVIOUS_ESPORTS_MODEL_NAME = 'esports-player-projections-v1';
export const LEGACY_ESPORTS_MODEL_NAME = 'esports-player-means-v1';

export const ESPORTS_MODEL_NOTE =
  `Each projection starts from that player's own rate in his earlier games, newest weighted most and pulled toward the field when he has few. It then moves with the opponent: each team is rated from its earlier results, and a player's count rises or falls with how his side is expected to do against this opponent compared with how it usually did. CS2 is per map, per round times the rounds that matchup is expected to run, with maps 1 and 2 together for a best of three. Dota 2 and League of Legends are per game. The displayed game is never part of its own projection. Ranges are calibrated on the same players' earlier games so 8 in 10 results land inside. No posted line or price is used.`;

export type EsportsStat = (typeof DOTA_STATS)[number] | (typeof LOL_STATS)[number] | (typeof CS2_STATS)[number];

export interface EsportsProp {
  stat: EsportsStat;
  /** Unrounded mean. Null when fewer than MIN_GAMES earlier values are present. */
  mean: number | null;
  /** The player's value in this game once it is played, on the same scale as the mean (per map for CS2). */
  actual?: number | null;
  /** Calibrated projection: CS2 over maps 1-2, Dota 2 and League of Legends for this game. */
  projection?: EsportsProjection | null;
  /** His last earlier values on the projection's scale (CS2 per map), oldest first. Older files omit it. */
  recent?: number[];
}

export interface EsportsBand {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
}

export interface EsportsProjection extends EsportsBand {
  /** CS2 per map (older files: over maps 1-2); Dota 2 and League of Legends per game. */
  scope: 'map' | 'maps12' | 'game';
  /** CS2 best of three or five: maps 1 and 2 together. */
  maps12?: EsportsBand;
  /** Variance over mean of the calibrated count. Older files omit it and the title's check supplies it. */
  dispersion?: number;
}

/** How a stat's projection did on the same players' earlier games. */
export interface EsportsCheck {
  title: 'Dota 2' | 'League of Legends' | 'CS2';
  stat: EsportsStat;
  rows: number;
  coverage: number;
  mae: number;
  dispersion: number;
  bias: number;
  /** Error of the player's plain ten-game average on the same games. Older files omit it. */
  baseline_mae?: number;
  /** Whether the opponent adjustment beat the rate alone on earlier games and so was used. */
  opponent?: boolean;
}

export interface EsportsPlayer {
  name: string;
  team: string;
  props: EsportsProp[];
}

export type EsportsStatus = 'upcoming' | 'live' | 'finished';

export interface EsportsMatch {
  id: string;
  start_time: string;
  teams: [string, string];
  competition: string | null;
  players: EsportsPlayer[];
  /** Older files omit the result fields. */
  status?: EsportsStatus;
  /** One of `teams` once the match is decided. */
  winner?: string | null;
  /** Maps won by each of `teams` (CS2 series). Null for a single game. */
  score?: [number, number] | null;
  /** Best of 1, 3 or 5, when the feed says. */
  best_of?: number;
  /** Each team's rating from results before the match, in `teams` order, when both are rated. */
  ratings?: [number, number];
}

export interface EsportsTitle {
  title: 'Dota 2' | 'League of Legends' | 'CS2';
  source: string;
  matches: EsportsMatch[];
}

export interface EsportsModel {
  name: typeof ESPORTS_MODEL_NAME | typeof PREVIOUS_ESPORTS_MODEL_NAME | typeof LEGACY_ESPORTS_MODEL_NAME;
  fitted: boolean;
  note: string;
  checks?: EsportsCheck[];
}

export interface EsportsDocument {
  sport: 'esports';
  generated_at: string;
  timezone: 'America/Chicago';
  dates: [string, string];
  model: EsportsModel;
  titles: EsportsTitle[];
}

export interface CountRow {
  id: string;
  start: number;
  value: number | null;
}

export interface SeriesRow {
  id: string;
  start: number;
  total: number | null;
  maps: number;
}

const STATS = new Set<string>([...DOTA_STATS, ...LOL_STATS, ...CS2_STATS]);
const TITLES = new Set<EsportsTitle['title']>(['Dota 2', 'League of Legends', 'CS2']);
const BANNED_KEY = /^(odds|spread|moneyline|price|line|away_win|home_win)$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;


function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function banned(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (BANNED_KEY.test(key) || banned(child, depth + 1)) return true;
  }
  return false;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Present numbers only. A missing value is left out, and fewer than MIN_GAMES present values is null. */
export function meanOf(values: readonly (number | null | undefined)[]): number | null {
  const kept: number[] = [];
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) kept.push(value);
  }
  if (kept.length < MIN_GAMES) return null;
  return kept.reduce((sum, value) => sum + value, 0) / kept.length;
}

/** Arithmetic mean of earlier rows. The displayed id is excluded, and a row that is not earlier is excluded. */
export function earlierMean(rows: readonly CountRow[], currentId: string, currentStart: number): number | null {
  const values: (number | null)[] = [];
  for (const row of rows) {
    if (row.id === currentId || !(row.start < currentStart)) continue;
    values.push(row.value);
  }
  return meanOf(values);
}

/**
 * Mean of per-map series values. Each earlier series contributes its total divided by its map count.
 * A series with no maps, or a missing total, is left out. The displayed series is excluded.
 */
export function cs2PerMapMean(rows: readonly SeriesRow[], currentId: string, currentStart: number): number | null {
  const values: number[] = [];
  for (const row of rows) {
    if (row.id === currentId || !(row.start < currentStart)) continue;
    if (row.maps < 1 || typeof row.total !== 'number' || !Number.isFinite(row.total)) continue;
    values.push(row.total / row.maps);
  }
  return meanOf(values);
}

/** Cargo counts are strings. An empty string is missing. "0" is zero. */
export function cargoCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** One decimal, the same rendering the NBA forecast tile uses. Null is the words "not fitted" and no digit. */
export function formatStat(mean: number | null): string {
  if (mean === null || !Number.isFinite(mean)) return 'not fitted';
  return whole(mean);
}

function anyMean(titles: readonly EsportsTitle[]): boolean {
  for (const title of titles) {
    for (const match of title.matches) {
      for (const player of match.players) {
        for (const prop of player.props) {
          if (prop.mean !== null) return true;
        }
      }
    }
  }
  return false;
}

export function esportsDocument(titles: readonly EsportsTitle[], now: Date, checks: readonly EsportsCheck[] = []): EsportsDocument {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  return {
    sport: 'esports',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    model: {
      name: ESPORTS_MODEL_NAME,
      fitted: anyMean(titles),
      note: ESPORTS_MODEL_NOTE,
      ...(checks.length ? { checks: checks.map((check) => ({ ...check })) } : {}),
    },
    titles: titles.map((title) => ({
      title: title.title,
      source: title.source,
      matches: title.matches.map((match) => ({
        id: match.id,
        start_time: match.start_time,
        teams: [match.teams[0], match.teams[1]],
        competition: match.competition,
        ...(match.status ? { status: match.status } : {}),
        ...(match.winner !== undefined ? { winner: match.winner } : {}),
        ...(match.score !== undefined ? { score: match.score } : {}),
        ...(match.best_of !== undefined ? { best_of: match.best_of } : {}),
        ...(match.ratings ? { ratings: [match.ratings[0], match.ratings[1]] as [number, number] } : {}),
        players: match.players.map((player) => ({
          name: player.name,
          team: player.team,
          props: player.props.map((prop) => ({
            stat: prop.stat,
            mean: prop.mean,
            ...(prop.actual !== undefined ? { actual: prop.actual } : {}),
            ...(prop.projection !== undefined ? { projection: prop.projection } : {}),
            ...(prop.recent ? { recent: [...prop.recent] } : {}),
          })),
        })),
      })),
    })),
  };
}

function propOf(value: unknown): EsportsProp | null {
  const row = record(value);
  if (!row) return null;
  const stat = text(row.stat);
  if (!stat || !STATS.has(stat)) return null;
  if (row.mean !== null && finite(row.mean) === null) return null;
  const prop: EsportsProp = { stat: stat as EsportsStat, mean: row.mean === null ? null : finite(row.mean) };
  if (row.actual !== undefined) {
    if (row.actual !== null && (finite(row.actual) === null || (row.actual as number) < 0)) return null;
    prop.actual = row.actual === null ? null : finite(row.actual);
  }
  if (row.projection !== undefined) {
    const projection = projectionOf(row.projection);
    if (projection === undefined) return null;
    prop.projection = projection;
  }
  if (row.recent !== undefined) {
    if (!Array.isArray(row.recent) || row.recent.length > 20 || !row.recent.every((value) => finite(value) !== null && (value as number) >= 0)) return null;
    prop.recent = row.recent as number[];
  }
  return prop;
}

function bandOf(row: Record<string, unknown>): EsportsBand | undefined {
  const mean = finite(row.mean);
  const p10 = finite(row.p10);
  const p50 = finite(row.p50);
  const p90 = finite(row.p90);
  if (mean === null || p10 === null || p50 === null || p90 === null || p10 < 0 || !(p10 <= p50 && p50 <= p90)) return undefined;
  return { mean, p10, p50, p90 };
}

function projectionOf(value: unknown): EsportsProjection | null | undefined {
  if (value === null) return null;
  const row = record(value);
  if (!row || (row.scope !== 'map' && row.scope !== 'maps12' && row.scope !== 'game')) return undefined;
  const band = bandOf(row);
  if (!band) return undefined;
  let dispersion: { dispersion?: number } = {};
  if (row.dispersion !== undefined) {
    const value = finite(row.dispersion);
    if (value === null || value < 1 || value > 50) return undefined;
    dispersion = { dispersion: value };
  }
  if (row.maps12 === undefined) return { scope: row.scope, ...band, ...dispersion };
  const pair = record(row.maps12);
  const maps12 = pair && row.scope === 'map' ? bandOf(pair) : undefined;
  if (!maps12) return undefined;
  return { scope: row.scope, ...band, maps12, ...dispersion };
}

function checkOf(value: unknown): EsportsCheck | null {
  const row = record(value);
  if (!row || typeof row.title !== 'string' || !TITLES.has(row.title as EsportsTitle['title']) || typeof row.stat !== 'string' || !STATS.has(row.stat)) return null;
  const numbers = [row.rows, row.coverage, row.mae, row.dispersion, row.bias];
  if (!numbers.every((item) => finite(item) !== null) || !Number.isInteger(row.rows) || (row.coverage as number) < 0 || (row.coverage as number) > 1) return null;
  if (row.baseline_mae !== undefined && (finite(row.baseline_mae) === null || (row.baseline_mae as number) < 0)) return null;
  if (row.opponent !== undefined && typeof row.opponent !== 'boolean') return null;
  return {
    title: row.title as EsportsCheck['title'],
    stat: row.stat as EsportsStat,
    rows: row.rows as number,
    coverage: row.coverage as number,
    mae: row.mae as number,
    dispersion: row.dispersion as number,
    bias: row.bias as number,
    ...(row.baseline_mae !== undefined ? { baseline_mae: row.baseline_mae as number } : {}),
    ...(row.opponent !== undefined ? { opponent: row.opponent as boolean } : {}),
  };
}

const STATUSES = new Set<EsportsStatus>(['upcoming', 'live', 'finished']);

/** Result fields are optional. When present they must name a team in the match and count maps as whole numbers. */
function resultOf(row: Record<string, unknown>, teams: [string, string]): Pick<EsportsMatch, 'status' | 'winner' | 'score'> | null {
  const out: Pick<EsportsMatch, 'status' | 'winner' | 'score'> = {};
  if (row.status !== undefined) {
    if (typeof row.status !== 'string' || !STATUSES.has(row.status as EsportsStatus)) return null;
    out.status = row.status as EsportsStatus;
  }
  if (row.winner !== undefined) {
    if (row.winner !== null && (typeof row.winner !== 'string' || !teams.includes(row.winner))) return null;
    out.winner = row.winner;
  }
  if (row.score !== undefined) {
    if (row.score !== null) {
      const score = row.score;
      if (!Array.isArray(score) || score.length !== 2 || !score.every((value) => Number.isInteger(value) && value >= 0 && value <= 9)) return null;
      out.score = [score[0] as number, score[1] as number];
    } else out.score = null;
  }
  return out;
}

function playerOf(value: unknown): EsportsPlayer | null {
  const row = record(value);
  if (!row || !Array.isArray(row.props) || row.props.length === 0) return null;
  const name = text(row.name);
  const team = text(row.team);
  if (!name || !team) return null;
  const props: EsportsProp[] = [];
  for (const item of row.props) {
    const prop = propOf(item);
    if (!prop) return null;
    props.push(prop);
  }
  return { name, team, props };
}

function matchOf(value: unknown): EsportsMatch | null {
  const row = record(value);
  if (!row || !Array.isArray(row.players) || row.players.length === 0) return null;
  const id = text(row.id);
  const start = text(row.start_time);
  if (!id || !start || Number.isNaN(Date.parse(start))) return null;
  if (!Array.isArray(row.teams) || row.teams.length !== 2) return null;
  const left = text(row.teams[0]);
  const right = text(row.teams[1]);
  if (!left || !right) return null;
  if (!('competition' in row)) return null;
  const competition = row.competition === null ? null : text(row.competition);
  if (row.competition !== null && competition === null) return null;
  const players: EsportsPlayer[] = [];
  for (const item of row.players) {
    const player = playerOf(item);
    if (!player) return null;
    players.push(player);
  }
  const result = resultOf(row, [left, right]);
  if (!result) return null;
  if (row.best_of !== undefined && !(Number.isInteger(row.best_of) && (row.best_of as number) >= 1 && (row.best_of as number) <= 7)) return null;
  const bestOf = row.best_of === undefined ? {} : { best_of: row.best_of as number };
  let ratings: { ratings?: [number, number] } = {};
  if (row.ratings !== undefined) {
    const pair = row.ratings;
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((value) => finite(value) !== null && (value as number) > 0 && (value as number) < 5000)) return null;
    ratings = { ratings: [pair[0] as number, pair[1] as number] };
  }
  return { id, start_time: new Date(start).toISOString(), teams: [left, right], competition, ...result, ...bestOf, ...ratings, players };
}

function titleOf(value: unknown): EsportsTitle | null {
  const row = record(value);
  if (!row || typeof row.title !== 'string' || !TITLES.has(row.title as EsportsTitle['title'])) return null;
  const source = text(row.source);
  if (!source || !Array.isArray(row.matches) || row.matches.length === 0) return null;
  const matches: EsportsMatch[] = [];
  for (const item of row.matches) {
    const match = matchOf(item);
    if (!match) return null;
    matches.push(match);
  }
  return { title: row.title as EsportsTitle['title'], source, matches };
}

function modelOf(value: unknown): EsportsModel | null {
  const row = record(value);
  if (!row || (row.fitted !== true && row.fitted !== false)) return null;
  if (row.name !== ESPORTS_MODEL_NAME && row.name !== PREVIOUS_ESPORTS_MODEL_NAME && row.name !== LEGACY_ESPORTS_MODEL_NAME) return null;
  const note = text(row.note);
  if (!note) return null;
  const fitted = row.fitted === true;
  if (row.checks === undefined) return { name: row.name, fitted, note };
  if (!Array.isArray(row.checks)) return null;
  const checks: EsportsCheck[] = [];
  for (const item of row.checks) {
    const check = checkOf(item);
    if (!check) return null;
    checks.push(check);
  }
  return { name: row.name, fitted, note, checks };
}

/** Rejects a file that carries a price, a line, or a win chance, or that is not a player-mean document. */
export function parseEsportsDocument(raw: string): EsportsDocument | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (banned(value)) return null;
  const row = record(value);
  if (!row || row.sport !== 'esports' || row.timezone !== 'America/Chicago') return null;
  const generated = text(row.generated_at);
  if (!generated || Number.isNaN(Date.parse(generated))) return null;
  if (!Array.isArray(row.dates) || row.dates.length !== 2) return null;
  const [first, second] = row.dates;
  if (typeof first !== 'string' || typeof second !== 'string' || !DAY.test(first) || !DAY.test(second)) return null;
  const model = modelOf(row.model);
  if (!model || !Array.isArray(row.titles) || row.titles.length === 0) return null;
  const titles: EsportsTitle[] = [];
  for (const item of row.titles) {
    const title = titleOf(item);
    if (!title) return null;
    titles.push(title);
  }
  return {
    sport: 'esports',
    generated_at: new Date(generated).toISOString(),
    timezone: 'America/Chicago',
    dates: [first, second],
    model,
    titles,
  };
}

/** Upcoming, live or final. Files from before the status field show nothing extra. */
export function resultText(match: Pick<EsportsMatch, 'status'>): string | null {
  if (!match.status) return null;
  return match.status === 'upcoming' ? 'Upcoming' : match.status === 'live' ? 'Live' : 'Final';
}

export { renderEsportsGames as renderEsports } from './view.ts';
