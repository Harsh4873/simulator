import { chicagoDate, shiftChicagoDate } from '../date.ts';
import { binomial, fnv1a, gamma, mulberry32, normal, poisson, type Rng } from '../rng.ts';
import type { NhlBoxGame, NhlLine, NhlPosition, NhlTeamBox } from './boxscore.ts';

/**
 * NHL game and player projections from completed box scores, built the way the NFL simulation is. Team goals and shots
 * come from ridge-fitted offense and defense ratings, with the starting goalie's save rate against his team's usual;
 * each draw plays regulation, an empty net, overtime and a shootout, then splits the team's shots, goals and assists
 * among its skaters by their recent shares. No market line is an input. Every setting the page shows a range or a
 * chance for is checked walk-forward on earlier games of the season and adjusted to match what happened.
 */

export const NHL_STATS = ['shots', 'goals', 'assists', 'points', 'blocks', 'saves', 'goals_against'] as const;
export type NhlStat = (typeof NHL_STATS)[number];
export const SKATER_STATS: readonly NhlStat[] = ['shots', 'goals', 'assists', 'points', 'blocks'];
export const GOALIE_STATS: readonly NhlStat[] = ['saves', 'goals_against'];

export interface Band {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
}

export interface PlayerProjection {
  id: string;
  name: string;
  side: 'away' | 'home';
  position: NhlPosition;
  status: string | null;
  /** Share of draws the player dressed, or for a goalie, started. */
  play: number;
  stats: Partial<Record<NhlStat, Band>>;
  /** Calibrated chances in draws where he played: a goal, a point, an assist. Goalies carry zeros. */
  goal: number;
  point: number;
  assist: number;
}

export interface GameProjection {
  draws: number;
  away_goals: Band;
  home_goals: Band;
  away_shots: Band;
  home_shots: Band;
  /** Home minus away, final score (a shootout win counts one). */
  margin: Band;
  /** Both teams' final scores. */
  combined: Band;
  home_win: number;
  /** After 60 minutes: home ahead, level, away ahead. */
  regulation: { home: number; tie: number; away: number };
  players: PlayerProjection[];
}

export interface RosterEntry {
  id: string;
  name: string;
  position: string;
  /** Injury-report status for this game, or null when not listed. */
  status: string | null;
}

/** Calibration fitted walk-forward. Identity values leave a projection unchanged. */
export interface NhlCalibration {
  /** Lognormal SD of a team's scoring rate in one game. */
  sigma: number;
  /** Win-chance temperature on the logit scale. */
  temperature: number;
  /** Platt maps for the chance of a goal, a point and an assist. */
  goal: { a: number; b: number };
  point: { a: number; b: number };
  assist: { a: number; b: number };
  /** Range scale around the median, per stat, so 80% of outcomes land inside on earlier games. */
  spread: Partial<Record<NhlStat | 'margin' | 'combined', number>>;
  /** Mean-bias scale per `position:stat`: what players went on to record over what was projected, shrunk toward 1. */
  bias: Record<string, number>;
}

export const IDENTITY_CALIBRATION: NhlCalibration = { sigma: 0.1, temperature: 1, goal: { a: 0, b: 1 }, point: { a: 0, b: 1 }, assist: { a: 0, b: 1 }, spread: {}, bias: {} };

const LEAGUE = {
  goals: 3.05,
  shots: 28,
  savePct: 0.9,
  /** Assists per goal in the league: most goals carry two. */
  assistsPerGoal: 1.65,
};

const POSITION_PRIOR: Record<Exclude<NhlPosition, 'G'>, { shotShare: number; shPct: number; assistShare: number; blocks: number; toi: number }> = {
  C: { shotShare: 0.07, shPct: 0.115, assistShare: 0.1, blocks: 0.5, toi: 15 },
  W: { shotShare: 0.07, shPct: 0.115, assistShare: 0.085, blocks: 0.45, toi: 14.5 },
  D: { shotShare: 0.045, shPct: 0.05, assistShare: 0.075, blocks: 1.5, toi: 20 },
};

const RECENT_GAMES = 30;
const GAME_HALF_LIFE = 20;
const FORWARDS = 12;
const DEFENSE = 6;
/** Day-to-day players dress three times in five; questionable or game-time decisions half the time. */
const DAY_TO_DAY_PLAYS = 0.6;
const QUESTIONABLE_PLAYS = 0.5;
/**
 * Late-game endings once a trailing side pulls its goalie, by the leader's margin before any empty-netter: the chance of
 * zero, one and two empty-net goals. Read from 2026-27 regulation finishes (each team's goals less its opponent's
 * goalies' goals against), where a two-goal lead ended with an empty-netter seven times in ten.
 */
const EMPTY_NET: Record<1 | 2 | 3 | 4, readonly [number, number, number]> = {
  1: [0.58, 0.36, 0.06],
  2: [0.3, 0.67, 0.03],
  3: [0.67, 0.31, 0.02],
  4: [0.97, 0.03, 0],
};
/** A side down one with its goalie pulled ties it this often before any empty-netter (score effects already pull most games level). */
const EQUALIZER_ONE = 0.03;
/** Empty-net goals per team game, folded out of the regulation rate as overtime goals are. */
const EMPTY_NET_GOALS = 0.1;
export const NHL_SCORING_VERSION = 'v5';
export type NhlScoringVersion = 'v4' | typeof NHL_SCORING_VERSION;
/** In a one- or two-goal game the trailing side presses and the leader protects the lead. */
const SCORE_EFFECT = 0.15;

/** Reassess at each ten-minute break. Older plans kept the full two-goal adjustment even in a rout. */
export function scoreEffect(lead: number, scoring: NhlScoringVersion): number {
  if (scoring === 'v5' && Math.abs(lead) >= 3) return 0;
  return SCORE_EFFECT * clamp(lead, -2, 2);
}

const SEGMENTS = 6;
const SEGMENT_WEIGHTS: readonly number[] = Array.from({ length: SEGMENTS }, () => 1);
const OVERTIME_DECIDED = 0.62;
/** Overtime goals per team game, folded out of the regulation rate. */
const OVERTIME_GOALS = 0.07;
const SHOT_NOISE_SHAPE = 30;
const SH_PCT_PRIOR_SHOTS = 250;
/** The walk-forward check scores at most this many of the latest games, so a late-season refresh stays quick. */
const MAX_CHECKED_GAMES = 450;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

export interface RatingSettings {
  ridge: number;
  halfLifeDays: number;
}

export const DEFAULT_GOAL_SETTINGS: RatingSettings = { ridge: 8, halfLifeDays: 90 };
export const DEFAULT_SHOT_SETTINGS: RatingSettings = { ridge: 4, halfLifeDays: 60 };

export interface TeamRatings {
  mu: number;
  home: number;
  off: Map<string, number>;
  def: Map<string, number>;
}

type Measure = (side: NhlTeamBox) => number;
const GOALS: Measure = (side) => side.goals;
const SHOTS: Measure = (side) => side.shots;

/** Value = league level + offense + opponent defense + home edge, by weighted ridge on games before `asOf`. */
export function fitRatings(games: readonly NhlBoxGame[], asOf: number, measure: Measure, settings: RatingSettings): TeamRatings {
  const rows: { team: string; opp: string; venue: number; value: number; weight: number }[] = [];
  for (const game of games) {
    const at = Date.parse(game.start_time);
    if (!(at < asOf)) continue;
    const weight = 0.5 ** ((asOf - at) / 86_400_000 / settings.halfLifeDays);
    const venue = game.neutral ? 0 : 0.5;
    rows.push({ team: game.home.abbr, opp: game.away.abbr, venue, value: measure(game.home), weight });
    rows.push({ team: game.away.abbr, opp: game.home.abbr, venue: -venue, value: measure(game.away), weight });
  }
  const off = new Map<string, number>();
  const def = new Map<string, number>();
  for (const row of rows) {
    off.set(row.team, 0);
    def.set(row.opp, 0);
  }
  const ridge = settings.ridge;
  let mu = 0;
  let home = 0;
  for (let iteration = 0; iteration < 40; iteration += 1) {
    let num = 0;
    let den = 0;
    for (const row of rows) {
      num += row.weight * (row.value - off.get(row.team)! - def.get(row.opp)! - home * row.venue);
      den += row.weight;
    }
    mu = den ? num / den : 0;
    num = 0;
    den = 0;
    for (const row of rows) {
      num += row.weight * row.venue * (row.value - mu - off.get(row.team)! - def.get(row.opp)!);
      den += row.weight * row.venue * row.venue;
    }
    home = den ? num / (den + ridge) : 0;
    const offNum = new Map<string, number>();
    const offDen = new Map<string, number>();
    for (const row of rows) {
      offNum.set(row.team, (offNum.get(row.team) ?? 0) + row.weight * (row.value - mu - def.get(row.opp)! - home * row.venue));
      offDen.set(row.team, (offDen.get(row.team) ?? 0) + row.weight);
    }
    for (const team of off.keys()) off.set(team, (offNum.get(team) ?? 0) / ((offDen.get(team) ?? 0) + ridge));
    const defNum = new Map<string, number>();
    const defDen = new Map<string, number>();
    for (const row of rows) {
      defNum.set(row.opp, (defNum.get(row.opp) ?? 0) + row.weight * (row.value - mu - off.get(row.team)! - home * row.venue));
      defDen.set(row.opp, (defDen.get(row.opp) ?? 0) + row.weight);
    }
    for (const team of def.keys()) def.set(team, (defNum.get(team) ?? 0) / ((defDen.get(team) ?? 0) + ridge));
  }
  return { mu, home, off, def };
}

