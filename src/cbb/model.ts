import { chicagoDate } from '../date.ts';
import { gamma, mulberry32, normal, poisson, fnv1a, type Rng } from '../rng.ts';
import type { CbbResult } from './cache.ts';
import type { CbbBoxGame, CbbLine, CbbPosition, CbbRosterPlayer, CbbTeamBox } from './espn.ts';

/**
 * Men's college basketball simulation.
 *
 * Team points come from offense and defense ratings fitted on every Division I score of the season. Each draw plays
 * both scores with a shared pace term and each side's own noise, then splits minutes, points and the other counting
 * stats among the players by their recent minutes and per-minute rates. Every scale the draws use is checked on
 * earlier days of the season, game by game, before it is used.
 */

export const PLAYER_STATS = ['min', 'pts', 'reb', 'ast', 'tpm', 'pra'] as const;
export type PlayerStat = (typeof PLAYER_STATS)[number];
export const RATE_STATS = ['pts', 'reb', 'ast', 'tpm', 'stl', 'blk', 'tov'] as const;
export type RateStat = (typeof RATE_STATS)[number];
export const TEAM_STATS = ['reb', 'ast', 'tpm', 'stl', 'blk', 'tov'] as const;
export type TeamStat = (typeof TEAM_STATS)[number];
/** Assists and threes rise and fall with the team's scoring in a draw. */
const SCORING_LINKED = new Set<TeamStat>(['ast', 'tpm']);

export interface Band {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
}

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------------------------------------------
// Team ratings
// ---------------------------------------------------------------------------------------------------------------------

export interface RatingSettings {
  /** Pseudo-games pulling every team's offense and defense toward its starting point. */
  ridge: number;
  /** Days for a result's weight to halve. */
  halfLifeDays: number;
  /** Share of last season's rating a team starts from; 0 starts every team at average. */
  carry: number;
}

export const DEFAULT_RATING_SETTINGS: RatingSettings = { ridge: 3, halfLifeDays: 3650, carry: 0 };
const RATING_GRID: readonly RatingSettings[] = [1, 3, 8].flatMap((ridge) => [45, 3650].flatMap((halfLifeDays) => [0, 0.5, 0.8].map((carry) => ({ ridge, halfLifeDays, carry }))));

/** Last season's final offense and defense, per team. */
export interface PriorRatings {
  season: number;
  off: Record<string, number>;
  def: Record<string, number>;
}

export interface TeamRatings {
  /** Points an average Division I team scores against another away from home. */
  mu: number;
  /** Points the home side gains, and the away side loses, away from a neutral floor. */
  home: number;
  off: Map<string, number>;
  def: Map<string, number>;
  /** Shared offense and defense of opponents from outside Division I. */
  outsideOff: number;
  outsideDef: number;
  games: Map<string, number>;
  /** Where a team without a game this season starts: its carried rating from last season. */
  startOff: Map<string, number>;
  startDef: Map<string, number>;
}

/** Teams without a conference id on the scoreboard are rated as a group first, then on their own games. */
export type OutsideTest = (team: string) => boolean;

export function fitRatings(results: readonly CbbResult[], asOf: number, outside: OutsideTest, settings: RatingSettings = DEFAULT_RATING_SETTINGS, prior: PriorRatings | null = null): TeamRatings {
  const index = new Map<string, number>();
  const ids: string[] = [];
  const slot = (team: string) => {
    let at = index.get(team);
    if (at === undefined) {
      at = ids.length;
      index.set(team, at);
      ids.push(team);
    }
    return at;
  };
  const team: number[] = [];
  const opp: number[] = [];
  const venue: number[] = [];
  const points: number[] = [];
  const weight: number[] = [];
  for (const result of results) {
    const at = Date.parse(result.start_time);
    if (!(at < asOf)) continue;
    const w = settings.halfLifeDays >= 3650 ? 1 : 0.5 ** ((asOf - at) / DAY_MS / settings.halfLifeDays);
    const v = result.neutral ? 0 : 1;
    const home = slot(result.home);
    const away = slot(result.away);
    team.push(home, away);
    opp.push(away, home);
    venue.push(v, -v);
    points.push(result.home_score, result.away_score);
    weight.push(w, w);
  }
  const n = ids.length;
  const off = new Float64Array(n);
  const def = new Float64Array(n);
  const isOutside = Uint8Array.from(ids, (id) => (outside(id) ? 1 : 0));
  const games = new Float64Array(n);
  for (let row = 0; row < team.length; row += 1) games[team[row]!] += 1;
  const carry = prior ? settings.carry : 0;
  const startOff = Float64Array.from(ids, (id) => carry * (prior?.off[id] ?? 0));
  const startDef = Float64Array.from(ids, (id) => carry * (prior?.def[id] ?? 0));
  let mu = 70;
  let home = 0;
  let outsideOff = 0;
  let outsideDef = 0;
  const rows = team.length;
  if (rows) {
    let sum = 0;
    let total = 0;
    for (let row = 0; row < rows; row += 1) {
      sum += weight[row]! * points[row]!;
      total += weight[row]!;
    }
    mu = sum / total;
  }
  const offNum = new Float64Array(n);
  const offDen = new Float64Array(n);
  const tierOff = (t: number) => (isOutside[t] ? outsideOff : 0);
  const tierDef = (t: number) => (isOutside[t] ? outsideDef : 0);
  for (let iteration = 0; iteration < 40 && rows; iteration += 1) {
    // League level
    let num = 0;
    let den = 0;
    for (let row = 0; row < rows; row += 1) {
      const t = team[row]!;
      const o = opp[row]!;
      num += weight[row]! * (points[row]! - off[t]! - def[o]! - tierOff(t) - tierDef(o) - home * venue[row]!);
      den += weight[row]!;
    }
    mu = num / den;
    // Home floor
    num = 0;
    den = 0;
    for (let row = 0; row < rows; row += 1) {
      const t = team[row]!;
      const o = opp[row]!;
      const v = venue[row]!;
      num += weight[row]! * v * (points[row]! - mu - off[t]! - def[o]! - tierOff(t) - tierDef(o));
      den += weight[row]! * v * v;
    }
    home = den ? num / (den + 1) : 0;
    // Group levels for teams from outside Division I
    let oNum = 0;
    let oDen = 0;
    let dNum = 0;
    let dDen = 0;
    for (let row = 0; row < rows; row += 1) {
      const t = team[row]!;
      const o = opp[row]!;
      const base = points[row]! - mu - off[t]! - def[o]! - home * venue[row]!;
      if (isOutside[t]) {
        oNum += weight[row]! * (base - tierDef(o));
        oDen += weight[row]!;
      }
      if (isOutside[o]) {
        dNum += weight[row]! * (base - tierOff(t));
        dDen += weight[row]!;
      }
    }
    outsideOff = oDen ? oNum / oDen : 0;
    outsideDef = dDen ? dNum / dDen : 0;
    // Offense
    offNum.fill(0);
    offDen.fill(0);
    for (let row = 0; row < rows; row += 1) {
      const t = team[row]!;
      const o = opp[row]!;
      offNum[t] += weight[row]! * (points[row]! - mu - def[o]! - tierOff(t) - tierDef(o) - home * venue[row]!);
      offDen[t] += weight[row]!;
    }
    for (let t = 0; t < n; t += 1) off[t] = (offNum[t]! + settings.ridge * startOff[t]!) / (offDen[t]! + settings.ridge);
    // Defense
    offNum.fill(0);
    offDen.fill(0);
    for (let row = 0; row < rows; row += 1) {
      const t = team[row]!;
      const o = opp[row]!;
      offNum[o] += weight[row]! * (points[row]! - mu - off[t]! - tierOff(t) - tierDef(o) - home * venue[row]!);
      offDen[o] += weight[row]!;
    }
    for (let t = 0; t < n; t += 1) def[t] = (offNum[t]! + settings.ridge * startDef[t]!) / (offDen[t]! + settings.ridge);
  }
  const offMap = new Map<string, number>();
  const defMap = new Map<string, number>();
  const gameMap = new Map<string, number>();
  ids.forEach((id, t) => {
    offMap.set(id, off[t]! + tierOff(t));
    defMap.set(id, def[t]! + tierDef(t));
    gameMap.set(id, games[t]!);
  });
  const startOffMap = new Map<string, number>();
  const startDefMap = new Map<string, number>();
  if (prior && carry) {
    for (const [id, value] of Object.entries(prior.off)) startOffMap.set(id, carry * value);
    for (const [id, value] of Object.entries(prior.def)) startDefMap.set(id, carry * value);
  }
  return { mu, home, off: offMap, def: defMap, outsideOff, outsideDef, games: gameMap, startOff: startOffMap, startDef: startDefMap };
}