export function expectedValue(ratings: TeamRatings, team: string, opp: string, venue: number, fallback: number, lo: number, hi: number): number {
  if (!ratings.off.size) return fallback;
  return clamp(ratings.mu + (ratings.off.get(team) ?? 0) + (ratings.def.get(opp) ?? 0) + ratings.home * venue, lo, hi);
}

/**
 * The goalie who started for a side. A lone goalie started. With two, it is the one the play-by-play put in net first;
 * a box score without that record leaves the start unknown (null) rather than crediting whoever played longer, since a
 * pulled starter often plays fewer minutes than his reliever.
 */
export function starterOf(side: NhlTeamBox): NhlLine | null {
  const goalies = side.players.filter((line) => line.position === 'G');
  if (goalies.length <= 1) return goalies[0] ?? null;
  return goalies.find((line) => line.id === side.starter) ?? null;
}

export interface GoalieUsage {
  id: string;
  name: string;
  shotsAgainst: number;
  saves: number;
  /** Recency-weighted starts over the team's recent games. */
  starts: number;
  lastStart: number;
}

interface SkaterUsage {
  id: string;
  name: string;
  position: Exclude<NhlPosition, 'G'>;
  games: number;
  lastPlayed: number;
  weight: number;
  toi: number;
  shots: number;
  goals: number;
  assists: number;
  blocks: number;
  teamShots: number;
  teamGoals: number;
}

export interface TeamUsage {
  skaters: Map<string, SkaterUsage>;
  goalies: Map<string, GoalieUsage>;
  /** Shots-against-weighted save rate of the team's goalies this season. */
  savePct: number;
  lastGame: number;
  lastGameStarter: string | null;
}

function teamSide(game: NhlBoxGame, abbr: string): NhlTeamBox | null {
  return game.home.abbr === abbr ? game.home : game.away.abbr === abbr ? game.away : null;
}

/**
 * Each player's recent usage from his last twenty games before `asOf`, for whichever team he played, with his team's
 * shots and goals in those games. Goalies are read from the team's own recent games.
 */
export function indexPlayers(games: readonly NhlBoxGame[], asOf: number): Map<string, SkaterUsage> {
  const sorted = games.filter((game) => Date.parse(game.start_time) < asOf).sort((a, b) => b.start_time.localeCompare(a.start_time));
  const out = new Map<string, SkaterUsage>();
  for (const game of sorted) {
    for (const side of [game.home, game.away]) {
      for (const line of side.players) {
        if (line.position === 'G') continue;
        const usage = out.get(line.id) ?? {
          id: line.id,
          name: line.name,
          position: line.position,
          games: 0,
          lastPlayed: Date.parse(game.start_time),
          weight: 0,
          toi: 0,
          shots: 0,
          goals: 0,
          assists: 0,
          blocks: 0,
          teamShots: 0,
          teamGoals: 0,
        };
        if (usage.games >= RECENT_GAMES) continue;
        const weight = 0.5 ** (usage.games / GAME_HALF_LIFE);
        usage.games += 1;
        usage.weight += weight;
        usage.toi += weight * line.toi;
        usage.shots += weight * line.shots;
        usage.goals += weight * line.goals;
        usage.assists += weight * line.assists;
        usage.blocks += weight * line.blocks;
        usage.teamShots += weight * side.shots;
        usage.teamGoals += weight * side.goals;
        out.set(line.id, usage);
      }
    }
  }
  return out;
}

export function teamGoalies(games: readonly NhlBoxGame[], abbr: string, asOf: number): Map<string, GoalieUsage> {
  const recent = games
    .filter((game) => Date.parse(game.start_time) < asOf && teamSide(game, abbr))
    .sort((a, b) => b.start_time.localeCompare(a.start_time));
  const goalies = new Map<string, GoalieUsage>();
  recent.forEach((game, index) => {
    const side = teamSide(game, abbr)!;
    const starter = starterOf(side);
    for (const line of side.players) {
      if (line.position !== 'G') continue;
      const usage = goalies.get(line.id) ?? { id: line.id, name: line.name, shotsAgainst: 0, saves: 0, starts: 0, lastStart: 0 };
      usage.shotsAgainst += line.shots_against;
      usage.saves += line.saves;
      if (starter?.id === line.id && index < 12) {
        usage.starts += 0.5 ** (index / 4);
        usage.lastStart = Math.max(usage.lastStart, Date.parse(game.start_time));
      }
      goalies.set(line.id, usage);
    }
  });
  return goalies;
}

/** A goalie's save rate pulled toward the league's with `prior` shots of weight. */
export function shrunkSavePct(saves: number, against: number, prior: number, league = LEAGUE.savePct): number {
  return clamp((saves + league * prior) / (against + prior), 0.85, 0.95);
}

export function teamUsage(games: readonly NhlBoxGame[], abbr: string, asOf: number, players: Map<string, SkaterUsage>): TeamUsage {
  const recent = games
    .filter((game) => Date.parse(game.start_time) < asOf && teamSide(game, abbr))
    .sort((a, b) => b.start_time.localeCompare(a.start_time))
    .slice(0, RECENT_GAMES);
  const skaters = new Map<string, SkaterUsage>();
  for (const game of recent) {
    const side = teamSide(game, abbr)!;
    for (const line of side.players) {
      if (line.position === 'G') continue;
      const usage = players.get(line.id);
      if (usage) skaters.set(line.id, usage);
    }
  }
  const last = recent[0];
  const goalies = teamGoalies(games, abbr, asOf);
  return {
    skaters,
    goalies,
    savePct: teamSavePct(goalies),
    lastGame: last ? Date.parse(last.start_time) : 0,
    lastGameStarter: last ? starterOf(teamSide(last, abbr)!)?.id ?? null : null,
  };
}

/** Out, injured reserve and suspensions sit; day-to-day dresses three games in five. */
export function playChance(status: string | null): number {
  const text = (status ?? '').toLowerCase();
  if (!text || text === 'active' || text === 'probable') return 1;
  if (text.includes('day-to-day') || text.includes('day to day')) return DAY_TO_DAY_PLAYS;
  if (text.includes('questionable') || text.includes('game-time')) return QUESTIONABLE_PLAYS;
  return 0;
}

export interface PlanSkater {
  id: string;
  name: string;
  position: Exclude<NhlPosition, 'G'>;
  status: string | null;
  play: number;
  toi: number;
  shotShare: number;
  shPct: number;
  assistShare: number;
  blocks: number;
}

export interface PlanGoalie {
  id: string;
  name: string;
  status: string | null;
  /** Chance he starts. The starters' chances add to one. */
  start: number;
  savePct: number;
}

export interface TeamPlan {
  abbr: string;
  /** Expected regulation-and-overtime goals against an average goalie, and shots on goal. */
  goals: number;
  shots: number;
  /** The team's usual save rate, which a starting goalie's own rate is read against. */
  savePct: number;
  skaters: PlanSkater[];
  goalies: PlanGoalie[];
}

function skaterPosition(value: string | null | undefined): Exclude<NhlPosition, 'G'> | null {
  const text = (value ?? '').toUpperCase();
  if (text === 'C') return 'C';
  if (text === 'LW' || text === 'RW' || text === 'W' || text === 'F') return 'W';
  if (text === 'D') return 'D';
  return null;
}

function planSkater(id: string, name: string, position: Exclude<NhlPosition, 'G'>, status: string | null, used: SkaterUsage | null): PlanSkater {
  const prior = POSITION_PRIOR[position];
  const weight = used?.weight ?? 0;
  return {
    id,
    name,
    position,
    status,
    play: playChance(status),
    toi: ((used?.toi ?? 0) + prior.toi * 2) / (weight + 2),
    shotShare: clamp(((used?.shots ?? 0) + prior.shotShare * LEAGUE.shots * 4) / ((used?.teamShots ?? 0) + LEAGUE.shots * 4), 0.005, 0.3),
    // Shooting percentage is mostly noise over a few dozen shots, so it leans hard on the position's rate.
    shPct: clamp(((used?.goals ?? 0) + prior.shPct * SH_PCT_PRIOR_SHOTS) / ((used?.shots ?? 0) + SH_PCT_PRIOR_SHOTS), 0.02, 0.25),
    assistShare: clamp(((used?.assists ?? 0) + prior.assistShare * 8) / ((used?.teamGoals ?? 0) + 8), 0.005, 0.6),
    blocks: clamp(((used?.blocks ?? 0) + prior.blocks * 3) / (weight + 3), 0, 6),
  };
}

/**
 * Starting chances. The goalie who has started most lately is the favourite. A team on the second night of a back-to-back
 * usually starts the other goalie, so yesterday's starter is marked down.
 */
export function goalieStarts(goalies: readonly { id: string; starts: number; lastStart: number }[], backToBack: string | null): Map<string, number> {
  const weights = goalies.map((goalie) => ({ id: goalie.id, weight: (goalie.starts + 0.05) * (goalie.id === backToBack ? 0.35 : 1) }));
  const sum = weights.reduce((total, item) => total + item.weight, 0);
  return new Map(weights.map((item) => [item.id, sum > 0 ? item.weight / sum : 1 / weights.length]));
}

/**
 * Who dresses and with what share. With a roster, its listed players are considered and the twelve forwards and six
 * defensemen with the most recent ice time dress. Without an archived roster, recent appearances supply the candidates.
 */
export function teamPlan(
  usage: TeamUsage,
  players: Map<string, SkaterUsage>,
  abbr: string,
  expected: { goals: number; shots: number },
  roster: readonly RosterEntry[] | null,
  options: { backToBack?: boolean; starter?: string | null; savePrior?: number } = {},
): TeamPlan {
  const savePrior = options.savePrior ?? 800;
  const skaters: PlanSkater[] = [];
  const goalieRows: { id: string; name: string; status: string | null; starts: number; lastStart: number; savePct: number }[] = [];
  const candidates: { id: string; name: string; position: string; status: string | null }[] = roster
    ? roster.map((entry) => ({ ...entry }))
    : [...usage.skaters.values()].filter((item) => item.lastPlayed >= usage.lastGame - 12 * 86_400_000).map((item) => ({ id: item.id, name: item.name, position: item.position, status: null }));
  for (const candidate of candidates) {
    if (candidate.position.toUpperCase() === 'G') {
      const known = usage.goalies.get(candidate.id);
      const play = playChance(candidate.status);
      if (play <= 0) continue;
      goalieRows.push({
        id: candidate.id,
        name: candidate.name,
        status: candidate.status,
        starts: (known?.starts ?? 0) * play,
        lastStart: known?.lastStart ?? 0,
        savePct: shrunkSavePct(known?.saves ?? 0, known?.shotsAgainst ?? 0, savePrior),
      });
      continue;
    }
    const position = skaterPosition(candidate.position) ?? players.get(candidate.id)?.position ?? null;
    if (!position) continue;
    const skater = planSkater(candidate.id, candidate.name, position, candidate.status, players.get(candidate.id) ?? null);
    if (skater.play > 0) skaters.push(skater);
  }
  // Roster depth beyond a lineup would soak up share it has not earned: dress the regulars by ice time.
  const byToi = (a: PlanSkater, b: PlanSkater) => b.toi * b.play - a.toi * a.play || a.name.localeCompare(b.name);
  const forwards = skaters.filter((skater) => skater.position !== 'D').sort(byToi).slice(0, FORWARDS);
  const defense = skaters.filter((skater) => skater.position === 'D').sort(byToi).slice(0, DEFENSE);
  if (!roster && options.starter === undefined) {
    // A walk-forward lineup without a goalie listed keeps the team's recent ones.
    for (const goalie of usage.goalies.values()) if (goalie.starts > 0) goalieRows.push({ id: goalie.id, name: goalie.name, status: null, starts: goalie.starts, lastStart: goalie.lastStart, savePct: shrunkSavePct(goalie.saves, goalie.shotsAgainst, savePrior) });
  }
  let starts: Map<string, number>;
  if (options.starter) starts = new Map([[options.starter, 1]]);
  else starts = goalieStarts(goalieRows, options.backToBack ? usage.lastGameStarter : null);
  const goalies = goalieRows
    .filter((goalie) => (starts.get(goalie.id) ?? 0) > 0)
    .map((goalie) => ({ id: goalie.id, name: goalie.name, status: goalie.status, start: starts.get(goalie.id)!, savePct: goalie.savePct }))
    .sort((a, b) => b.start - a.start)
    .slice(0, 3);
  const total = goalies.reduce((sum, goalie) => sum + goalie.start, 0);
  for (const goalie of goalies) goalie.start = total > 0 ? goalie.start / total : 1 / goalies.length;
  return { abbr, goals: expected.goals, shots: expected.shots, savePct: usage.savePct, skaters: [...forwards, ...defense], goalies };
}

function weightedPick(weights: readonly number[], rng: Rng): number {
  let sum = 0;
  for (const weight of weights) sum += weight;
  if (!(sum > 0)) return -1;
  let target = rng() * sum;
  for (let index = 0; index < weights.length; index += 1) {
    target -= weights[index]!;
    if (target < 0) return index;
  }
  return weights.length - 1;
}

/** Splits `n` among weighted slots. */
function multinomial(n: number, weights: readonly number[], rng: Rng): number[] {
  const counts = weights.map(() => 0);
  let remaining = n;
  let mass = weights.reduce((sum, weight) => sum + weight, 0);
  for (let index = 0; index < weights.length && remaining > 0; index += 1) {
    if (!(mass > 0)) break;
    const share = index === weights.length - 1 ? 1 : Math.min(1, weights[index]! / mass);
    const draw = binomial(remaining, share, rng);
    counts[index] = draw;
    remaining -= draw;
    mass -= weights[index]!;
  }
  return counts;
}

interface Tally {
  active: Uint8Array;
  shots: Float64Array;
  goals: Float64Array;
  assists: Float64Array;
  blocks: Float64Array;
  saves: Float64Array;
  goals_against: Float64Array;
}

function newTally(draws: number): Tally {
  return {
    active: new Uint8Array(draws),
    shots: new Float64Array(draws),
    goals: new Float64Array(draws),
    assists: new Float64Array(draws),
    blocks: new Float64Array(draws),
    saves: new Float64Array(draws),
    goals_against: new Float64Array(draws),
  };
}

/** One team's skaters in one draw: who dressed and their running counts. */
interface Bench {
  plan: TeamPlan;
  active: boolean[];
  shots: number[];
  goals: number[];
  assists: number[];
}

function dress(plan: TeamPlan, rng: Rng): Bench {
  const active = plan.skaters.map((skater) => skater.play >= 1 || rng() < skater.play);
  const n = plan.skaters.length;
  return { plan, active, shots: new Array<number>(n).fill(0), goals: new Array<number>(n).fill(0), assists: new Array<number>(n).fill(0) };
}

function pickStarter(plan: TeamPlan, rng: Rng): PlanGoalie | null {
  if (!plan.goalies.length) return null;
  const index = weightedPick(plan.goalies.map((goalie) => goalie.start), rng);
  return plan.goalies[Math.max(0, index)]!;
}

/** Credits one goal: a scorer among those who shot (or, for an empty net, by share), and up to two assists. */
function creditGoal(bench: Bench, rng: Rng, emptyNet: boolean, assistMix: readonly number[], shooter?: number): void {
  const skaters = bench.plan.skaters;
  const scorer = shooter ?? (emptyNet
    ? weightedPick(skaters.map((skater, index) => (bench.active[index] ? skater.shotShare * skater.shPct : 0)), rng)
    : weightedPick(skaters.map((skater, index) => (bench.active[index] ? Math.max(0, bench.shots[index]! - bench.goals[index]!) * skater.shPct : 0)), rng));
  if (scorer < 0) return;
  bench.goals[scorer]! += 1;
  if (emptyNet) bench.shots[scorer]! += 1;
  const count = weightedPick(assistMix, rng);
  const taken = new Set([scorer]);
  for (let index = 0; index < count; index += 1) {
    const pick = weightedPick(skaters.map((skater, slot) => (bench.active[slot] && !taken.has(slot) ? skater.assistShare : 0)), rng);
    if (pick < 0) break;
    taken.add(pick);
    bench.assists[pick]! += 1;
  }
}

export interface SimulatedGame {
  projection: GameProjection;
  raw: {
    homeWin: number;
    homeScore: Float64Array;
    awayScore: Float64Array;
    homeShots: Float64Array;
    awayShots: Float64Array;
    margins: Float64Array;
    combined: Float64Array;
    tally: Map<string, Tally>;
  };
}