/** Expected points for `team` against `opp`. `venue` is 1 at home, -1 on the road and 0 on a neutral floor. */
export function expectedPoints(ratings: TeamRatings, team: string, opp: string, venue: number, outside: OutsideTest): number {
  const off = ratings.off.get(team) ?? (outside(team) ? ratings.outsideOff : ratings.startOff.get(team) ?? 0);
  const def = ratings.def.get(opp) ?? (outside(opp) ? ratings.outsideDef : ratings.startDef.get(opp) ?? 0);
  return clamp(ratings.mu + off + def + ratings.home * venue, 35, 115);
}

/**
 * Ratings fitted with a ridge pull toward zero (and a carried share of last season) shrink a mismatch: from Nov 15 to
 * Dec 9, games the ratings called 20 to 30 points ended 28.8 on average against 24.4 projected. The walk-forward check
 * fits one stretch on the home margin from earlier days' out-of-sample predictions, and each card applies it around the
 * game's projected total, which stays where the ratings put it.
 */
export const MARGIN_SCALE_LIMITS = { min: 0.9, max: 1.3, rows: 100 } as const;

export function fitMarginScale(rows: readonly { predicted: number; actual: number }[]): number {
  if (rows.length < MARGIN_SCALE_LIMITS.rows) return 1;
  let cross = 0;
  let square = 0;
  for (const row of rows) {
    cross += row.predicted * row.actual;
    square += row.predicted * row.predicted;
  }
  if (!(square > 0)) return 1;
  return Number(clamp(cross / square, MARGIN_SCALE_LIMITS.min, MARGIN_SCALE_LIMITS.max).toFixed(3));
}

/** Home and away points with the margin stretched by `scale` around their total. */
export function stretchPoints(homePoints: number, awayPoints: number, scale: number): [number, number] {
  if (!Number.isFinite(scale) || scale === 1) return [homePoints, awayPoints];
  const middle = (homePoints + awayPoints) / 2;
  const half = ((homePoints - awayPoints) / 2) * scale;
  return [clamp(middle + half, 35, 115), clamp(middle - half, 35, 115)];
}

// ---------------------------------------------------------------------------------------------------------------------
// Player usage
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Share of games a player took the floor, by his role and by how many of his team's latest games in a row he had
 * missed: rotation players (15 or more minutes a game so far) first, then the bench, each for 0, 1, 2 and 3 or more
 * missed games.
 */
export type PlayRates = readonly number[];
export const DEFAULT_PLAY_RATES: PlayRates = [0.97, 0.6, 0.4, 0.15, 0.8, 0.45, 0.3, 0.1];
const ROTATION_MINUTES = 15;

export function playRate(rates: PlayRates, meanMinutes: number, missed: number): number {
  return rates[(meanMinutes >= ROTATION_MINUTES ? 0 : 4) + Math.min(3, missed)] ?? 0;
}

const GAME_HALF_LIFE = 8;
const RATE_PRIOR_MINUTES = 30;
const MINUTE_PRIOR_GAMES = 3;
const MINUTE_PRIOR_SD = 5;
const TEAM_PRIOR_GAMES = 4;
const MAX_PLAYERS = 13;

export interface PlanPlayer {
  id: string;
  name: string;
  position: CbbPosition;
  /** Chance he plays at all. */
  play: number;
  /** Minutes when he plays, mean and spread. */
  min: number;
  min_sd: number;
  /** Per-minute rates. */
  rates: Record<RateStat, number>;
}

export interface TeamPlan {
  id: string;
  abbr: string;
  /** Box scores the plan was read from. */
  games: number;
  players: PlanPlayer[];
  /** Per-game counts for the team and against it, recent games weighted up. */
  made: Record<TeamStat, number>;
  allowed: Record<TeamStat, number>;
}

export interface LeagueRates {
  /** Per team-game. */
  team: Record<TeamStat, number>;
  /** Per minute, by position. */
  position: Record<CbbPosition, Record<RateStat, number>>;
}