/** Final margins include any deciding overtime or shootout goal. Wins by four also count as wins by two or more. */
export function finalMarginShares(margins: Float64Array) {
  let homeByTwo = 0;
  let awayByTwo = 0;
  let oneGoal = 0;
  let homeByFour = 0;
  let awayByFour = 0;
  let winningMargin = 0;
  for (const value of margins) {
    if (value >= 2) homeByTwo += 1;
    else if (value <= -2) awayByTwo += 1;
    else if (Math.abs(value) === 1) oneGoal += 1;
    else throw new Error(`Invalid simulated NHL final margin ${value}`);
    if (value >= 4) homeByFour += 1;
    if (value <= -4) awayByFour += 1;
    winningMargin += Math.abs(value);
  }
  const draws = Math.max(1, margins.length);
  return {
    homeByTwo: homeByTwo / draws, awayByTwo: awayByTwo / draws, oneGoal: oneGoal / draws,
    homeByFour: homeByFour / draws, awayByFour: awayByFour / draws,
    fourPlus: (homeByFour + awayByFour) / draws, winningMargin: winningMargin / draws,
  };
}

function quantile(sorted: Float64Array | number[], q: number): number {
  if (!sorted.length) return 0;
  const position = (sorted.length - 1) * q;
  const lo = Math.floor(position);
  const hi = Math.ceil(position);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (position - lo);
}

export function band(values: ArrayLike<number>, spread = 1): Band {
  const sorted = Float64Array.from(values).sort();
  let sum = 0;
  for (const value of sorted) sum += value;
  const p50 = quantile(sorted, 0.5);
  const p10 = quantile(sorted, 0.1);
  const p90 = quantile(sorted, 0.9);
  return { mean: sorted.length ? sum / sorted.length : 0, p10: p50 - (p50 - p10) * spread, p50, p90: p50 + (p90 - p50) * spread };
}

const logit = (p: number) => Math.log(clamp(p, 1e-6, 1 - 1e-6) / (1 - clamp(p, 1e-6, 1 - 1e-6)));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export function calibrateWin(p: number, calibration: NhlCalibration): number {
  return sigmoid(logit(p) / calibration.temperature);
}

export function calibrateChance(p: number, map: { a: number; b: number }): number {
  if (p <= 0) return 0;
  return sigmoid(map.a + map.b * logit(p));
}

export function biasFor(calibration: NhlCalibration, position: NhlPosition, stat: NhlStat): number {
  return calibration.bias[`${position}:${stat}`] ?? 1;
}

/** Shares of goals with no, one and two assists, so the league's assists per goal come out. */
export function assistMixFor(assistsPerGoal: number): number[] {
  const two = clamp(assistsPerGoal - 1 + 0.05, 0.3, 0.9);
  const one = clamp(1 - two - 0.05, 0.05, 0.6);
  return [1 - one - two, one, two];
}

/** Plays one game `draws` times from two team plans. */
export function simulateGame(home: TeamPlan, away: TeamPlan, neutral: boolean, draws: number, seed: number, calibration: NhlCalibration = IDENTITY_CALIBRATION, assistsPerGoal = LEAGUE.assistsPerGoal, postseason = false, scoring: NhlScoringVersion = NHL_SCORING_VERSION): SimulatedGame {
  const rng = mulberry32(seed);
  const assistMix = assistMixFor(assistsPerGoal);
  const tally = new Map<string, Tally>();
  for (const plan of [home, away]) {
    for (const skater of plan.skaters) tally.set(skater.id, newTally(draws));
    for (const goalie of plan.goalies) tally.set(goalie.id, newTally(draws));
  }
  const homeScore = new Float64Array(draws);
  const awayScore = new Float64Array(draws);
  const homeShots = new Float64Array(draws);
  const awayShots = new Float64Array(draws);
  const regulation = { home: 0, tie: 0, away: 0 };
  let homeWins = 0;
  const sigma = calibration.sigma;
  const tilt = neutral ? 0 : 0.02;
  for (let draw = 0; draw < draws; draw += 1) {
    const benches = { home: dress(home, rng), away: dress(away, rng) };
    const goalies = { home: pickStarter(home, rng), away: pickStarter(away, rng) };
    // A starter better than his team's usual takes goals off the opponent's rate, and a worse one adds them.
    const factorOf = (plan: TeamPlan, goalie: PlanGoalie | null) => (goalie ? goalieFactor(goalie.savePct, plan.savePct) : 1);
    const sides = (['home', 'away'] as const).map((key) => {
      const plan = key === 'home' ? home : away;
      const other = key === 'home' ? away : home;
      const rate = Math.exp(sigma * normal(rng) - (sigma * sigma) / 2);
      const goals = Math.max(0.3, plan.goals - OVERTIME_GOALS - EMPTY_NET_GOALS) * rate * factorOf(other, goalies[key === 'home' ? 'away' : 'home']);
      const shots = poisson(plan.shots * (gamma(SHOT_NOISE_SHAPE, rng) / SHOT_NOISE_SHAPE) * rate ** 0.3, rng);
      const finish = clamp(goals / Math.max(1, plan.shots * rate ** 0.3), 0, 0.5);
      return { key, plan, shots, finish, segments: multinomial(shots, SEGMENT_WEIGHTS, rng), scored: 0 };
    });
    const h = sides[0]!;
    const a = sides[1]!;
    for (let segment = 0; segment < SEGMENTS; segment += 1) {
      const effect = scoreEffect(h.scored - a.scored, scoring);
      h.scored += binomial(h.segments[segment]!, clamp(h.finish * (1 - effect), 0, 0.6), rng);
      a.scored += binomial(a.segments[segment]!, clamp(a.finish * (1 + effect), 0, 0.6), rng);
    }
    for (const side of [h, a]) {
      const bench = benches[side.key];
      const weights = side.plan.skaters.map((skater, index) => (bench.active[index] ? skater.shotShare : 0));
      const split = multinomial(side.shots, weights, rng);
      for (let index = 0; index < split.length; index += 1) bench.shots[index] = split[index]!;
      for (let goal = 0; goal < side.scored; goal += 1) creditGoal(bench, rng, false, assistMix);
    }
    let hGoals = h.scored;
    let aGoals = a.scored;
    let hEmpty = 0;
    let aEmpty = 0;
    // A trailing side pulls its goalie: now and then it ties a one-goal game, and otherwise the leader often adds an
    // empty-netter. Each is a shot on goal for the scoring team that no goalie faced.
    const diff = hGoals - aGoals;
    if (diff !== 0) {
      const lead = Math.min(4, Math.abs(diff)) as 1 | 2 | 3 | 4;
      const leader = diff > 0 ? 'home' : 'away';
      if (lead === 1 && rng() < EQUALIZER_ONE) {
        const trailer = leader === 'home' ? a : h;
        trailer.shots += 1;
        const bench = benches[trailer.key];
        const pick = weightedPick(trailer.plan.skaters.map((skater, index) => (bench.active[index] ? skater.shotShare : 0)), rng);
        if (pick >= 0) bench.shots[pick]! += 1;
        creditGoal(bench, rng, false, assistMix);
        if (trailer === h) hGoals += 1;
        else aGoals += 1;
      } else {
        const count = weightedPick(EMPTY_NET[lead], rng);
        for (let goal = 0; goal < count; goal += 1) {
          creditGoal(benches[leader], rng, true, assistMix);
          (leader === 'home' ? h : a).shots += 1;
          if (leader === 'home') hEmpty += 1;
          else aEmpty += 1;
        }
      }
    }
    hGoals += hEmpty;
    aGoals += aEmpty;
    if (hGoals > aGoals) regulation.home += 1;
    else if (hGoals < aGoals) regulation.away += 1;
    else regulation.tie += 1;
    let hFinal = hGoals;
    let aFinal = aGoals;
    let homeWon = hGoals > aGoals;
    if (hGoals === aGoals) {
      const share = h.plan.goals / Math.max(0.1, h.plan.goals + a.plan.goals);
      if (postseason) {
        // Five-on-five sudden death continues until a shot scores. Every preceding shot counts as a save.
        for (;;) {
          const attacking = rng() < h.plan.shots / (h.plan.shots + a.plan.shots) ? h : a;
          const bench = benches[attacking.key];
          const shooter = weightedPick(bench.plan.skaters.map((skater, slot) => bench.active[slot] ? skater.shotShare : 0), rng);
          attacking.shots += 1;
          if (shooter >= 0) bench.shots[shooter]! += 1;
          if (rng() >= clamp(attacking.finish, 0.01, 0.6)) continue;
          if (shooter >= 0) creditGoal(bench, rng, false, assistMix, shooter);
          homeWon = attacking === h;
          if (homeWon) hGoals += 1;
          else aGoals += 1;
          hFinal = hGoals;
          aFinal = aGoals;
          break;
        }
      } else if (rng() < OVERTIME_DECIDED) {
        homeWon = rng() < clamp(share + tilt, 0.15, 0.85);
        const winner = homeWon ? h : a;
        const bench = benches[winner.key];
        winner.shots += 1;
        const pick = weightedPick(winner.plan.skaters.map((skater, index) => (bench.active[index] ? skater.shotShare : 0)), rng);
        if (pick >= 0) bench.shots[pick]! += 1;
        creditGoal(bench, rng, false, assistMix);
        if (homeWon) hGoals += 1;
        else aGoals += 1;
        hFinal = hGoals;
        aFinal = aGoals;
      } else {
        // The shootout: close to a coin, and its winning goal is on the score but on no player's line.
        homeWon = rng() < clamp(0.5 + (share - 0.5) * 0.3 + tilt / 2, 0.35, 0.65);
        hFinal = hGoals + (homeWon ? 1 : 0);
        aFinal = aGoals + (homeWon ? 0 : 1);
      }
    }
    if (homeWon) homeWins += 1;
    homeScore[draw] = hFinal;
    awayScore[draw] = aFinal;
    homeShots[draw] = h.shots;
    awayShots[draw] = a.shots;
    for (const side of [h, a]) {
      const bench = benches[side.key];
      side.plan.skaters.forEach((skater, index) => {
        const row = tally.get(skater.id)!;
        if (!bench.active[index]) return;
        row.active[draw] = 1;
        row.shots[draw] = bench.shots[index]!;
        row.goals[draw] = bench.goals[index]!;
        row.assists[draw] = bench.assists[index]!;
        row.blocks[draw] = poisson(skater.blocks, rng);
      });
      const goalie = goalies[side.key];
      if (goalie) {
        const opponent = side === h ? a : h;
        const against = side === h ? aGoals - aEmpty : hGoals - hEmpty;
        const row = tally.get(goalie.id)!;
        row.active[draw] = 1;
        row.goals_against[draw] = against;
        row.saves[draw] = Math.max(0, opponent.shots - (side === h ? aEmpty : hEmpty) - against);
      }
    }
  }
  const margins = homeScore.map((value, index) => value - awayScore[index]!);
  const combined = homeScore.map((value, index) => value + awayScore[index]!);
  const players: PlayerProjection[] = [];
  for (const [plan, side] of [[away, 'away'], [home, 'home']] as const) {
    const rows: { id: string; name: string; position: NhlPosition; status: string | null; stats: readonly NhlStat[] }[] = [
      ...plan.skaters.map((skater) => ({ id: skater.id, name: skater.name, position: skater.position as NhlPosition, status: skater.status, stats: SKATER_STATS })),
      ...plan.goalies.map((goalie) => ({ id: goalie.id, name: goalie.name, position: 'G' as NhlPosition, status: goalie.status, stats: GOALIE_STATS })),
    ];
    for (const player of rows) {
      const row = tally.get(player.id)!;
      const played: number[] = [];
      for (let draw = 0; draw < draws; draw += 1) if (row.active[draw]) played.push(draw);
      if (!played.length) continue;
      const value = (stat: NhlStat, draw: number) => (stat === 'points' ? row.goals[draw]! + row.assists[draw]! : row[stat as Exclude<NhlStat, 'points'>][draw]!);
      const stats: Partial<Record<NhlStat, Band>> = {};
      for (const stat of player.stats) {
        const scale = biasFor(calibration, player.position, stat);
        stats[stat] = band(played.map((draw) => value(stat, draw) * scale), calibration.spread[stat] ?? 1);
      }
      let goal = 0;
      let point = 0;
      let assist = 0;
      for (const draw of played) {
        if (row.goals[draw]! > 0) goal += 1;
        if (row.assists[draw]! > 0) assist += 1;
        if (row.goals[draw]! + row.assists[draw]! > 0) point += 1;
      }
      const skater = player.position !== 'G';
      players.push({
        id: player.id,
        name: player.name,
        side,
        position: player.position,
        status: player.status,
        play: played.length / draws,
        stats,
        goal: skater ? calibrateChance(goal / played.length, calibration.goal) : 0,
        point: skater ? calibrateChance(point / played.length, calibration.point) : 0,
        assist: skater ? calibrateChance(assist / played.length, calibration.assist) : 0,
      });
    }
  }
  return {
    projection: {
      draws,
      away_goals: band(awayScore),
      home_goals: band(homeScore),
      away_shots: band(awayShots),
      home_shots: band(homeShots),
      margin: band(margins, calibration.spread.margin ?? 1),
      combined: band(combined, calibration.spread.combined ?? 1),
      home_win: calibrateWin(homeWins / draws, calibration),
      regulation: { home: regulation.home / draws, tie: regulation.tie / draws, away: regulation.away / draws },
      players,
    },
    raw: { homeWin: homeWins / draws, homeScore, awayScore, homeShots, awayShots, margins, combined, tally },
  };
}

export interface ModelSettings {
  goals: RatingSettings;
  /** Shot ratings for the shot volume a team expects. */
  shots: RatingSettings;
  /** Shot ratings for the blend into expected goals, chosen on goals. */
  blendShots: RatingSettings;
  /**
   * Weight on the goal ratings in a team's expected goals. The rest comes from its expected shots at the league's
   * finishing rate: shots settle faster than goals, so early in a season they carry more of the signal.
   */
  blend: number;
  /** Shots of league-average weight behind a goalie's own save rate. */
  savePrior: number;
}

export const DEFAULT_SETTINGS: ModelSettings = { goals: DEFAULT_GOAL_SETTINGS, shots: DEFAULT_SHOT_SETTINGS, blendShots: DEFAULT_SHOT_SETTINGS, blend: 0.5, savePrior: 800 };

/** A team's expected goals against an average goalie: goal ratings blended with shot ratings at league finishing. */
export function expectedGoals(goals: TeamRatings, shots: TeamRatings, team: string, opp: string, venue: number, blend: number): number {
  const direct = expectedValue(goals, team, opp, venue, LEAGUE.goals, 0.5, 8);
  const finishing = goals.off.size && shots.mu > 0 ? goals.mu / shots.mu : LEAGUE.goals / LEAGUE.shots;
  const fromShots = expectedValue(shots, team, opp, venue, LEAGUE.shots, 10, 50) * finishing;
  return clamp(blend * direct + (1 - blend) * fromShots, 1.2, 5.5);
}

/** How much a starter changes the goals his team allows: his save rate against the team's season rate. */
export function goalieFactor(goalieSavePct: number, teamSavePct: number): number {
  return clamp((1 - goalieSavePct) / (1 - teamSavePct), 0.6, 1.5);
}

/** The team's season save rate over all its goalies, pulled toward the league's with 400 shots. */
export function teamSavePct(goalies: ReadonlyMap<string, GoalieUsage>): number {
  let saves = 0;
  let against = 0;
  for (const goalie of goalies.values()) {
    saves += goalie.saves;
    against += goalie.shotsAgainst;
  }
  return shrunkSavePct(saves, against, 400);
}

/** League assists per goal from the box scores, or the usual rate without them. */
export function leagueAssistsPerGoal(games: readonly NhlBoxGame[]): number {
  let goals = 0;
  let assists = 0;
  for (const game of games) for (const side of [game.home, game.away]) for (const line of side.players) {
    goals += line.goals;
    assists += line.assists;
  }
  return goals >= 200 ? clamp(assists / goals, 1.2, 1.9) : LEAGUE.assistsPerGoal;
}

const sameSettings = (a: RatingSettings, b: RatingSettings) => a.ridge === b.ridge && a.halfLifeDays === b.halfLifeDays;

/** Both team plans for one game as of `asOf`, from games that started before it. */
export function planGame(
  games: readonly NhlBoxGame[],
  homeAbbr: string,
  awayAbbr: string,
  neutral: boolean,
  asOf: number,
  rosters: { home: readonly RosterEntry[] | null; away: readonly RosterEntry[] | null } = { home: null, away: null },
  settings: ModelSettings = DEFAULT_SETTINGS,
  options: { home?: { backToBack?: boolean; starter?: string | null }; away?: { backToBack?: boolean; starter?: string | null } } = {},
): { home: TeamPlan; away: TeamPlan } {
  const goalRatings = fitRatings(games, asOf, GOALS, settings.goals);
  const shotRatings = fitRatings(games, asOf, SHOTS, settings.shots);
  const blendRatings = sameSettings(settings.shots, settings.blendShots) ? shotRatings : fitRatings(games, asOf, SHOTS, settings.blendShots);
  const players = indexPlayers(games, asOf);
  const venue = neutral ? 0 : 0.5;
  const expected = (team: string, opp: string, v: number) => ({
    goals: expectedGoals(goalRatings, blendRatings, team, opp, v, settings.blend),
    shots: expectedValue(shotRatings, team, opp, v, LEAGUE.shots, 18, 42),
  });
  return {
    home: teamPlan(teamUsage(games, homeAbbr, asOf, players), players, homeAbbr, expected(homeAbbr, awayAbbr, venue), rosters.home, { ...options.home, savePrior: settings.savePrior }),
    away: teamPlan(teamUsage(games, awayAbbr, asOf, players), players, awayAbbr, expected(awayAbbr, homeAbbr, -venue), rosters.away, { ...options.away, savePrior: settings.savePrior }),
  };
}