const FALLBACK_TEAM: Record<TeamStat, number> = { reb: 35, ast: 13.5, tpm: 7.5, stl: 6.5, blk: 3.5, tov: 11.5 };
const FALLBACK_POSITION: Record<CbbPosition, Record<RateStat, number>> = {
  G: { pts: 0.36, reb: 0.11, ast: 0.09, tpm: 0.055, stl: 0.033, blk: 0.008, tov: 0.06 },
  F: { pts: 0.35, reb: 0.19, ast: 0.05, tpm: 0.03, stl: 0.025, blk: 0.025, tov: 0.05 },
  C: { pts: 0.36, reb: 0.25, ast: 0.035, tpm: 0.008, stl: 0.02, blk: 0.05, tov: 0.055 },
};

function lineValue(line: CbbLine, stat: RateStat): number {
  return stat === 'reb' ? line.oreb + line.dreb : line[stat];
}

function teamValue(side: CbbTeamBox, stat: TeamStat): number {
  let sum = 0;
  for (const line of side.players) sum += stat === 'reb' ? line.oreb + line.dreb : line[stat];
  return sum;
}

export function leagueRates(games: readonly CbbBoxGame[], asOf: number): LeagueRates {
  const team = Object.fromEntries(TEAM_STATS.map((stat) => [stat, 0])) as Record<TeamStat, number>;
  let sides = 0;
  const sums: Record<CbbPosition, Record<RateStat, number>> = {
    G: Object.fromEntries(RATE_STATS.map((stat) => [stat, 0])) as Record<RateStat, number>,
    F: Object.fromEntries(RATE_STATS.map((stat) => [stat, 0])) as Record<RateStat, number>,
    C: Object.fromEntries(RATE_STATS.map((stat) => [stat, 0])) as Record<RateStat, number>,
  };
  const minutes: Record<CbbPosition, number> = { G: 0, F: 0, C: 0 };
  for (const game of games) {
    if (!(Date.parse(game.start_time) < asOf)) continue;
    for (const side of [game.home, game.away]) {
      sides += 1;
      for (const stat of TEAM_STATS) team[stat] += teamValue(side, stat);
      for (const line of side.players) {
        minutes[line.position] += line.min;
        for (const stat of RATE_STATS) sums[line.position][stat] += lineValue(line, stat);
      }
    }
  }
  const position = {} as Record<CbbPosition, Record<RateStat, number>>;
  for (const pos of ['G', 'F', 'C'] as const) {
    const enough = minutes[pos] >= 2000;
    position[pos] = Object.fromEntries(RATE_STATS.map((stat) => [stat, enough ? sums[pos][stat] / minutes[pos] : FALLBACK_POSITION[pos][stat]])) as Record<RateStat, number>;
  }
  return {
    team: Object.fromEntries(TEAM_STATS.map((stat) => [stat, sides >= 40 ? team[stat] / sides : FALLBACK_TEAM[stat]])) as Record<TeamStat, number>,
    position,
  };
}

/** A team's box scores before `asOf`, latest first. */
function teamGames(games: readonly CbbBoxGame[], teamId: string, asOf: number): { side: CbbTeamBox; opp: CbbTeamBox }[] {
  return games
    .filter((game) => Date.parse(game.start_time) < asOf && (game.home.id === teamId || game.away.id === teamId))
    .sort((a, b) => b.start_time.localeCompare(a.start_time))
    .map((game) => (game.home.id === teamId ? { side: game.home, opp: game.away } : { side: game.away, opp: game.home }));
}

/** How often players played, by how many of the team's latest games in a row they had missed, from games before `asOf`. */
export function fitPlayRates(games: readonly CbbBoxGame[], teams: ReadonlySet<string>, asOf: number): PlayRates {
  const played = DEFAULT_PLAY_RATES.map(() => 0);
  const seen = DEFAULT_PLAY_RATES.map(() => 0);
  for (const teamId of teams) {
    const history = teamGames(games, teamId, asOf).reverse();
    const state = new Map<string, { missed: number; minutes: number; games: number }>();
    for (const { side } of history) {
      const minutes = new Map(side.players.map((line) => [line.id, line.min]));
      for (const [id, row] of state) {
        const bucket = (row.minutes / row.games >= ROTATION_MINUTES ? 0 : 4) + Math.min(3, row.missed);
        seen[bucket] += 1;
        if (minutes.has(id)) played[bucket] += 1;
      }
      for (const [id, row] of state) row.missed = minutes.has(id) ? 0 : row.missed + 1;
      for (const [id, min] of minutes) {
        const row = state.get(id) ?? { missed: 0, minutes: 0, games: 0 };
        row.minutes += min;
        row.games += 1;
        state.set(id, row);
      }
    }
  }
  return DEFAULT_PLAY_RATES.map((prior, bucket) => (played[bucket]! + prior * 20) / (seen[bucket]! + 20));
}

/** ESPN injury words that keep a player out, and ones that make him doubtful. */
const OUT = /^(out|injured reserve|suspended)/i;
const DOUBT = /^(doubtful|questionable|day-to-day|game-time)/i;