/** Rest is measured at the scheduled puck drop, in the same Chicago calendar as the slate. */
export function playedDayBefore(games: readonly NhlBoxGame[], abbr: string, puckDrop: number): boolean {
  let last = -Infinity;
  for (const game of games) {
    if (!teamSide(game, abbr)) continue;
    const start = Date.parse(game.start_time);
    if (start < puckDrop && start > last) last = start;
  }
  return Number.isFinite(last) && chicagoDate(new Date(last)) === shiftChicagoDate(chicagoDate(new Date(puckDrop)), -1);
}

const poissonDeviance = (actual: number, expected: number) => 2 * ((actual > 0 ? actual * Math.log(actual / expected) : 0) - (actual - expected));

export interface SettingsReport {
  settings: ModelSettings;
  goalDeviance: number;
  shotDeviance: number;
  games: number;
}

/**
 * Chooses the rating ridges and memories, the blend of goal and shot ratings, and the goalie prior on earlier games:
 * each game's expected goals and shots are fitted from the games before it alone and scored by Poisson deviance. No
 * simulation is needed for this part.
 */
export function chooseSettings(games: readonly NhlBoxGame[], firstIndex: number): SettingsReport {
  const ordered = [...games].filter((game) => game.season_type === 2 || game.season_type === 3).sort((a, b) => a.start_time.localeCompare(b.start_time));
  const scored = ordered.slice(firstIndex);
  // Fitting once per game day keeps the grid affordable: every game that day uses the same fit.
  const days = new Map<string, NhlBoxGame[]>();
  for (const game of scored) {
    const day = game.start_time.slice(0, 10);
    const list = days.get(day) ?? [];
    list.push(game);
    days.set(day, list);
  }
  const dayList = [...days.values()];
  const asOfs = dayList.map((list) => Math.min(...list.map((game) => Date.parse(game.start_time))));
  const sides = dayList.flatMap((list) =>
    list.flatMap((game) => {
      const venue = game.neutral ? 0 : 0.5;
      return [
        { side: game.home, opp: game.away, venue },
        { side: game.away, opp: game.home, venue: -venue },
      ];
    }),
  );
  const goalGrid: RatingSettings[] = [];
  for (const ridge of [8, 16, 32, 64]) for (const halfLifeDays of [60, 120, 10_000]) goalGrid.push({ ridge, halfLifeDays });
  const shotGrid: RatingSettings[] = [];
  for (const ridge of [2, 4, 8, 16]) for (const halfLifeDays of [45, 90, 10_000]) shotGrid.push({ ridge, halfLifeDays });
  /** Every side's expected value under each setting, in the order of `sides`, with the fit's league level. */
  const predict = (measure: Measure, setting: RatingSettings, fallback: number) => {
    const values: number[] = [];
    const levels: number[] = [];
    dayList.forEach((list, index) => {
      const ratings = fitRatings(ordered, asOfs[index]!, measure, setting);
      for (const game of list) {
        const venue = game.neutral ? 0 : 0.5;
        for (const [side, opp, v] of [[game.home, game.away, venue], [game.away, game.home, -venue]] as const) {
          values.push(expectedValue(ratings, side.abbr, opp.abbr, v, fallback, 0.5, 60));
          levels.push(ratings.off.size ? ratings.mu : fallback);
        }
      }
    });
    return { values, levels };
  };
  const goalPredictions = goalGrid.map((setting) => predict(GOALS, setting, LEAGUE.goals));
  const shotPredictions = shotGrid.map((setting) => predict(SHOTS, setting, LEAGUE.shots));
  let goalDeviance = Number.POSITIVE_INFINITY;
  let shotDeviance = Number.POSITIVE_INFINITY;
  let bestShot = 0;
  shotPredictions.forEach((prediction, index) => {
    let deviance = 0;
    sides.forEach((row, at) => {
      deviance += poissonDeviance(row.side.shots, prediction.values[at]!);
    });
    const mean = sides.length ? deviance / sides.length : Number.POSITIVE_INFINITY;
    if (mean < shotDeviance - 1e-9) {
      shotDeviance = mean;
      bestShot = index;
    }
  });
  let best = { goal: 0, shot: 0, blend: 1 };
  for (const [goalIndex, goal] of goalPredictions.entries()) {
    for (const [shotIndex, shot] of shotPredictions.entries()) {
      for (const blend of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
        let deviance = 0;
        sides.forEach((row, at) => {
          const finishing = goal.levels[at]! / Math.max(1, shot.levels[at]!);
          const expected = clamp(blend * goal.values[at]! + (1 - blend) * shot.values[at]! * finishing, 0.5, 8);
          deviance += poissonDeviance(row.side.goals, expected);
        });
        const mean = sides.length ? deviance / sides.length : Number.POSITIVE_INFINITY;
        if (mean < goalDeviance - 1e-9) {
          goalDeviance = mean;
          best = { goal: goalIndex, shot: shotIndex, blend };
        }
      }
    }
  }
  const settings: ModelSettings = { goals: goalGrid[best.goal]!, shots: shotGrid[bestShot]!, blendShots: shotGrid[best.shot]!, blend: best.blend, savePrior: 800 };
  // Evaluate the goalie prior with only the starter candidates known before each game.
  let bestDeviance = Number.POSITIVE_INFINITY;
  const goalSeries = goalPredictions[best.goal]!;
  const shotSeries = shotPredictions[best.shot]!;
  const goalieCache = new Map<string, Map<string, GoalieUsage>>();
  const goaliesOf = (abbr: string, asOf: number) => {
    const key = `${abbr}:${asOf}`;
    let found = goalieCache.get(key);
    if (!found) {
      found = teamGoalies(ordered, abbr, asOf);
      goalieCache.set(key, found);
    }
    return found;
  };
  const sideAsOf = dayList.flatMap((list, index) => list.flatMap(() => [asOfs[index]!, asOfs[index]!]));
  const goalieMixtures = sides.map((row, at) => {
    const asOf = sideAsOf[at]!;
    const goalies = goaliesOf(row.opp.abbr, asOf);
    const candidates = [...goalies.values()].filter((goalie) => goalie.starts > 0);
    const latest = candidates.reduce<GoalieUsage | null>((a, b) => !a || b.lastStart > a.lastStart ? b : a, null);
    const starts = goalieStarts(candidates, latest && playedDayBefore(ordered, row.opp.abbr, asOf) ? latest.id : null);
    return { candidates, starts, teamRate: teamSavePct(goalies) };
  });
  for (const prior of [200, 400, 800, 1600, 1e9]) {
    let deviance = 0;
    sides.forEach((row, at) => {
      const finishing = goalSeries.levels[at]! / Math.max(1, shotSeries.levels[at]!);
      const expected = clamp(settings.blend * goalSeries.values[at]! + (1 - settings.blend) * shotSeries.values[at]! * finishing, 0.5, 8);
      const { candidates, starts, teamRate } = goalieMixtures[at]!;
      const factor = candidates.length ? candidates.reduce((sum, goalie) => sum + starts.get(goalie.id)! * goalieFactor(shrunkSavePct(goalie.saves, goalie.shotsAgainst, prior), teamRate), 0) : 1;
      deviance += poissonDeviance(row.side.goals, expected * factor);
    });
    const mean = sides.length ? deviance / sides.length : Number.POSITIVE_INFINITY;
    if (mean < bestDeviance - 1e-9) {
      bestDeviance = mean;
      settings.savePrior = prior;
    }
  }
  return { settings, goalDeviance: Math.min(goalDeviance, bestDeviance), shotDeviance, games: scored.length };
}

export interface WalkForwardResult {
  games: number;
  from: string | null;
  through: string | null;
  winBrier: number;
  winLogLoss: number;
  /** The same games scored with a coin for each and with the home side's share of past wins, for scale. */
  baselineBrier: number;
  marginMae: number;
  combinedMae: number;
  baselineCombinedMae: number;
  meanGoals: { projected: number; observed: number };
  /** Brier of each side's chance to win by two or more, and the share of one-goal finishes, drawn and observed. */
  puckLineBrier: number;
  oneGoal: { projected: number; observed: number };
  fourPlus: { projected: number; observed: number };
  winningMargin: { projected: number; observed: number };
  /** Share tied after regulation, including games decided by shootout. */
  overtime: { projected: number; observed: number };
  coverage: Partial<Record<NhlStat | 'margin' | 'combined', number>>;
  playerRows: number;
  goalBrier: number;
  pointBrier: number;
  /** Mean absolute error per stat after the bias scale, players who played. */
  mae: Partial<Record<NhlStat, number>>;
  settings: ModelSettings;
  calibration: NhlCalibration;
}

interface CheckRow {
  stat: NhlStat | 'margin' | 'combined';
  p10: number;
  p50: number;
  p90: number;
  actual: number;
}

/** Share of results inside the range as the page prints it: every NHL count is whole, so the ends are rounded. */
function coverageAt(rows: readonly CheckRow[], spread: number): number {
  if (!rows.length) return 0;
  let inside = 0;
  for (const row of rows) {
    const lo = Math.round(row.p50 - (row.p50 - row.p10) * spread);
    const hi = Math.round(row.p50 + (row.p90 - row.p50) * spread);
    if (row.actual >= lo && row.actual <= hi) inside += 1;
  }
  return inside / rows.length;
}