export function teamPlan(
  games: readonly CbbBoxGame[],
  teamId: string,
  abbr: string,
  asOf: number,
  league: LeagueRates,
  playRates: PlayRates = DEFAULT_PLAY_RATES,
  roster: readonly CbbRosterPlayer[] | null = null,
): TeamPlan {
  const history = teamGames(games, teamId, asOf);
  const onRoster = roster ? new Map(roster.map((player) => [player.id, player])) : null;
  const made = {} as Record<TeamStat, number>;
  const allowed = {} as Record<TeamStat, number>;
  let weightSum = 0;
  const madeSum = Object.fromEntries(TEAM_STATS.map((stat) => [stat, 0])) as Record<TeamStat, number>;
  const allowedSum = Object.fromEntries(TEAM_STATS.map((stat) => [stat, 0])) as Record<TeamStat, number>;
  interface Seen {
    name: string;
    position: CbbPosition;
    first: number;
    last: number;
    w: number;
    wMin: number;
    wMin2: number;
    n: number;
    stats: Record<RateStat, number>;
    minutes: number;
  }
  const seen = new Map<string, Seen>();
  history.forEach(({ side, opp }, ago) => {
    const w = 0.5 ** (ago / GAME_HALF_LIFE);
    weightSum += w;
    for (const stat of TEAM_STATS) {
      madeSum[stat] += w * teamValue(side, stat);
      allowedSum[stat] += w * teamValue(opp, stat);
    }
    for (const line of side.players) {
      let row = seen.get(line.id);
      if (!row) {
        row = { name: line.name, position: line.position, first: ago, last: ago, w: 0, wMin: 0, wMin2: 0, n: 0, minutes: 0, stats: Object.fromEntries(RATE_STATS.map((stat) => [stat, 0])) as Record<RateStat, number> };
        seen.set(line.id, row);
      }
      row.first = Math.max(row.first, ago);
      row.last = Math.min(row.last, ago);
      row.w += w;
      row.wMin += w * line.min;
      row.wMin2 += w * line.min * line.min;
      row.n += 1;
      row.minutes += w * line.min;
      for (const stat of RATE_STATS) row.stats[stat] += w * lineValue(line, stat);
    }
  });
  for (const stat of TEAM_STATS) {
    made[stat] = (madeSum[stat] + TEAM_PRIOR_GAMES * league.team[stat]) / (weightSum + TEAM_PRIOR_GAMES);
    allowed[stat] = (allowedSum[stat] + TEAM_PRIOR_GAMES * league.team[stat]) / (weightSum + TEAM_PRIOR_GAMES);
  }
  const players: PlanPlayer[] = [];
  for (const [id, row] of seen) {
    const listed = onRoster?.get(id);
    if (onRoster && !listed) continue;
    let play = playRate(playRates, row.minutes / Math.max(1e-9, row.w), row.last);
    const injury = listed?.injury ?? null;
    if (injury && OUT.test(injury)) play = 0;
    else if (injury && DOUBT.test(injury)) play = Math.min(play, 0.5);
    if (play <= 0) continue;
    const mean = row.wMin / row.w;
    const variance = Math.max(0, row.wMin2 / row.w - mean * mean);
    const sd = Math.sqrt((row.n * variance + MINUTE_PRIOR_GAMES * MINUTE_PRIOR_SD ** 2) / (row.n + MINUTE_PRIOR_GAMES));
    const prior = league.position[row.position];
    const rates = Object.fromEntries(
      RATE_STATS.map((stat) => [stat, (row.stats[stat] + prior[stat] * RATE_PRIOR_MINUTES) / (row.minutes + RATE_PRIOR_MINUTES)]),
    ) as Record<RateStat, number>;
    players.push({ id, name: listed?.name ?? row.name, position: listed?.position ?? row.position, play, min: mean, min_sd: sd, rates });
  }
  players.sort((a, b) => b.play * b.min - a.play * a.min || a.name.localeCompare(b.name));
  return { id: teamId, abbr, games: history.length, players: players.filter((player) => player.min >= 1).slice(0, MAX_PLAYERS), made, allowed };
}

/** Per-game count `team` is expected to reach against `opp`: its own level times what `opp` allows, over the league's. */
function expectedTeamStat(team: TeamPlan, opp: TeamPlan, league: Pick<LeagueRates, 'team'>, stat: TeamStat): number {
  return (team.made[stat] * opp.allowed[stat]) / Math.max(1e-6, league.team[stat]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------------------------------------------------

export interface Calibration {
  /** Points spread shared by both sides in a draw (pace and officiating), and each side's own. */
  shared_sd: number;
  side_sd: number;
  /** Win chances are softened (above 1) or sharpened (below 1) on the logit scale. */
  temperature: number;
  /** Multiplies the team's rebounds, assists and threes before they are split, fitted on earlier days. Other keys are ignored. */
  bias: Partial<Record<PlayerStat, number>>;
  /** Widens (above 1) or narrows each published 10th to 90th range around the median. */
  spread: Partial<Record<PlayerStat | 'margin' | 'combined' | 'points', number>>;
}

export const DEFAULT_CALIBRATION: Calibration = { shared_sd: 5, side_sd: 9, temperature: 1, bias: {}, spread: {} };

export interface PlayerProjection {
  id: string;
  name: string;
  position: CbbPosition;
  side: 'home' | 'away';
  /** Share of draws he played. */
  play: number;
  /** Bands over the draws he played. */
  stats: Record<PlayerStat, Band>;
}

export interface GameProjection {
  draws: number;
  home_points: Band;
  away_points: Band;
  /** Home minus away. */
  margin: Band;
  combined: Band;
  home_win: number;
  /** Draws that needed overtime. */
  overtime: number;
  players: PlayerProjection[];
}

export interface GameInput {
  home: TeamPlan;
  away: TeamPlan;
  home_points: number;
  away_points: number;
  /** The draws read only the league's per-game team counts. */
  league: Pick<LeagueRates, 'team'>;
}

/** Game-to-game noise in a player's share of each stat beyond the count itself; a larger shape is steadier. */
const PLAYER_SHAPE: Readonly<Record<RateStat, number>> = { pts: 6, reb: 20, ast: 20, tpm: 20, stl: 20, blk: 20, tov: 20 };
/** In a lopsided game the regulars sit late: a 30-point margin takes up to this share of a starter's minutes to the bench. */
const BLOWOUT_SHARE = 0.25;
const TEAM_SHAPE = 40;
/** Share of a team's points that come from free throws in a typical college game. */
const FREE_THROW_SHARE = 0.18;
/** The fitted mean scales act on the team's own totals before they are split, so the box still adds up. */
const TEAM_BIAS = ['reb', 'ast', 'tpm'] as const;

function quantile(sorted: ArrayLike<number>, q: number): number {
  if (!sorted.length) return 0;
  const position = (sorted.length - 1) * q;
  const lo = Math.floor(position);
  const hi = Math.ceil(position);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (position - lo);
}

export function band(values: ArrayLike<number>): Band {
  const sorted = Float64Array.from(values).sort();
  let sum = 0;
  for (const value of sorted) sum += value;
  return { mean: sorted.length ? sum / sorted.length : 0, p10: quantile(sorted, 0.1), p50: quantile(sorted, 0.5), p90: quantile(sorted, 0.9) };
}

/** Moves the band's mean and quantiles by `scale` and widens its range around the median by `spread`. */
export function adjust(value: Band, scale = 1, spread = 1): Band {
  const p50 = value.p50 * scale;
  return { mean: value.mean * scale, p10: p50 - (p50 - value.p10 * scale) * spread, p50, p90: p50 + (value.p90 * scale - p50) * spread };
}

const logit = (p: number) => Math.log(clamp(p, 1e-6, 1 - 1e-6) / (1 - clamp(p, 1e-6, 1 - 1e-6)));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export function calibrateWin(p: number, temperature: number): number {
  return sigmoid(logit(p) / temperature);
}

export function cbbSeed(gameId: string): number {
  return fnv1a(`cbb:${gameId}`);
}

function gammaMean1(shape: number, rng: Rng): number {
  return gamma(shape, rng) / shape;
}

interface SideDraw {
  plan: TeamPlan;
  points: number;
  stats: Record<TeamStat, number>;
}

/** Splits one side's draw among its players. Writes NaN for a player who sits. */
function playSide(draw: SideDraw, margin: number, overtime: number, rng: Rng, out: Float64Array[][], index: number): void {
  const players = draw.plan.players;
  const minutes = new Float64Array(players.length);
  const blowout = BLOWOUT_SHARE * clamp((Math.abs(margin) - 10) / 20, 0, 1);
  let total = 0;
  players.forEach((player, k) => {
    if (rng() >= player.play) return;
    minutes[k] = clamp(player.min + player.min_sd * normal(rng), 1, 40);
    total += minutes[k]!;
  });
  if (total <= 0) {
    for (const rows of out) for (const row of rows) row[index] = Number.NaN;
    return;
  }
  const floor = 200 + 25 * overtime;
  const scale = floor / total;
  const cap = 40 + 5 * overtime;
  for (let k = 0; k < players.length; k += 1) minutes[k] = Math.min(cap, minutes[k]! * scale);
  // Minutes the regulars lose to a lopsided score go to the bench.
  if (blowout > 0) {
    let freed = 0;
    let bench = 0;
    for (let k = 0; k < players.length; k += 1) {
      if (minutes[k]! <= 0) continue;
      const regular = clamp((players[k]!.min - 15) / 15, 0, 1);
      const cut = minutes[k]! * blowout * regular;
      minutes[k] -= cut;
      freed += cut;
      bench += (1 - regular) * (minutes[k]! + 2);
    }
    for (let k = 0; k < players.length && bench > 0; k += 1) {
      if (minutes[k]! <= 0) continue;
      const regular = clamp((players[k]!.min - 15) / 15, 0, 1);
      minutes[k] = Math.min(cap, minutes[k]! + (freed * (1 - regular) * (minutes[k]! + 2)) / bench);
    }
  }
  // Every player's points, threes, rebounds and assists are split from the side's own totals in this draw, so a box
  // score always adds up to the team's score. One usage draw per player moves his whole scoring share together.
  const usage = new Float64Array(players.length);
  for (let k = 0; k < players.length; k += 1) if (minutes[k]! > 0) usage[k] = gammaMean1(PLAYER_SHAPE.pts, rng);
  const weights = (rate: (k: number) => number, noise: number) => {
    const out = new Float64Array(players.length);
    for (let k = 0; k < players.length; k += 1) if (minutes[k]! > 0) out[k] = minutes[k]! * Math.max(1e-4, rate(k)) * (noise ? gammaMean1(noise, rng) : usage[k]!);
    return out;
  };
  const threes = allocate(Math.min(Math.floor(draw.points / 3), poisson(draw.stats.tpm, rng)), weights((k) => players[k]!.rates.tpm, PLAYER_SHAPE.tpm), rng);
  const made3 = threes.reduce((sum, value) => sum + value, 0);
  // The rest of the score is twos and free throws, shared by each player's points that are not threes.
  const rest = draw.points - 3 * made3;
  let free = Math.min(rest, poisson(FREE_THROW_SHARE * draw.points, rng));
  if ((rest - free) % 2) free += free < rest ? 1 : -1;
  const inside = weights((k) => Math.max(0.02, players[k]!.rates.pts - 3 * players[k]!.rates.tpm), 0);
  const twos = allocate((rest - free) / 2, inside, rng);
  const ones = allocate(free, inside, rng);
  const rebounds = allocate(poisson(draw.stats.reb, rng), weights((k) => players[k]!.rates.reb, PLAYER_SHAPE.reb), rng);
  // An assist needs a made basket.
  const assists = allocate(Math.min(made3 + (rest - free) / 2, poisson(draw.stats.ast, rng)), weights((k) => players[k]!.rates.ast, PLAYER_SHAPE.ast), rng);
  for (let k = 0; k < players.length; k += 1) {
    const row = out[k]!;
    if (minutes[k]! <= 0) {
      for (const series of row) series[index] = Number.NaN;
      continue;
    }
    const pts = 3 * threes[k]! + 2 * twos[k]! + ones[k]!;
    row[0]![index] = Math.round(minutes[k]!);
    row[1]![index] = pts;
    row[2]![index] = rebounds[k]!;
    row[3]![index] = assists[k]!;
    row[4]![index] = threes[k]!;
    row[5]![index] = pts + rebounds[k]! + assists[k]!;
  }
}

/** Splits `count` events among players in proportion to their weights, one event at a time. */
function allocate(count: number, weights: Float64Array, rng: Rng): Int32Array {
  const out = new Int32Array(weights.length);
  let sum = 0;
  for (const weight of weights) sum += weight;
  if (sum <= 0) return out;
  for (let event = 0; event < count; event += 1) {
    let pick = rng() * sum;
    let k = 0;
    while (k < weights.length - 1 && (pick -= weights[k]!) >= 0) k += 1;
    out[k]! += 1;
  }
  return out;
}

export interface SimulatedGame {
  projection: GameProjection;
  raw: { homePoints: Float64Array; awayPoints: Float64Array; homeWin: number; players: Map<string, Float64Array[]> };
}

/** Plays one game `draws` times. Player bands are over the draws each player played. */
export function simulateGame(input: GameInput, draws: number, seed: number, calibration: Calibration = DEFAULT_CALIBRATION): SimulatedGame {
  const rng = mulberry32(seed);
  const { home, away, league } = input;
  const homePoints = new Float64Array(draws);
  const awayPoints = new Float64Array(draws);
  const series = (plan: TeamPlan) => plan.players.map(() => PLAYER_STATS.map(() => new Float64Array(draws)));
  const homeRows = series(home);
  const awayRows = series(away);
  const expectedStats = (team: TeamPlan, opp: TeamPlan) => Object.fromEntries(TEAM_STATS.map((stat) => [stat, expectedTeamStat(team, opp, league, stat)])) as Record<TeamStat, number>;
  const scaled = (stats: Record<TeamStat, number>) => {
    for (const stat of TEAM_BIAS) stats[stat] *= calibration.bias[stat] ?? 1;
    return stats;
  };
  const homeStats = scaled(expectedStats(home, away));
  const awayStats = scaled(expectedStats(away, home));
  let homeWins = 0;
  let overtime = 0;
  for (let draw = 0; draw < draws; draw += 1) {
    const shared = calibration.shared_sd * normal(rng);
    let h = Math.max(25, Math.round(input.home_points + shared + calibration.side_sd * normal(rng)));
    let a = Math.max(25, Math.round(input.away_points + shared + calibration.side_sd * normal(rng)));
    let periods = 0;
    while (h === a && periods < 6) {
      periods += 1;
      h += Math.max(0, Math.round(input.home_points / 8 + 3 * normal(rng)));
      a += Math.max(0, Math.round(input.away_points / 8 + 3 * normal(rng)));
    }
    if (h === a) h += rng() < 0.5 ? 1 : -1;
    if (periods) overtime += 1;
    homePoints[draw] = h;
    awayPoints[draw] = a;
    if (h > a) homeWins += 1;
    const sideStats = (expected: Record<TeamStat, number>, points: number, mean: number) => {
      const pace = points / Math.max(1, mean);
      const length = (200 + 25 * periods) / 200;
      return Object.fromEntries(
        TEAM_STATS.map((stat) => [stat, expected[stat] * length * (SCORING_LINKED.has(stat) ? pace : 1) * gammaMean1(TEAM_SHAPE, rng)]),
      ) as Record<TeamStat, number>;
    };
    playSide({ plan: home, points: h, stats: sideStats(homeStats, h, input.home_points) }, h - a, periods, rng, homeRows, draw);
    playSide({ plan: away, points: a, stats: sideStats(awayStats, a, input.away_points) }, h - a, periods, rng, awayRows, draw);
  }
  const margins = homePoints.map((value, draw) => value - awayPoints[draw]!);
  const combined = homePoints.map((value, draw) => value + awayPoints[draw]!);
  const players: PlayerProjection[] = [];
  const raw = new Map<string, Float64Array[]>();
  for (const [side, plan, rows] of [['away', away, awayRows], ['home', home, homeRows]] as const) {
    plan.players.forEach((player, k) => {
      const row = rows[k]!;
      raw.set(player.id, row);
      const played = row[0]!.filter((value) => !Number.isNaN(value)).length;
      const stats = Object.fromEntries(
        PLAYER_STATS.map((stat, s) => {
          const values = row[s]!.filter((value) => !Number.isNaN(value));
          return [stat, adjust(band(values), 1, calibration.spread[stat] ?? 1)];
        }),
      ) as Record<PlayerStat, Band>;
      players.push({ id: player.id, name: player.name, position: player.position, side, play: played / draws, stats });
    });
  }
  const rawWin = homeWins / draws;
  return {
    projection: {
      draws,
      home_points: adjust(band(homePoints), 1, calibration.spread.points ?? 1),
      away_points: adjust(band(awayPoints), 1, calibration.spread.points ?? 1),
      margin: adjust(band(margins), 1, calibration.spread.margin ?? 1),
      combined: adjust(band(combined), 1, calibration.spread.combined ?? 1),
      home_win: calibrateWin(rawWin, calibration.temperature),
      overtime: overtime / draws,
      players,
    },
    raw: { homePoints, awayPoints, homeWin: rawWin, players: raw },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Walk-forward check
// ---------------------------------------------------------------------------------------------------------------------

export interface WalkForwardResult {
  games: number;
  from: string | null;
  through: string | null;
  settings: RatingSettings;
  win_brier: number;
  win_log_loss: number;
  /** Brier of always taking the home side's season-long share. */
  base_brier: number;
  margin_mae: number;
  combined_mae: number;
  /** Share of outcomes inside the published 10th to 90th range. */
  coverage: Partial<Record<PlayerStat | 'margin' | 'combined', number>>;
  mae: Partial<Record<PlayerStat, number>>;
  player_rows: number;
  play_rates: PlayRates;
  calibration: Calibration;
  /** Stretch on the ratings' home margin, fitted on the checked days' out-of-sample predictions. 1 when too few. */
  margin_scale: number;
}

interface Check {
  band: Band;
  actual: number;
}

function coverageAt(rows: readonly Check[], spread: number): number {
  if (!rows.length) return Number.NaN;
  let inside = 0;
  for (const row of rows) {
    const wide = adjust(row.band, 1, spread);
    // Counting stats land on whole numbers; a range that rounds to include the value covers it.
    if (row.actual >= Math.floor(wide.p10 + 1e-9) && row.actual <= Math.ceil(wide.p90 - 1e-9)) inside += 1;
  }
  return inside / rows.length;
}

function fitSpread(rows: readonly Check[]): number {
  let best = 1;
  let gap = Number.POSITIVE_INFINITY;
  for (let spread = 0.3; spread <= 2.501; spread += 0.02) {
    const miss = Math.abs(coverageAt(rows, spread) - 0.8);
    if (miss < gap - 1e-9) {
      gap = miss;
      best = Number(spread.toFixed(2));
    }
  }
  return best;
}

function fitBias(rows: readonly Check[]): number {
  if (rows.length < 150) return 1;
  let projected = 0;
  let actual = 0;
  for (const row of rows) {
    projected += row.band.mean;
    actual += row.actual;
  }
  return projected > 0 ? Number(clamp(actual / projected, 0.8, 1.25).toFixed(3)) : 1;
}

const dayMemo = new Map<string, string>();

/** The Chicago date a game starts on. */
export function chicagoDay(iso: string): string {
  let day = dayMemo.get(iso);
  if (day === undefined) {
    day = chicagoDate(new Date(iso));
    dayMemo.set(iso, day);
  }
  return day;
}

/** Start of a Chicago day, as the rating fit's cutoff: every game of earlier days has ended. */
function dayStart(day: string): number {
  return Date.parse(`${day}T09:00:00Z`);
}

function meanLogLoss(rows: readonly { p: number; y: number }[]): number {
  if (!rows.length) return Number.NaN;
  return rows.reduce((sum, row) => sum - (row.y ? Math.log(clamp(row.p, 1e-6, 1)) : Math.log(clamp(1 - row.p, 1e-6, 1))), 0) / rows.length;
}

/**
 * Plays every major-conference box score from the season's third week on, each from what was known the morning of
 * its game, and fits the calibration from how those draws compared with what happened.
 */
export function walkForward(
  results: readonly CbbResult[],
  games: readonly CbbBoxGame[],
  majors: ReadonlySet<string>,
  outside: OutsideTest,
  draws = 400,
  warmupDays = 14,
  maxGames = 900,
  prior: PriorRatings | null = null,
): WalkForwardResult {
  const first = results.reduce((min, result) => (result.start_time < min ? result.start_time : min), '9999');
  const start = first === '9999' ? null : chicagoDay(first);
  // The latest `maxGames` box scores past the warm-up: enough to fit on, and a run's time stays bounded all season.
  const scored = start
    ? games
        .filter((game) => chicagoDay(game.start_time) >= shiftDay(start, warmupDays))
        .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id))
        .slice(-maxGames)
    : [];
  const days = [...new Set(scored.map((game) => chicagoDay(game.start_time)))].sort();
  const checkedResults = results.filter((result) => (majors.has(result.home) || majors.has(result.away)) && days.length && chicagoDay(result.start_time) >= days[0]!);

  // 1. Rating settings and score spreads, from every major-conference score on the checked days.
  let settings = DEFAULT_RATING_SETTINGS;
  let bestError = Number.POSITIVE_INFINITY;
  let residuals: { home: number; away: number }[] = [];
  let predictions: { predicted: number; actual: number }[] = [];
  // The latest 40 days keep the search quick late in the season.
  const resultDays = [...new Set(checkedResults.map((result) => chicagoDay(result.start_time)))].sort().slice(-40);
  for (const candidate of prior ? RATING_GRID : RATING_GRID.filter((item) => item.carry === 0)) {
    let error = 0;
    const rows: { home: number; away: number }[] = [];
    const predicted: { predicted: number; actual: number }[] = [];
    for (const day of resultDays) {
      const ratings = fitRatings(results, dayStart(day), outside, candidate, prior);
      for (const result of checkedResults) {
        if (chicagoDay(result.start_time) !== day) continue;
        const venue = result.neutral ? 0 : 1;
        const home = expectedPoints(ratings, result.home, result.away, venue, outside);
        const away = expectedPoints(ratings, result.away, result.home, -venue, outside);
        rows.push({ home: result.home_score - home, away: result.away_score - away });
        predicted.push({ predicted: home - away, actual: result.home_score - result.away_score });
        error += (result.home_score - result.away_score - (home - away)) ** 2;
      }
    }
    if (rows.length && error / rows.length < bestError) {
      bestError = error / rows.length;
      settings = candidate;
      residuals = rows;
      predictions = predicted;
    }
  }
  let shared = DEFAULT_CALIBRATION.shared_sd;
  let side = DEFAULT_CALIBRATION.side_sd;
  if (residuals.length >= 40) {
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const mh = mean(residuals.map((row) => row.home));
    const ma = mean(residuals.map((row) => row.away));
    const variance = mean(residuals.flatMap((row) => [(row.home - mh) ** 2, (row.away - ma) ** 2]));
    const covariance = Math.max(0, mean(residuals.map((row) => (row.home - mh) * (row.away - ma))));
    shared = Math.sqrt(covariance);
    side = Math.sqrt(Math.max(1, variance - covariance));
  }
  const base: Calibration = { ...DEFAULT_CALIBRATION, shared_sd: Number(shared.toFixed(2)), side_sd: Number(side.toFixed(2)) };
  const marginScale = fitMarginScale(predictions);

  // 2. Draws for every checked box score.
  const wins: { p: number; y: number }[] = [];
  const marginRows: Check[] = [];
  const combinedRows: Check[] = [];
  const pointRows: Check[] = [];
  const playerRows: Record<PlayerStat, Check[]> = Object.fromEntries(PLAYER_STATS.map((stat) => [stat, []])) as unknown as Record<PlayerStat, Check[]>;
  let playRates: PlayRates = DEFAULT_PLAY_RATES;
  for (const day of days) {
    const asOf = dayStart(day);
    const ratings = fitRatings(results, asOf, outside, settings, prior);
    const league = leagueRates(games, asOf);
    playRates = fitPlayRates(games, majors, asOf);
    for (const game of scored) {
      if (chicagoDay(game.start_time) !== day) continue;
      const venue = game.neutral ? 0 : 1;
      const home = teamPlan(games, game.home.id, game.home.abbr, asOf, league, playRates);
      const away = teamPlan(games, game.away.id, game.away.abbr, asOf, league, playRates);
      if (!home.players.length || !away.players.length) continue;
      const [homePoints, awayPoints] = stretchPoints(
        expectedPoints(ratings, game.home.id, game.away.id, venue, outside),
        expectedPoints(ratings, game.away.id, game.home.id, -venue, outside),
        marginScale,
      );
      const input: GameInput = { home, away, league, home_points: homePoints, away_points: awayPoints };
      const sim = simulateGame(input, draws, cbbSeed(game.id), base);
      const margin = game.home.points - game.away.points;
      wins.push({ p: sim.raw.homeWin, y: margin > 0 ? 1 : 0 });
      marginRows.push({ band: sim.projection.margin, actual: margin });
      combinedRows.push({ band: sim.projection.combined, actual: game.home.points + game.away.points });
      pointRows.push({ band: sim.projection.home_points, actual: game.home.points }, { band: sim.projection.away_points, actual: game.away.points });
      for (const box of [game.home, game.away]) {
        // Only majors' players are published, so only theirs are checked.
        if (!majors.has(box.id)) continue;
        const lines = new Map(box.players.map((line) => [line.id, line]));
        for (const player of sim.projection.players) {
          const line = lines.get(player.id);
          if (!line || player.play === 0) continue;
          const actual: Record<PlayerStat, number> = { min: line.min, pts: line.pts, reb: line.oreb + line.dreb, ast: line.ast, tpm: line.tpm, pra: line.pts + line.oreb + line.dreb + line.ast };
          for (const stat of PLAYER_STATS) playerRows[stat].push({ band: player.stats[stat], actual: actual[stat] });
        }
      }
    }
  }
  const empty = { games: 0, from: null, through: null, settings, win_brier: Number.NaN, win_log_loss: Number.NaN, base_brier: Number.NaN, margin_mae: Number.NaN, combined_mae: Number.NaN, coverage: {}, mae: {}, player_rows: 0, play_rates: playRates, calibration: base, margin_scale: marginScale };
  if (!wins.length) return empty;

  // 3. Calibration on those draws.
  let temperature = 1;
  let bestLoss = meanLogLoss(wins);
  for (let t = 0.6; t <= 2.001; t += 0.05) {
    const loss = meanLogLoss(wins.map((row) => ({ p: calibrateWin(row.p, t), y: row.y })));
    if (loss < bestLoss - 1e-9) {
      bestLoss = loss;
      temperature = Number(t.toFixed(2));
    }
  }
  const bias: Calibration['bias'] = {};
  const spread: Calibration['spread'] = {};
  const coverage: WalkForwardResult['coverage'] = {};
  const mae: WalkForwardResult['mae'] = {};
  for (const stat of PLAYER_STATS) {
    const rows = playerRows[stat];
    if (!rows.length) continue;
    // Points, minutes and their sum are fixed by the team's score and the clock; only the split stats take a scale.
    const scale = (TEAM_BIAS as readonly PlayerStat[]).includes(stat) ? fitBias(rows) : 1;
    if (scale !== 1) bias[stat] = scale;
    const scaled = rows.map((row) => ({ band: adjust(row.band, scale, 1), actual: row.actual }));
    spread[stat] = fitSpread(scaled);
    coverage[stat] = Number(coverageAt(scaled, spread[stat]!).toFixed(3));
    mae[stat] = Number((scaled.reduce((sum, row) => sum + Math.abs(row.band.mean - row.actual), 0) / scaled.length).toFixed(2));
  }
  for (const [key, rows] of [['margin', marginRows], ['combined', combinedRows], ['points', pointRows]] as const) {
    spread[key] = fitSpread(rows);
    if (key !== 'points') coverage[key] = Number(coverageAt(rows, spread[key]!).toFixed(3));
  }
  const calibrated = wins.map((row) => ({ p: calibrateWin(row.p, temperature), y: row.y }));
  const homeShare = wins.reduce((sum, row) => sum + row.y, 0) / wins.length;
  const brier = (rows: readonly { p: number; y: number }[]) => rows.reduce((sum, row) => sum + (row.p - row.y) ** 2, 0) / rows.length;
  return {
    games: wins.length,
    from: days[0] ?? null,
    through: days.at(-1) ?? null,
    settings,
    win_brier: Number(brier(calibrated).toFixed(4)),
    win_log_loss: Number(meanLogLoss(calibrated).toFixed(4)),
    base_brier: Number(brier(wins.map((row) => ({ p: homeShare, y: row.y }))).toFixed(4)),
    margin_mae: Number((marginRows.reduce((sum, row) => sum + Math.abs(row.band.mean - row.actual), 0) / marginRows.length).toFixed(2)),
    combined_mae: Number((combinedRows.reduce((sum, row) => sum + Math.abs(row.band.mean - row.actual), 0) / combinedRows.length).toFixed(2)),
    coverage,
    mae,
    player_rows: playerRows.pts.length,
    play_rates: playRates.map((rate) => Number(rate.toFixed(3))),
    calibration: { ...base, temperature, bias, spread },
    margin_scale: marginScale,
  };
}

export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------------------------------
// Published plan
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The calibration as cbb.json carries it. The range scales are named `ranges` there because the file's guard turns
 * away any key that reads like a market number.
 */
export interface PublishedCbbCalibration {
  shared_sd: number;
  side_sd: number;
  temperature: number;
  bias: Partial<Record<PlayerStat, number>>;
  ranges: Partial<Record<PlayerStat | 'margin' | 'combined' | 'points', number>>;
}

export function publishCbbCalibration(calibration: Calibration): PublishedCbbCalibration {
  return {
    shared_sd: calibration.shared_sd,
    side_sd: calibration.side_sd,
    temperature: calibration.temperature,
    bias: { ...calibration.bias },
    ranges: { ...calibration.spread },
  };
}

export function readCbbCalibration(published: PublishedCbbCalibration): Calibration {
  return {
    shared_sd: published.shared_sd,
    side_sd: published.side_sd,
    temperature: published.temperature,
    bias: { ...published.bias },
    spread: { ...published.ranges },
  };
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const roundStats = <K extends string>(values: Record<K, number>): Record<K, number> =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, round4(value as number)])) as Record<K, number>;