/** The scale around the median that puts 80% of outcomes inside the 10th-90th range, between 0.6 and 2.5. */
export function fitSpread(rows: readonly CheckRow[]): number {
  if (rows.length < 40) return 1;
  let lo = 0.6;
  let hi = 2.5;
  if (coverageAt(rows, hi) < 0.8) return hi;
  if (coverageAt(rows, lo) >= 0.8) return lo;
  for (let step = 0; step < 30; step += 1) {
    const mid = (lo + hi) / 2;
    if (coverageAt(rows, mid) >= 0.8) hi = mid;
    else lo = mid;
  }
  // Rounded up, so the published scale still reaches the coverage it was fitted to.
  return Math.ceil(hi * 1000) / 1000;
}

/** Two-parameter logistic map on the logit, by Newton steps with a light ridge toward the identity. */
export function fitPlattMap(rows: readonly { p: number; y: number }[]): { a: number; b: number } {
  if (rows.length < 100) return { a: 0, b: 1 };
  let a = 0;
  let b = 1;
  for (let iteration = 0; iteration < 50; iteration += 1) {
    let ga = 0;
    let gb = -(b - 1) * 2;
    let haa = 2;
    let hab = 0;
    let hbb = 2;
    for (const row of rows) {
      const x = logit(row.p);
      const q = sigmoid(a + b * x);
      const r = row.y - q;
      ga += r;
      gb += r * x;
      const w = q * (1 - q);
      haa += w;
      hab += w * x;
      hbb += w * x * x;
    }
    const det = haa * hbb - hab * hab;
    if (!(Math.abs(det) > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det;
    const db = (haa * gb - hab * ga) / det;
    a += da;
    b += db;
    if (Math.abs(da) + Math.abs(db) < 1e-8) break;
  }
  return { a: Number(a.toFixed(4)), b: Number(clamp(b, 0.2, 3).toFixed(4)) };
}

function meanLogLoss(rows: readonly { p: number; y: number }[], map: (p: number) => number): number {
  let loss = 0;
  for (const row of rows) {
    const q = clamp(map(row.p), 1e-6, 1 - 1e-6);
    loss += -(row.y * Math.log(q) + (1 - row.y) * Math.log(1 - q));
  }
  return rows.length ? loss / rows.length : Number.NaN;
}

function brier(rows: readonly { p: number; y: number }[], map: (p: number) => number = (p) => p): number {
  return rows.length ? rows.reduce((sum, row) => sum + (map(row.p) - row.y) ** 2, 0) / rows.length : Number.NaN;
}

/** Continuous ranked probability score of a sample against what happened: lower is better, in goals. */
export function crps(values: ArrayLike<number>, actual: number): number {
  const sorted = Float64Array.from(values).sort();
  const n = sorted.length;
  if (!n) return Number.NaN;
  let spread = 0;
  let miss = 0;
  for (let index = 0; index < n; index += 1) {
    miss += Math.abs(sorted[index]! - actual);
    spread += (2 * (index + 1) - n - 1) * sorted[index]!;
  }
  return miss / n - spread / (n * n);
}

/** Mean-bias scale for one `position:stat`: recorded over projected, pulled toward 1 with 200 rows of prior. */
export function fitBias(rows: readonly { projected: number; actual: number }[]): number {
  const projected = rows.reduce((sum, row) => sum + row.projected, 0);
  const actual = rows.reduce((sum, row) => sum + row.actual, 0);
  if (!(projected > 0) || rows.length < 30) return 1;
  const ratio = actual / projected;
  return Number(clamp(1 + (ratio - 1) * (rows.length / (rows.length + 200)), 0.5, 2).toFixed(4));
}

/** A past game's lineup: the players who recorded a line, as the dressed list a live game is built from. */
export function playedRoster(side: NhlTeamBox): RosterEntry[] {
  return side.players.map((line) => ({ id: line.id, name: line.name, position: line.position === 'W' ? 'LW' : line.position, status: null }));
}

function actualOf(line: NhlLine, stat: NhlStat): number {
  if (stat === 'points') return line.goals + line.assists;
  if (stat === 'goals_against') return Math.max(0, line.shots_against - line.saves);
  return line[stat];
}

interface PlayerCheck {
  key: string;
  stat: NhlStat;
  band: Band;
  actual: number;
}

interface ChanceRow { p: number; y: number }
interface ReplayPlan {
  game: NhlBoxGame;
  plan: ReturnType<typeof planGame>;
  baselineWin: number;
  baselineGoals: number;
}

/** A missing pregame roster uses only prior appearances, with the same rotation limits and starter mixture as live. */
export function pregamePlan(history: readonly NhlBoxGame[], game: NhlBoxGame, settings: ModelSettings): ReturnType<typeof planGame> {
  const asOf = Date.parse(game.start_time);
  return planGame(history, game.home.abbr, game.away.abbr, game.neutral, asOf, undefined, settings, {
    home: { backToBack: playedDayBefore(history, game.home.abbr, asOf) },
    away: { backToBack: playedDayBefore(history, game.away.abbr, asOf) },
  });
}

function replayPlans(ordered: readonly NhlBoxGame[], first: number, settings: ModelSettings): ReplayPlan[] {
  const days = ordered.map((game) => chicagoDate(new Date(game.start_time)));
  const plans: ReplayPlan[] = [];
  let cursor = 0;
  let wins = 0;
  let goals = 0;
  for (let i = first; i < ordered.length; i += 1) {
    while (cursor < i && days[cursor]! < days[i]!) {
      const previous = ordered[cursor++]!;
      wins += Number(previous.home.score > previous.away.score);
      goals += previous.home.score + previous.away.score;
    }
    const game = ordered[i]!;
    const plan = pregamePlan(ordered.slice(0, cursor), game, settings);
    if (!plan.home.skaters.length || !plan.away.skaters.length) continue;
    plans.push({ game, plan, baselineWin: (wins + 5) / (cursor + 10), baselineGoals: goals / cursor });
  }
  return plans;
}

function collectChecks(plans: readonly ReplayPlan[], draws: number, calibration: NhlCalibration, assistsPerGoal: number, tuneSigma: boolean) {
  const gameRows: CheckRow[] = [];
  const players: PlayerCheck[] = [];
  const wins: ChanceRow[] = [];
  const baselines: ChanceRow[] = [];
  const goals: ChanceRow[] = [];
  const assists: ChanceRow[] = [];
  const points: ChanceRow[] = [];
  let scoreSum = 0;
  let marginError = 0;
  let totalError = 0;
  let baselineTotalError = 0;
  let projectedGoals = 0;
  let observedGoals = 0;
  // Puck lines settle on a two-goal margin, so the share of one-goal finishes is checked beside the winner.
  const puckLines: ChanceRow[] = [];
  let projectedOneGoal = 0;
  let observedOneGoal = 0;
  let projectedFourPlus = 0;
  let observedFourPlus = 0;
  let projectedWinningMargin = 0;
  let observedWinningMargin = 0;
  let projectedOvertime = 0;
  let observedOvertime = 0;
  for (const { game, plan, baselineWin, baselineGoals } of plans) {
    const sim = simulateGame(plan.home, plan.away, game.neutral, draws, nhlSeed(game.id), calibration, assistsPerGoal, game.season_type === 3);
    const margin = game.home.score - game.away.score;
    const total = game.home.score + game.away.score;
    const y = Number(margin > 0);
    wins.push({ p: sim.projection.home_win, y });
    baselines.push({ p: baselineWin, y });
    marginError += Math.abs(sim.projection.margin.mean - margin);
    totalError += Math.abs(sim.projection.combined.mean - total);
    baselineTotalError += Math.abs(baselineGoals - total);
    projectedGoals += sim.projection.combined.mean;
    observedGoals += total;
    projectedOvertime += sim.projection.regulation.tie;
    observedOvertime += Number(game.periods > 3);
    const { homeByTwo, awayByTwo, oneGoal, fourPlus, winningMargin } = finalMarginShares(sim.raw.margins);
    puckLines.push({ p: homeByTwo, y: Number(margin >= 2) }, { p: awayByTwo, y: Number(margin <= -2) });
    projectedOneGoal += oneGoal;
    observedOneGoal += Number(Math.abs(margin) === 1);
    projectedFourPlus += fourPlus;
    observedFourPlus += Number(Math.abs(margin) >= 4);
    projectedWinningMargin += winningMargin;
    observedWinningMargin += Math.abs(margin);
    if (tuneSigma) scoreSum += crps(sim.raw.margins, margin) + crps(sim.raw.combined, total);
    gameRows.push({ stat: 'margin', ...sim.projection.margin, actual: margin }, { stat: 'combined', ...sim.projection.combined, actual: total });
    for (const player of sim.projection.players) {
      const team = game[player.side];
      const line = team.players.find((row) => row.id === player.id);
      if (!line || (player.position === 'G' && starterOf(team)?.id !== player.id)) continue;
      for (const [stat, band] of Object.entries(player.stats) as [NhlStat, Band][]) {
        players.push({ key: `${player.position}:${stat}`, stat, band, actual: actualOf(line, stat) });
      }
      if (player.position === 'G') continue;
      goals.push({ p: player.goal, y: Number(line.goals > 0) });
      assists.push({ p: player.assist, y: Number(line.assists > 0) });
      points.push({ p: player.point, y: Number(line.goals + line.assists > 0) });
    }
  }
  return {
    gameRows, players, wins, baselines, goals, assists, points, scoreSum, marginError, totalError, baselineTotalError,
    projectedGoals, observedGoals, puckLines, projectedOneGoal, observedOneGoal, projectedOvertime, observedOvertime,
    projectedFourPlus, observedFourPlus, projectedWinningMargin, observedWinningMargin,
  };
}

function fitReplay(history: readonly NhlBoxGame[], draws: number, sigmas: readonly number[], firstFraction: number) {
  const start = Math.max(Math.floor(history.length * firstFraction), history.length - MAX_CHECKED_GAMES);
  const settings = history.length ? chooseSettings(history, start).settings : DEFAULT_SETTINGS;
  const plans = replayPlans(history, start, settings);
  const assistsPerGoal = leagueAssistsPerGoal(history);
  let best: ReturnType<typeof collectChecks> | undefined;
  let bestScore = Infinity;
  let sigma = IDENTITY_CALIBRATION.sigma;
  for (const candidate of sigmas) {
    if (!plans.length) break;
    const rows = collectChecks(plans, draws, { ...IDENTITY_CALIBRATION, sigma: candidate }, assistsPerGoal, true);
    const score = rows.scoreSum / plans.length + meanLogLoss(rows.wins, (p) => p) * 0.1;
    if (score < bestScore) {
      bestScore = score;
      best = rows;
      sigma = candidate;
    }
  }
  if (!best) return { settings, calibration: IDENTITY_CALIBRATION, assistsPerGoal };
  const bias: Record<string, number> = {};
  for (const key of new Set(best.players.map((row) => row.key))) {
    const rows = best.players.filter((row) => row.key === key);
    const scale = fitBias(rows.map((row) => ({ projected: row.band.mean, actual: row.actual })));
    if (scale !== 1) bias[key] = scale;
  }
  const spread: NhlCalibration['spread'] = {};
  for (const stat of ['margin', 'combined'] as const) spread[stat] = fitSpread(best.gameRows.filter((row) => row.stat === stat));
  for (const stat of NHL_STATS) {
    const rows = best.players.filter((row) => row.stat === stat).map(({ key, band, actual }) => {
      const scale = bias[key] ?? 1;
      return { stat, actual, p10: band.p10 * scale, p50: band.p50 * scale, p90: band.p90 * scale };
    });
    if (rows.length) spread[stat] = fitSpread(rows);
  }
  const calibration = { sigma, temperature: 1, bias, spread, goal: fitPlattMap(best.goals), point: fitPlattMap(best.points), assist: fitPlattMap(best.assists) };
  return { settings, calibration, assistsPerGoal };
}

/** Score one later block with settings, rate noise and calibration frozen on earlier dates. Refit for future slates separately. */
export function walkForward(games: readonly NhlBoxGame[], draws = 800, sigmas: readonly number[] = [0.05, 0.15, 0.25], firstFraction = 0.25): WalkForwardResult {
  const ordered = games.filter((game) => game.season_type === 2 || game.season_type === 3).sort((a, b) => a.start_time.localeCompare(b.start_time));
  const tied = ordered.find((game) => game.home.score === game.away.score);
  if (tied) throw new Error(`Tied NHL final for ${tied.id}`);
  let first = Math.max(Math.floor(ordered.length * firstFraction), ordered.length - MAX_CHECKED_GAMES);
  // Keep an entire game day on one side of the boundary.
  while (first > 0 && first < ordered.length && chicagoDate(new Date(ordered[first - 1]!.start_time)) === chicagoDate(new Date(ordered[first]!.start_time))) first += 1;
  const frozen = fitReplay(ordered.slice(0, first), draws, sigmas, firstFraction);
  const plans = replayPlans(ordered, first, frozen.settings);
  const checks = collectChecks(plans, draws, frozen.calibration, frozen.assistsPerGoal, false);
  const served = fitReplay(ordered, draws, sigmas, firstFraction);
  const coverage: WalkForwardResult['coverage'] = {};
  const mae: WalkForwardResult['mae'] = {};
  for (const stat of ['margin', 'combined'] as const) {
    // The bands already carry the frozen range scale, so compare their published, rounded ends directly.
    coverage[stat] = Number(coverageAt(checks.gameRows.filter((row) => row.stat === stat), 1).toFixed(3));
  }
  for (const stat of NHL_STATS) {
    const rows = checks.players.filter((row) => row.stat === stat);
    if (!rows.length) continue;
    coverage[stat] = Number(coverageAt(rows.map((row) => ({ stat, ...row.band, actual: row.actual })), 1).toFixed(3));
    mae[stat] = Number((rows.reduce((sum, row) => sum + Math.abs(row.band.mean - row.actual), 0) / rows.length).toFixed(3));
  }
  const count = plans.length;
  const averages = (projected: number, observed: number) => ({
    projected: Number((projected / Math.max(1, count)).toFixed(3)),
    observed: Number((observed / Math.max(1, count)).toFixed(3)),
  });
  return {
    games: count,
    from: count ? chicagoDate(new Date(plans[0]!.game.start_time)) : null,
    through: count ? chicagoDate(new Date(plans[count - 1]!.game.start_time)) : null,
    winBrier: Number(brier(checks.wins).toFixed(4)),
    baselineBrier: Number(brier(checks.baselines).toFixed(4)),
    winLogLoss: Number(meanLogLoss(checks.wins, (p) => p).toFixed(4)),
    marginMae: Number((checks.marginError / count).toFixed(3)),
    combinedMae: Number((checks.totalError / count).toFixed(3)),
    baselineCombinedMae: Number((checks.baselineTotalError / count).toFixed(3)),
    meanGoals: { projected: checks.projectedGoals / count, observed: checks.observedGoals / count },
    puckLineBrier: Number(brier(checks.puckLines).toFixed(4)),
    oneGoal: averages(checks.projectedOneGoal, checks.observedOneGoal),
    fourPlus: averages(checks.projectedFourPlus, checks.observedFourPlus),
    winningMargin: averages(checks.projectedWinningMargin, checks.observedWinningMargin),
    overtime: averages(checks.projectedOvertime, checks.observedOvertime),
    coverage, mae,
    playerRows: checks.goals.length,
    goalBrier: Number(brier(checks.goals).toFixed(4)),
    pointBrier: Number(brier(checks.points).toFixed(4)),
    settings: served.settings,
    calibration: served.calibration,
  };
}

export function nhlSeed(gameId: string): number {
  return fnv1a(`nhl:${gameId}`);
}

/** The calibration as published. `ranges` is `spread`: the feed rejects any key named like a sportsbook term. */
export interface PublishedNhlCalibration {
  sigma: number;
  temperature: number;
  goal: { a: number; b: number };
  point: { a: number; b: number };
  assist: { a: number; b: number };
  ranges: Partial<Record<NhlStat | 'margin' | 'combined', number>>;
  bias: Record<string, number>;
}

export function publishCalibration(calibration: NhlCalibration): PublishedNhlCalibration {
  return {
    sigma: calibration.sigma,
    temperature: calibration.temperature,
    goal: { ...calibration.goal },
    point: { ...calibration.point },
    assist: { ...calibration.assist },
    ranges: { ...calibration.spread },
    bias: { ...calibration.bias },
  };
}

export function readCalibration(published: PublishedNhlCalibration): NhlCalibration {
  return {
    sigma: published.sigma,
    temperature: published.temperature,
    goal: { ...published.goal },
    point: { ...published.point },
    assist: { ...published.assist },
    spread: { ...published.ranges },
    bias: { ...published.bias },
  };
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** A plan rounded for publication. Four decimals keep a draw within a hair of the build's. */
export function publishPlan(plan: TeamPlan): TeamPlan {
  return {
    abbr: plan.abbr,
    goals: round4(plan.goals),
    shots: round4(plan.shots),
    savePct: round4(plan.savePct),
    skaters: plan.skaters.map((skater) => ({
      id: skater.id,
      name: skater.name,
      position: skater.position,
      status: skater.status,
      play: round4(skater.play),
      toi: round4(skater.toi),
      shotShare: round4(skater.shotShare),
      shPct: round4(skater.shPct),
      assistShare: round4(skater.assistShare),
      blocks: round4(skater.blocks),
    })),
    goalies: plan.goalies.map((goalie) => ({ id: goalie.id, name: goalie.name, status: goalie.status, start: round4(goalie.start), savePct: round4(goalie.savePct) })),
  };
}