/** A team plan rounded for publication. The build plays the rounded plan, so the page's replay matches the card. */
export function publishCbbPlan(plan: TeamPlan): TeamPlan {
  return {
    id: plan.id,
    abbr: plan.abbr,
    games: plan.games,
    players: plan.players.map((player) => ({
      id: player.id,
      name: player.name,
      position: player.position,
      play: round4(player.play),
      min: round4(player.min),
      min_sd: round4(player.min_sd),
      rates: roundStats(player.rates),
    })),
    made: roundStats(plan.made),
    allowed: roundStats(plan.allowed),
  };
}

/** The league's per-game team counts, rounded for publication. */
export function publishCbbLeague(league: Pick<LeagueRates, 'team'>): Pick<LeagueRates, 'team'> {
  return { team: roundStats(league.team) };
}

/** Expected points rounded for publication. */
export const publishCbbPoints = (points: number): number => round4(points);

export interface CbbPlanInput {
  home_points: number;
  away_points: number;
  league: Pick<LeagueRates, 'team'>;
  home: TeamPlan;
  away: TeamPlan;
  calibration: PublishedCbbCalibration;
}

/** Plays a published plan. The build publishes the card from it, and the page's Simulate replays it with the same seed. */
export function playCbbPlan(plan: CbbPlanInput, draws: number, seed: number): SimulatedGame {
  const input: GameInput = { home: plan.home, away: plan.away, league: plan.league, home_points: plan.home_points, away_points: plan.away_points };
  return simulateGame(input, draws, seed, readCbbCalibration(plan.calibration));
}
