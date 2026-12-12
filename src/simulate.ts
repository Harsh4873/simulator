import {
  createLeaderAccumulator,
  finalizeGameLeaders,
  recordGameLeaders,
  type GameLeaders,
} from './game-leaders.ts';
import { nextReplacementPlayer } from './personnel.ts';
import { availablePlayer, fillThinRoster, healthyReserve, InsufficientRosterError, relaxMinuteCaps } from './roster-capacity.ts';
import {discreteRead,summarizeDistribution,type DistributionSummary} from './distributions.ts';
import { conditionalParticipants } from './availability.ts';
import { validateGame } from './validate-card.ts';
import { drawPossessions } from './possessions.ts';
import { typicalityBucket, winCounts, type TypicalityBucket, type WinCounts } from './display.ts';
import type { RateGame, RatePlayer } from './types.ts';
import { binomial, gamma, gammaMean1, iterationSeed, mulberry32, normal, poisson, type Rng } from './rng.ts';
import { sampleMinutesRatio, type MinutesAllocation, type MinutesSpread } from './role-model.ts';

export const ITERATIONS = 10000;
export const REGULATION_MINUTES = 240;
export const OT_PERIOD_MINUTES = 25;
export const DIRICHLET_KAPPA = 80;
export const STARTER_MINUTE_SD = 2;
export const ROTATION_MINUTE_SD = 4;
export const BENCH_MINUTE_SD = 6;
export const MAX_MINUTES_CV = 1;
export const PLAY_PRIOR_STRENGTH = 6;
export const CAMEO_MINUTE_CAP = 12;
export const QUESTIONABLE_SIGMA = 0.35;
export const TEAM_SHOCK_SIGMA = 0.06;
export const PHI_FGA = 10;
export const PHI_FTA = 8;
export const PHI_REB = 8;
export const PHI_AST = 8;
export const UNOBSERVED_MAX_GAMES = 3;
export const UNOBSERVED_PLAY_PROBABILITY = 0.2;
export const UNOBSERVED_MINUTE_CAP = 12;
export const PLAYER_CAP_REGULATION = 48;
/**
 * How far a player's expected regulation minutes may stretch past his role when teammates sit: twelve more minutes or
 * 1.6 times the role, whichever is larger. Rescaling a short-handed rotation to 240 without it gave three 20-minute
 * reserves 42 to 44 minutes each on a night seven teammates were out, when a team in that spot plays nine or ten men.
 */
export const ROLE_STRETCH_MINUTES = 12;
export const ROLE_STRETCH_RATIO = 1.6;
export const PLAYER_CAP_PER_OT = 5;
export const MAX_OT_PERIODS = 8;

export interface PointsBand {
  p05: number;
  p10: number;
  p50: number;
  p90: number;
  p95: number;
}

export interface DrawnPlayer {
  minute_cap_relaxed?: true;
  fouls?:number;
  foul_out_minute?:number;
  ft_retained?:number;
  ft_bonus?:number;
  athlete_id: string;
  name: string;
  team_id: string;
  injury_status: string;
  minutes_weight: 0 | 1;
  thin_sample: boolean;
  games: number;
  games_2026: number;
  games_2027: number;
  shooting_games: number;
  replacement_level?: true;
  minutes_restriction?:number|null;
  min: number;
  fgm: number;
  fga: number;
  tpm: number;
  tpa: number;
  ftm: number;
  fta: number;
  pts: number;
  reb: number;
  ast: number;
  stl?: number;
  blk?: number;
  tov?: number;
  orb?: number;
  drb?: number;
  ft_possession_trips?:number;
  ft_and_one?:number;
  ft_technical?:number;
}

export interface Draw {
  overtime: boolean;
  budget: number;
  away: DrawnPlayer[];
  home: DrawnPlayer[];
  awayVolumeShock: number;
  homeVolumeShock: number;
}

export interface RevisedDraw extends Draw {
  relaxedMinuteCaps?: true;
  overtimePeriods: number;
  regulationAwayPts: number;
  regulationHomePts: number;
  missingShootingAthleteIds: string[];
  periodMinutes?: { away: number[]; home: number[] }[];
  possessions?: number[];
  /** Home margin at the end of quarters one to three (possession model only). */
  checkpoints?: number[];
}

export interface MarginalRead {
  percent: number;
  constant: boolean;
  mass?:number;
  bucket: TypicalityBucket;
}

export interface PlayedExpectation {
  minMean: number;
  ptsMean: number;
  rebMean: number;
  astMean: number;
  praMean: number;
  counts?: Partial<Record<'fgm'|'fga'|'tpm'|'tpa'|'ftm'|'fta'|'stl'|'blk'|'tov',number>>;
  minP10: number;
  minP90: number;
  ptsP10: number;
  ptsP90: number;
  ptsP95: number;
  rebP10: number;
  rebP90: number;
  astP10: number;
  astP90: number;
}

export interface PlayerExpectation extends PlayedExpectation {
  playRate: number;
  bands?:Partial<Record<keyof ToneSeries,PointsBand>>;
  played: PlayedExpectation | null;
}

export interface SimulatedPlayer extends DrawnPlayer {
  band: PointsBand;
  expectation?: PlayerExpectation;
  reads: {
    min: MarginalRead;
    tpm: MarginalRead;
    pts: MarginalRead;
    reb: MarginalRead;
    ast: MarginalRead;
  };
}

export interface SimulatedTeam {
  team_id: string;
  pts: number;
  band: PointsBand;
  volumeShock: number;
  pointsRead: MarginalRead;
  players: SimulatedPlayer[];
}

export interface ScenarioView {
  overtime: boolean;
  budget: number;
  overtimePeriods: number;
  regulationAwayPts: number;
  regulationHomePts: number;
  away: SimulatedTeam;
  home: SimulatedTeam;
}

export interface Simulation {
  thin_rotation?: true;
  relaxedMinuteCapDraws?: number;
  overtime: boolean;
  budget: number;
  index: number;
  upsideIndex: number;
  overtimePeriods: number;
  regulationAwayPts: number;
  regulationHomePts: number;
  missingShootingAthleteIds: string[];
  combinedTotals: number[];
  awayTotals: number[];
  homeTotals: number[];
  wins: WinCounts;
  /** Fraction of all draws that went beyond regulation. Absent in earlier cached games. */
  overtimeShare?: number;
  forecast?: MarginForecast;
  distributions?:{total:DistributionSummary;margin:DistributionSummary};
  away: SimulatedTeam;
  home: SimulatedTeam;
  upside: ScenarioView;
  playerDraws: Map<string, ToneSeries>;
  /** Most-points / rebounds / assists from the same joint draws. Absent on older published files. */
  leaders?: GameLeaders;
  /** Home points minus away points, restored in draw order for published games. */
  margins?: number[];
  /** Set on a simulation rebuilt from a published summary: it is not stored in the browser, which can fetch it again. */
  published?: true;
}

const COUNT_KEYS = ['min', 'fgm', 'fga', 'tpm', 'tpa', 'ftm', 'fta', 'pts', 'reb', 'ast'] as const;

interface SquadState {
  lines: DrawnPlayer[];
  volumeShock: number;
}

function byAthleteId(a: { athlete_id: string }, b: { athlete_id: string }): number {
  if (a.athlete_id < b.athlete_id) return -1;
  if (a.athlete_id > b.athlete_id) return 1;
  return 0;
}

export function isUnobservedProfile(player: {
  minutes_weight: number;
  shooting_games: number;
  games: number;
  replacement_level?: true;
}): boolean {
  if (player.replacement_level) return false;
  return player.minutes_weight !== 0 && player.shooting_games === 0 && player.games < UNOBSERVED_MAX_GAMES;
}

type AppearancePlayer = Pick<
  RatePlayer,
  'minutes_weight' | 'games_2026' | 'games_2027' | 'current_team_games' | 'minutes_mean' | 'questionable_widen' | 'play_probability'
>;

export function teamGamesPlayed(roster: readonly Pick<RatePlayer, 'minutes_weight' | 'games_2027' | 'team_games'>[]): number {
  let max = 0;
  for (const player of roster) {
    max = Math.max(max, player.team_games ?? player.games_2027);
  }
  return max;
}

export function isConfirmedStarter(player: AppearancePlayer, teamGames: number): boolean {
  if (player.minutes_weight === 0 || player.questionable_widen) return false;
  if (player.minutes_mean < 24) return false;
  return teamGames >= 1 && player.games_2027 >= teamGames;
}

export function playProbability(player: AppearancePlayer, teamGames: number): number {
  if (player.minutes_weight === 0) return 0;
  if (player.play_probability !== undefined) return player.play_probability;
  if (isConfirmedStarter(player, teamGames)) return 1;
  const games = Math.max(teamGames, player.games_2027);
  let priorMean = 0.12;
  if (player.games_2026 >= 40 || (player.games_2026 >= 20 && player.minutes_mean >= 24)) priorMean = 0.85;
  else if (player.games_2026 >= 10 && player.minutes_mean >= 20) priorMean = 0.35;
  let probability = (player.games_2027 + priorMean * PLAY_PRIOR_STRENGTH) / (games + PLAY_PRIOR_STRENGTH);
  if (!player.questionable_widen && games >= 2 && player.games_2027 >= games) return 1;
  if (player.questionable_widen) probability *= 0.5;
  return Math.min(1, Math.max(0, probability));
}

export function conditionalMinutes(player: AppearancePlayer): number {
  if (player.minutes_weight === 0) return 0;
  if ((player.current_team_games ?? player.games_2027) === 0 && player.games_2026 < 20) return Math.min(player.minutes_mean, CAMEO_MINUTE_CAP);
  return Math.max(0, player.minutes_mean);
}

function cameo(player: Pick<RatePlayer, 'games_2026' | 'games_2027' | 'minutes_weight' | 'shooting_games' | 'replacement_level'>): boolean {
  if (player.replacement_level) return false;
  return (
    player.minutes_weight !== 0 &&
    player.games_2027 === 0 &&
    player.games_2026 < 20 &&
    player.shooting_games === 0
  );
}

export function quantile(sortedAsc: number[], p: number): number {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  const index = Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1));
  return sortedAsc[index];
}

export function percentileDrawIndex(combined: number[], percentile = 0.95): number {
  if (combined.length === 0) return 0;
  const sorted = combined.slice().sort((a, b) => a - b);
  const threshold = quantile(sorted, percentile);
  let best = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < combined.length; index += 1) {
    const distance = combined[index] - threshold;
    if (distance < 0 || distance >= bestDistance) continue;
    bestDistance = distance;
    best = index;
  }
  return best;
}

export interface MarginForecast {
  awayMean: number;
  homeMean: number;
  marginMean: number;
  marginMedian: number;
  totalMedian: number;
  awayBy10: number;
  awayBy20: number;
  homeBy10: number;
  homeBy20: number;
}

export function representativeIndex(away: ArrayLike<number>, home: ArrayLike<number>): number {
  const count = away.length;
  if (count === 0) return 0;
  let awaySum = 0;
  let homeSum = 0;
  for (let index = 0; index < count; index += 1) {
    awaySum += away[index];
    homeSum += home[index];
  }
  const awayMean = awaySum / count;
  const homeMean = homeSum / count;
  let best = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < count; index += 1) {
    const distance = (away[index] - awayMean) ** 2 + (home[index] - homeMean) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

export function marginForecast(away: ArrayLike<number>, home: ArrayLike<number>): MarginForecast {
  const count = away.length;
  const margins: number[] = [];
  const totals: number[] = [];
  let awaySum = 0;
  let homeSum = 0;
  let away10 = 0;
  let away20 = 0;
  let home10 = 0;
  let home20 = 0;
  for (let index = 0; index < count; index += 1) {
    const margin = home[index] - away[index];
    margins.push(margin);
    totals.push(away[index] + home[index]);
    awaySum += away[index];
    homeSum += home[index];
    if (margin <= -10) away10 += 1;
    if (margin <= -20) away20 += 1;
    if (margin >= 10) home10 += 1;
    if (margin >= 20) home20 += 1;
  }
  const sortedMargins = margins.slice().sort((a, b) => a - b);
  const sortedTotals = totals.slice().sort((a, b) => a - b);
  return {
    awayMean: count === 0 ? 0 : awaySum / count,
    homeMean: count === 0 ? 0 : homeSum / count,
    marginMean: count === 0 ? 0 : (homeSum - awaySum) / count,
    marginMedian: count === 0 ? 0 : quantile(sortedMargins, 0.5),
    totalMedian: count === 0 ? 0 : quantile(sortedTotals, 0.5),
    awayBy10: count === 0 ? 0 : away10 / count,
    awayBy20: count === 0 ? 0 : away20 / count,
    homeBy10: count === 0 ? 0 : home10 / count,
    homeBy20: count === 0 ? 0 : home20 / count,
  };
}

export function closestIndex(combined: number[]): number {
  const sorted = combined.slice().sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < combined.length; i += 1) {
    const distance = Math.abs(combined[i] - median);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

export function shownDrawIndex(baseSeed: number, iterations: number): number {
  return iterationSeed(baseSeed >>> 0, iterations) % iterations;
}

export function largestRemainder(rows: { athlete_id: string; raw: number }[], budget: number): number[] {
  const floors = rows.map((row) => Math.floor(Math.max(0, row.raw)));
  let leftover = budget - floors.reduce((sum, value) => sum + value, 0);
  const order = rows.map((row, index) => ({
    index,
    athlete_id: row.athlete_id,
    fraction: Math.max(0, row.raw) - Math.floor(Math.max(0, row.raw)),
  }));
  order.sort((a, b) => {
    if (a.fraction !== b.fraction) return b.fraction - a.fraction;
    return byAthleteId(a, b);
  });
  if (leftover < 0) throw new Error('largest remainder exceeded the minute budget');
  let cursor = 0;
  while (leftover > 0) {
    floors[order[cursor % order.length].index] += 1;
    leftover -= 1;
    cursor += 1;
  }
  return floors;
}

function restedLine(player: RatePlayer): DrawnPlayer {
  return {
    athlete_id: player.athlete_id,
    name: player.name,
    team_id: player.team_id,
    injury_status: player.injury_status,
    minutes_weight: player.minutes_weight,
    thin_sample: player.thin_sample,
    games: player.games,
    games_2026: player.games_2026,
    games_2027: player.games_2027,
    shooting_games: player.shooting_games,
    replacement_level: player.replacement_level,
    minutes_restriction:player.minutes_restriction,
    min: 0,
    fgm: 0,
    fga: 0,
    tpm: 0,
    tpa: 0,
    ftm: 0,
    fta: 0,
    pts: 0,
    reb: 0,
    ast: 0,
  };
}

/** The most regulation minutes a player's role is expected to stretch to tonight, before game-to-game noise. */
export function roleStretch(player: AppearancePlayer): number {
  const role = conditionalMinutes(player);
  return Math.max(role + ROLE_STRETCH_MINUTES, role * ROLE_STRETCH_RATIO);
}

/** The same limit held to the player's hard cap: what he can really supply toward the 240 minutes. */
export function stretchLimit(player: Parameters<typeof minuteCap>[0] & AppearancePlayer): number {
  return Math.min(minuteCap(player), roleStretch(player));
}

/**
 * Expected regulation minutes for the players who play. With a fitted allocation each player's share of the gap to the
 * 240-minute budget follows his role raised to the fitted power; an older card scales every role to the budget. When
 * that would push someone past his stretch limit, he is held there and the rest share what is left, and only if
 * everyone is at his limit are the limits relaxed, because the minutes have to be played by someone.
 */
export function expectedMinutes(targets: readonly number[], limits: readonly number[], budget: number, allocation?: MinutesAllocation): number[] {
  if (allocation) return shiftMinutes(targets, targets, targets.map(target => target*ALLOCATION_FLOOR), limits, budget, allocation);
  const total = targets.reduce((a,b)=>a+b,0);
  const plain = targets.map(target => total>0 ? target*budget/total : budget/targets.length);
  if (plain.every((value,i) => value <= limits[i])) return plain;
  const out = targets.map(() => 0);
  let open = targets.map((_,i) => i);
  let left = budget;
  while (open.length && left > 1e-9) {
    const weight = open.reduce((sum,i) => sum + targets[i], 0);
    const share = open.map(i => weight > 0 ? left*targets[i]/weight : left/open.length);
    const held = open.filter((i,j) => share[j] >= limits[i]);
    if (!held.length) { open.forEach((i,j) => { out[i] = share[j]; }); left = 0; break; }
    for (const i of held) { out[i] = limits[i]; left -= limits[i]; }
    open = open.filter(i => !held.includes(i));
  }
  if (left > 1e-9) {
    const sum = out.reduce((a,b)=>a+b,0);
    return out.map(value => sum > 0 ? value*budget/sum : budget/out.length);
  }
  return out;
}

/** A participant's expected minutes never fall below this share of his role when a crowded rotation is cut. */
export const ALLOCATION_FLOOR = 0.25;

/**
 * Moves minutes from `start` toward the budget by weight instead of in proportion: each open player's share of the gap
 * is his role raised to the fitted power (`add` when minutes are missing, `cut` when there are too many). A player who
 * reaches his limit (or floor) is held there and the rest share what is left. If every player is held and minutes are
 * still missing, the limits relax in proportion, because the minutes have to be played by someone.
 */
export function shiftMinutes(start: readonly number[], roles: readonly number[], floors: readonly number[], limits: readonly number[], budget: number, allocation: Pick<MinutesAllocation, 'add' | 'cut'>): number[] {
  const out = start.map((value, i) => Math.min(limits[i], Math.max(floors[i], value)));
  let left = budget - out.reduce((a,b)=>a+b,0);
  const adding = left > 0;
  let open = out.map((_,i) => i).filter(i => adding ? out[i] < limits[i] : out[i] > floors[i]);
  const exponent = adding ? allocation.add : allocation.cut;
  while (open.length && Math.abs(left) > 1e-9) {
    const weights = open.map(i => Math.max(1, roles[i]) ** exponent);
    const total = weights.reduce((a,b)=>a+b,0);
    const proposal = open.map((i,j) => out[i] + left*weights[j]/total);
    const held = open.filter((i,j) => adding ? proposal[j] >= limits[i] : proposal[j] <= floors[i]);
    if (!held.length) { open.forEach((i,j) => { out[i] = proposal[j]; }); left = 0; break; }
    for (const i of held) { const bound = adding ? limits[i] : floors[i]; left -= bound - out[i]; out[i] = bound; }
    open = open.filter(i => !held.includes(i));
  }
  if (Math.abs(left) > 1e-9) {
    const sum = out.reduce((a,b)=>a+b,0);
    return out.map(value => sum > 0 ? value*budget/sum : budget/out.length);
  }
  return out;
}

function rawMinutes(players: RatePlayer[], budget: number, rng: Rng, spread?: MinutesSpread, allocation?: MinutesAllocation): number[] {
  if (players.length === 0 || !(budget > 0)) throw new InsufficientRosterError(players[0]?.team_id ?? 'unknown');
  const targets = players.map(p => conditionalMinutes(p));
  const total = targets.reduce((a,b)=>a+b,0);
  // Overtime has its own five-minute caps, so only regulation is held to the stretch limits. Hard caps (48, a reported
  // restriction, an unobserved player's 12) are applied after the noise as before, so an ordinary rotation is unchanged.
  const baselines = budget === REGULATION_MINUTES ? expectedMinutes(targets, players.map(roleStretch), budget, allocation) : null;
  return players.map((p,i) => {
    const baseline = baselines ? baselines[i] : total>0 ? targets[i]*budget/total : budget/players.length;
    if (spread && baseline > 0) {
      // Regulation minutes follow the fitted spread for this player's minutes tier: narrow and capped for starters,
      // a long low tail for reserves. One uniform draw per player keeps the stream the same length for every roster.
      let value = baseline * sampleMinutesRatio(spread, targets[i], rng());
      if(p.questionable_widen)value*=Math.exp(normal(rng)*QUESTIONABLE_SIGMA-QUESTIONABLE_SIGMA**2/2);
      return value;
    }
    // Smooth exposure noise; no 24-minute branch or athlete-ordered residual dumping.
    const sd = (p.minutes_residual_sd??(2 + 4*Math.exp(-baseline/12)))*Math.sqrt(budget/240);
    // Mean-preserving nonnegative noise: a gamma multiplier with the fitted residual SD.
    // A truncated normal would add minutes to low-minute players before the team budget is rescaled.
    const cv = baseline > 0 ? Math.min(MAX_MINUTES_CV, sd / baseline) : 0;
    let value = cv > 0 ? baseline * gammaMean1(1 / (cv * cv), rng) : baseline;
    if(p.questionable_widen)value*=Math.exp(normal(rng)*QUESTIONABLE_SIGMA-QUESTIONABLE_SIGMA**2/2);
    return value;
  });
}

function cappedMinutes(rows: { athlete_id: string; raw: number; cap: number }[], budget: number): number[] {
  if(rows.reduce((n,r)=>n+r.cap,0)<budget)throw new Error('Unrelaxed minute capacity');
  const values=rows.map(()=>0);
  let left=budget;
  let open=rows.map((_,i)=>i);
  while(open.length && left>1e-9) {
    const weight=open.reduce((n,i)=>n+Math.max(0,rows[i].raw),0);
    const proposal=open.map(i=>weight>0?left*Math.max(0,rows[i].raw)/weight:left/open.length);
    const capped=open.filter((i,j)=>proposal[j]>=rows[i].cap);
    if(!capped.length){open.forEach((i,j)=>{values[i]=proposal[j];});break;}
    for(const i of capped){values[i]=rows[i].cap;left-=rows[i].cap;}
    open=open.filter(i=>!capped.includes(i));
  }
  return largestRemainder(rows.map((r,i)=>({athlete_id:r.athlete_id,raw:values[i]})),budget);
}

interface CountingStats {
  fgm: number;
  fga: number;
  tpm: number;
  tpa: number;
  ftm: number;
  fta: number;
  pts: number;
  reb: number;
  ast: number;
}

function drawStats(player: RatePlayer, min: number, shock: number, rng: Rng): CountingStats {
  const volume = min * shock;
  const fga = poisson(volume * player.fga_per_min * gammaMean1(PHI_FGA, rng), rng);
  const tpa = binomial(fga, player.tpa_given_fga, rng);
  const tpm = binomial(tpa, player.tp_pct, rng);
  const fg2m = binomial(fga - tpa, player.fg2_pct, rng);
  const fgm = fg2m + tpm;
  const fta = poisson(volume * player.fta_per_min * gammaMean1(PHI_FTA, rng), rng);
  const ftm = binomial(fta, player.ft_pct, rng);
  const pts = 2 * (fgm - tpm) + 3 * tpm + ftm;
  const reb = poisson(volume * player.reb_per_min * gammaMean1(PHI_REB, rng), rng);
  const ast = poisson(volume * player.ast_per_min * gammaMean1(PHI_AST, rng), rng);
  return { fgm, fga, tpm, tpa, ftm, fta, pts, reb, ast };
}

function addStats(line: DrawnPlayer, stats: CountingStats, minutes: number): void {
  line.min += minutes;
  line.fgm += stats.fgm;
  line.fga += stats.fga;
  line.tpm += stats.tpm;
  line.tpa += stats.tpa;
  line.ftm += stats.ftm;
  line.fta += stats.fta;
  line.pts += stats.pts;
  line.reb += stats.reb;
  line.ast += stats.ast;
}

function teamPoints(players: DrawnPlayer[]): number {
  return players.reduce((sum, player) => sum + player.pts, 0);
}

function playingRoster(roster: RatePlayer[], playingIds: Set<string>): RatePlayer[] {
  return roster.filter((player) => playingIds.has(player.athlete_id)).sort(byAthleteId);
}

function allocate(players: RatePlayer[], caps: number[], budget: number, rng: Rng, spread?: MinutesSpread, allocation?: MinutesAllocation): number[] {
  // The allocation moves expected minutes; the drawn noise is still rescaled in proportion, which keeps each player's
  // drawn minutes centred on his expected ones.
  const raw = rawMinutes(players, budget, rng, spread, allocation);
  const minutes = cappedMinutes(
    players.map((player, index) => ({ athlete_id: player.athlete_id, raw: raw[index] ?? 0, cap: caps[index] ?? 0 })),
    budget,
  );
  if (budget !== REGULATION_MINUTES) return minutes;
  for (let i = 0; i < players.length; i++) {
    if (players[i].manual_status !== 'in' || minutes[i] > 0) continue;
    if (caps[i] < 1) throw new Error(`Cannot rule ${players[i].name} in with a cap below one minute`);
    // Give a required appearance one minute from the largest allocation with a minute to spare.
    let donor = -1;
    for (let j = 0; j < players.length; j++) {
      const floor = players[j].manual_status === 'in' ? 1 : 0;
      if (minutes[j] > floor && (donor < 0 || minutes[j] > minutes[donor])) donor = j;
    }
    if (donor < 0) throw new Error('Too many guaranteed appearances for the team minute budget');
    minutes[donor]--;
    minutes[i] = 1;
  }
  return minutes;
}

/**
 * A short-handed rotation cannot cover 240 minutes at plausible loads, so the next healthy players enter, by role
 * minutes. The availability draw alone leaves a never-used reserve on the bench even on a night when half the roster
 * is out and he has to play. A player who missed his draw on an uncertain designation stays out, as he does when a
 * foul-out empties the rotation.
 */
function fillDepleted(roster: RatePlayer[], playingIds: Set<string>): void {
  let capacity = 0;
  for (const player of roster) if (playingIds.has(player.athlete_id)) capacity += stretchLimit(player);
  if (capacity >= REGULATION_MINUTES) return;
  const bench = roster
    .filter(player => healthyReserve(player) && !playingIds.has(player.athlete_id) && stretchLimit(player) > 0)
    .sort((a,b) => b.minutes_mean - a.minutes_mean || byAthleteId(a,b));
  for (const reserve of bench) {
    playingIds.add(reserve.athlete_id);
    capacity += stretchLimit(reserve);
    if (capacity >= REGULATION_MINUTES) return;
  }
}

function drawSquad(roster: RatePlayer[], playingIds: Set<string>, rng: Rng, possessionMode = false, spread?: MinutesSpread, allocation?: MinutesAllocation): SquadState {
  const z = normal(rng);
  // Mean-1 lognormal shock shared by the team's volume rates.
  const shock = Math.exp(TEAM_SHOCK_SIGMA * z - (TEAM_SHOCK_SIGMA ** 2) / 2);
  fillDepleted(roster, playingIds);
  const playing = playingRoster(roster, playingIds);
  const originalCaps = playing.map((player) => minuteCap(player));
  const caps = relaxMinuteCaps(originalCaps, playing.map(() => 48), REGULATION_MINUTES, roster[0]?.team_id ?? 'unknown');
  const minutes = allocate(playing, caps, REGULATION_MINUTES, rng, spread, allocation);
  const lines: DrawnPlayer[] = [];
  for (let i = 0; i < playing.length; i += 1) {
    const player = playing[i];
    const stats = possessionMode ? {fgm:0,fga:0,tpm:0,tpa:0,ftm:0,fta:0,pts:0,reb:0,ast:0,stl:0,blk:0,tov:0,orb:0,drb:0} : drawStats(player, minutes[i] ?? 0, shock, rng);
    lines.push({
      ...restedLine(player),
      ...(caps[i] > originalCaps[i] ? {minute_cap_relaxed: true as const} : {}),
      minutes_weight: 1,
      min: minutes[i] ?? 0,
      ...stats,
    });
  }
  const playingSet = new Set(playing.map((player) => player.athlete_id));
  const rested = roster.filter((player) => !playingSet.has(player.athlete_id)).sort(byAthleteId);
  for (const player of rested) lines.push(restedLine(player));
  return { lines, volumeShock: shock };
}

function extendSquad(state: SquadState, roster: RatePlayer[], playingIds: Set<string>, _periods: number, rng: Rng, possessionMode = false): void {
  const byId = new Map(state.lines.map((line) => [line.athlete_id, line]));
  // Foul-outs may exhaust the sampled rotation between periods.
  const eligible = (p: RatePlayer) => availablePlayer(p) && (byId.get(p.athlete_id)?.fouls ?? 0) < 6;
  const selected = new Set([...playingIds].filter(id => roster.some(p => p.athlete_id === id)));
  for (const reserve of roster.filter(p => eligible(p) && healthyReserve(p)).sort((a,b) => b.minutes_mean-a.minutes_mean || byAthleteId(a,b))) {
    if (roster.filter(p => selected.has(p.athlete_id) && eligible(p)).length >= 5) break;
    selected.add(reserve.athlete_id);
    playingIds.add(reserve.athlete_id);
  }
  for (const reserve of roster.filter(p => eligible(p) && availablePlayer(p) && !selected.has(p.athlete_id)).sort((a,b) => b.minutes_mean-a.minutes_mean || byAthleteId(a,b))) {
    if (roster.filter(p => selected.has(p.athlete_id) && eligible(p)).length >= 5) break;
    selected.add(reserve.athlete_id);
    playingIds.add(reserve.athlete_id);
  }
  while (roster.filter(p => selected.has(p.athlete_id) && eligible(p)).length < 5) {
    const extra = nextReplacementPlayer(roster, roster[0]?.team_id ?? 'unknown');
    if (!extra) break;
    roster.push(extra);
    const line = restedLine(extra);
    line.minutes_weight = 1;
    state.lines.push(line);
    byId.set(extra.athlete_id, line);
    selected.add(extra.athlete_id);
    playingIds.add(extra.athlete_id);
  }
  const playing = playingRoster(roster, selected);
  if (playing.filter(eligible).length < 5) throw new InsufficientRosterError(roster[0]?.team_id ?? 'unknown');
  const originalCaps = playing.map((player) => {
    if (!eligible(player)) return 0;
    const current = byId.get(player.athlete_id)?.min ?? 0;
    if(player.minutes_restriction!=null)return Math.min(5,Math.max(0,player.minutes_restriction-current));
    if (minuteCap(player) === UNOBSERVED_MINUTE_CAP) return Math.min(5, Math.max(0, UNOBSERVED_MINUTE_CAP - current));
    return PLAYER_CAP_PER_OT;
  });
  const caps = relaxMinuteCaps(originalCaps, playing.map(p => eligible(p) ? 5 : 0), OT_PERIOD_MINUTES, roster[0]?.team_id ?? 'unknown');
  const extra = allocate(playing, caps, OT_PERIOD_MINUTES, rng);
  for (let i = 0; i < playing.length; i += 1) {
    const line = byId.get(playing[i].athlete_id);
    if (!line) throw new Error('Missing roster line');
    if (caps[i] > originalCaps[i]) line.minute_cap_relaxed = true;
    const minutes = extra[i] ?? 0;
    if (possessionMode) line.min += minutes;
    else addStats(line, drawStats(playing[i], minutes, state.volumeShock, rng), minutes);
  }
}

function playerCap(player: DrawnPlayer, overtimePeriods: number): number {
  if (!player.minute_cap_relaxed && (cameo(player) || isUnobservedProfile(player))) return UNOBSERVED_MINUTE_CAP;
  return PLAYER_CAP_REGULATION + PLAYER_CAP_PER_OT * overtimePeriods;
}

function validateTeam(players: DrawnPlayer[], budget: number, overtimePeriods: number): void {
  let minutes = 0;
  for (const player of players) {
    for (const key of COUNT_KEYS) {
      if (!Number.isInteger(player[key]) || player[key] < 0) {
        throw new Error('counting stat is not a non-negative integer');
      }
    }
    if (!(player.tpm <= player.tpa && player.tpa <= player.fga)) throw new Error('attempt constraint failed');
    if (player.fgm > player.fga || player.ftm > player.fta || player.tpm > player.fgm) {
      throw new Error('make constraint failed');
    }
    const pts = 2 * (player.fgm - player.tpm) + 3 * player.tpm + player.ftm;
    if (pts !== player.pts) throw new Error('points identity failed');
    if (player.min > playerCap(player, overtimePeriods)) throw new Error('player minutes exceed the cap');
    if (player.minutes_weight === 0) {
      for (const key of COUNT_KEYS) {
        if (player[key] !== 0) throw new Error('an out player drew a counting stat');
      }
    }
    minutes += player.min;
  }
  if (minutes !== budget) throw new Error('minutes do not sum to the budget');
}

function validateDraw(draw: RevisedDraw, regulationMinutes: Map<string, number>): void {
  if (draw.overtime !== draw.overtimePeriods > 0) throw new Error('overtime flag does not match the period count');
  if (draw.budget !== REGULATION_MINUTES + OT_PERIOD_MINUTES * draw.overtimePeriods) {
    throw new Error('overtime budget does not match the draw');
  }
  if ((draw.regulationAwayPts === draw.regulationHomePts) !== draw.overtime) {
    throw new Error('overtime does not match the regulation tie');
  }
  if (teamPoints(draw.away) === teamPoints(draw.home)) throw new Error('overtime did not separate the teams');
  for (const line of [...draw.away, ...draw.home]) {
    const regulation = regulationMinutes.get(`${line.team_id}:${line.athlete_id}`) ?? 0;
    const cap = line.minute_cap_relaxed ? PLAYER_CAP_REGULATION : minuteCap(line);
    if (regulation > cap) throw new Error('player minutes exceed the cap');
  }
  validateTeam(draw.away, draw.budget, draw.overtimePeriods);
  validateTeam(draw.home, draw.budget, draw.overtimePeriods);
}

function minuteCap(player: Pick<RatePlayer, 'games_2026' | 'games_2027' | 'minutes_weight' | 'shooting_games' | 'games' | 'minutes_restriction'>): number {
  if(player.minutes_restriction!=null)return Math.floor(Math.min(player.minutes_restriction,cameo(player)||isUnobservedProfile(player)?UNOBSERVED_MINUTE_CAP:48));
  if (cameo(player) || isUnobservedProfile(player)) return UNOBSERVED_MINUTE_CAP;
  return PLAYER_CAP_REGULATION;
}

function participation(away: RatePlayer[], home: RatePlayer[], rng: Rng): Set<string> {
  const playing=new Set<string>();
  for(const roster of [away,home]){
    const games=teamGamesPlayed(roster),full=roster.filter(p=>minuteCap(p)===48).sort(byAthleteId);
    const probabilities=full.map(p=>availablePlayer(p)?playProbability(p,games):0);
    const chosen=conditionalParticipants(probabilities,Math.min(5,probabilities.filter(p=>p>0).length),rng);
    full.forEach((p,i)=>{if(chosen[i])playing.add(p.athlete_id);});
    for(const p of roster.filter(p=>minuteCap(p)!==48).sort(byAthleteId))if(rng()<playProbability(p,games) && availablePlayer(p))playing.add(p.athlete_id);
    for (const reserve of roster.filter(healthyReserve).sort((a,b)=>b.minutes_mean-a.minutes_mean || byAthleteId(a,b))) {
      if (roster.filter(p=>playing.has(p.athlete_id)).length >= 5) break;
      playing.add(reserve.athlete_id);
    }
    for (const reserve of roster.filter(p=>availablePlayer(p) && !playing.has(p.athlete_id)).sort((a,b)=>b.minutes_mean-a.minutes_mean || byAthleteId(a,b))) {
      if (roster.filter(p=>playing.has(p.athlete_id)).length >= 5) break;
      playing.add(reserve.athlete_id);
    }
    if (roster.filter(p=>playing.has(p.athlete_id)).length < 5) throw new InsufficientRosterError(roster[0]?.team_id ?? 'unknown');
  }
  return playing;
}

export function drawGame(game: RateGame, rng: Rng): RevisedDraw {
  game = fillThinRoster(game);
  if(game.context)game={...game,players:game.players.map(player=>{
    if(!player.shooting_posterior)return player;
    const draw={...player};
    for(const [key,field] of [['share','tpa_given_fga'],['fg2','fg2_pct'],['tp','tp_pct'],['ft','ft_pct']] as const){const counts=player.shooting_posterior[key];if(counts&&counts.every(x=>Number.isFinite(x)&&x>0)){const a=gamma(counts[0],rng),b=gamma(counts[1],rng);draw[field]=a/(a+b);}}
    return draw;
  })};
  const awayRoster = game.players.filter((player) => player.team_id === game.away_team_id);
  const homeRoster = game.players.filter((player) => player.team_id === game.home_team_id);
  const absorbRoster = (into: RatePlayer[], extra: RatePlayer[]) => {
    const have = new Set(into.map(player => player.athlete_id));
    for (const player of extra) if (!have.has(player.athlete_id)) {
      into.push(player);
      have.add(player.athlete_id);
    }
  };
  const refillTeam = (into: RatePlayer[], teamId: string) => {
    into.length = 0;
    for (const player of game.players) if (player.team_id === teamId) into.push(player);
  };
  const playingIds = participation(awayRoster, homeRoster, rng);
  // Overtime keeps the gamma multiplier: five-minute periods have no fitted spread.
  const spread = game.context?.minutes_spread?.status === 'fitted' ? game.context.minutes_spread : undefined;
  const allocation = game.context?.minutes_allocation?.status === 'fitted' ? game.context.minutes_allocation : undefined;
  const away = drawSquad(awayRoster, playingIds, rng, !!game.context, spread, allocation);
  const home = drawSquad(homeRoster, playingIds, rng, !!game.context, spread, allocation);
  const regulationMinutes = new Map<string, number>();
  for (const line of [...away.lines, ...home.lines]) {
    regulationMinutes.set(`${line.team_id}:${line.athlete_id}`, line.min);
  }
  const periodMinutes = [{away:away.lines.map(p=>p.min),home:home.lines.map(p=>p.min)}];
  const possessions: number[] = [];
  let checkpoints: number[] | undefined;
  const pace = game.context ? Math.max(1,(game.context.away.pace+game.context.home.pace)/2 + normal(rng)*game.context.pace_sd) : 0;
  if(game.context) {
    possessions.push(Math.round(pace));
    checkpoints=drawPossessions(away.lines,home.lines,game.players,periodMinutes[0].away,periodMinutes[0].home,game.context,possessions[0],rng);
    refillTeam(awayRoster, game.away_team_id);
    refillTeam(homeRoster, game.home_team_id);
  }
  for(const line of [...away.lines,...home.lines]){regulationMinutes.set(`${line.team_id}:${line.athlete_id}`,line.min);if(line.min>0)playingIds.add(line.athlete_id);}
  let awayPts = teamPoints(away.lines);
  let homePts = teamPoints(home.lines);
  const regulationAwayPts = awayPts;
  const regulationHomePts = homePts;
  let overtimePeriods = 0;
  while (awayPts === homePts) {
    if (overtimePeriods >= MAX_OT_PERIODS) throw new Error('overtime did not separate the teams');
    overtimePeriods += 1;
    const a = new Map(away.lines.map(p=>[p.athlete_id,p.min]));
    const h = new Map(home.lines.map(p=>[p.athlete_id,p.min]));
    extendSquad(away, awayRoster, playingIds, overtimePeriods, rng, !!game.context);
    extendSquad(home, homeRoster, playingIds, overtimePeriods, rng, !!game.context);
    absorbRoster(game.players, awayRoster);
    absorbRoster(game.players, homeRoster);
    const minutes = {
      away: away.lines.map(p=>p.min-(a.get(p.athlete_id)??0)),
      home: home.lines.map(p=>p.min-(h.get(p.athlete_id)??0)),
    };
    periodMinutes.push(minutes);
    if(game.context){
      const count=Math.max(1,Math.round(pace*5/48));possessions.push(count);
      drawPossessions(away.lines,home.lines,game.players,minutes.away,minutes.home,game.context,count,rng);
      refillTeam(awayRoster, game.away_team_id);
      refillTeam(homeRoster, game.home_team_id);
    }
    for(const line of [...away.lines,...home.lines])if(line.min>0)playingIds.add(line.athlete_id);
    awayPts = teamPoints(away.lines);
    homePts = teamPoints(home.lines);
  }
  const missingShootingAthleteIds = game.players
    .filter((player) => player.shooting_games === 0 && !player.replacement_level)
    .map((player) => player.athlete_id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const draw: RevisedDraw = {
    ...([...away.lines, ...home.lines].some(p=>p.minute_cap_relaxed) ? {relaxedMinuteCaps: true as const} : {}),
    periodMinutes, possessions,
    ...(checkpoints ? { checkpoints } : {}),
    overtime: overtimePeriods > 0,
    overtimePeriods,
    budget: REGULATION_MINUTES + OT_PERIOD_MINUTES * overtimePeriods,
    regulationAwayPts,
    regulationHomePts,
    missingShootingAthleteIds,
    away: away.lines,
    home: home.lines,
    awayVolumeShock: away.volumeShock,
    homeVolumeShock: home.volumeShock,
  };
  validateDraw(draw, regulationMinutes);
  return draw;
}

function bandFrom(values: ArrayLike<number>): PointsBand {
  if (values instanceof Uint16Array) {
    const sorted = values.slice().sort();
    const q = (p: number) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]);
    return { p05: q(0.05), p10: q(0.1), p50: q(0.5), p90: q(0.9), p95: q(0.95) };
  }
  if (values instanceof Float64Array) {
    const sorted = values.slice().sort();
    const q = (p: number) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]);
    return { p05: q(0.05), p10: q(0.1), p50: q(0.5), p90: q(0.9), p95: q(0.95) };
  }
  const sorted = Array.from(values).sort((a, b) => a - b);
  return {
    p05: quantile(sorted, 0.05),
    p10: quantile(sorted, 0.1),
    p50: quantile(sorted, 0.5),
    p90: quantile(sorted, 0.9),
    p95: quantile(sorted, 0.95),
  };
}

export interface ToneSeries {
  fgm?: Uint16Array;
  fga?: Uint16Array;
  tpa?: Uint16Array;
  ftm?: Uint16Array;
  fta?: Uint16Array;
  stl?: Uint16Array;
  blk?: Uint16Array;
  tov?: Uint16Array;
  min: Uint16Array;
  tpm: Uint16Array;
  pts: Uint16Array;
  reb: Uint16Array;
  ast: Uint16Array;
}

function blankSeries(iterations: number, defensiveStats: boolean): ToneSeries {
  return {
    ...Object.fromEntries(['fgm','fga','tpa','ftm','fta',...(defensiveStats?['stl','blk','tov']:[])].map(k=>[k,new Uint16Array(iterations)])),
    min: new Uint16Array(iterations),
    tpm: new Uint16Array(iterations),
    pts: new Uint16Array(iterations),
    reb: new Uint16Array(iterations),
    ast: new Uint16Array(iterations),
  };
}

export function marginalRead(values: ArrayLike<number>, shown: number): MarginalRead {
  const {percent,mass}=discreteRead(values,shown);
  const constant=values.length>0&&mass===1;
  return {percent:Math.round(percent),mass,constant,bucket:typicalityBucket(percent,constant)};
}

function readsFor(series: ToneSeries | undefined, line: DrawnPlayer): SimulatedPlayer['reads'] {
  const empty = new Uint16Array();
  return {
    min: marginalRead(series?.min ?? empty, line.min),
    tpm: marginalRead(series?.tpm ?? empty, line.tpm),
    pts: marginalRead(series?.pts ?? empty, line.pts),
    reb: marginalRead(series?.reb ?? empty, line.reb),
    ast: marginalRead(series?.ast ?? empty, line.ast),
  };
}

const expectationCache=new WeakMap<ToneSeries,PlayerExpectation>();
function expectationFrom(series: ToneSeries | undefined): PlayerExpectation {
  if(series&&expectationCache.has(series))return expectationCache.get(series)!;
  const minutes = series ? Array.from(series.min) : [];
  const points = series ? Array.from(series.pts) : [];
  const rebounds = series ? Array.from(series.reb) : [];
  const assists = series ? Array.from(series.ast) : [];
  const count = Math.max(minutes.length, 1);
  const mean = (values: number[]) => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);
  const playedIdx = minutes.flatMap((value, index) => value > 0 ? [index] : []);
  const slice = (values: number[]) => playedIdx.map(i => values[i]);
  const minMean = mean(minutes);
  const ptsMean = mean(points);
  const rebMean = mean(rebounds);
  const astMean = mean(assists);
  const minuteBand = bandFrom(minutes);
  const pointBand = bandFrom(points);
  const playedMinutes = slice(minutes);
  const playedPoints = slice(points);
  const playedRebounds = slice(rebounds);
  const playedAssists = slice(assists);
  const playedMinuteBand = bandFrom(playedMinutes);
  const playedPointBand = bandFrom(playedPoints);
  const playedReboundBand = bandFrom(playedRebounds);
  const playedAssistBand = bandFrom(playedAssists);
  const reboundBand = bandFrom(rebounds);
  const assistBand = bandFrom(assists);
  const countMean = (key: 'fgm'|'fga'|'tpm'|'tpa'|'ftm'|'fta'|'stl'|'blk'|'tov', onlyPlayed: boolean) => {
    if (!series?.[key]) return undefined;
    const values = Array.from(series[key]!);
    return mean(onlyPlayed ? slice(values) : values);
  };
  const played:PlayedExpectation|null = playedIdx.length ? {
    counts: Object.fromEntries((['fgm','fga','tpm','tpa','ftm','fta','stl','blk','tov'] as const).filter(k=>series?.[k]!==undefined).map(k=>[k,countMean(k,true)])),
    minMean: mean(playedMinutes),
    ptsMean: mean(playedPoints),
    rebMean: mean(playedRebounds),
    astMean: mean(playedAssists),
    praMean: mean(playedPoints) + mean(playedRebounds) + mean(playedAssists),
    minP10: playedMinuteBand.p10,
    minP90: playedMinuteBand.p90,
    ptsP10: playedPointBand.p10,
    ptsP90: playedPointBand.p90,
    ptsP95: playedPointBand.p95,
    rebP10: playedReboundBand.p10,
    rebP90: playedReboundBand.p90,
    astP10: playedAssistBand.p10,
    astP90: playedAssistBand.p90,
  } : null;
  const result:PlayerExpectation={
    bands:series?Object.fromEntries(Object.entries(series).map(([key,values])=>[key,bandFrom(values)])):{},
    counts: Object.fromEntries((['fgm','fga','tpm','tpa','ftm','fta','stl','blk','tov'] as const).filter(k=>series?.[k]!==undefined).map(k=>[k,countMean(k,false)])),
    playRate: playedIdx.length / count,
    minMean,
    ptsMean,
    rebMean,
    astMean,
    praMean: ptsMean + rebMean + astMean,
    minP10: minuteBand.p10,
    minP90: minuteBand.p90,
    ptsP10: pointBand.p10,
    ptsP90: pointBand.p90,
    ptsP95: pointBand.p95,
    rebP10: reboundBand.p10,
    rebP90: reboundBand.p90,
    astP10: assistBand.p10,
    astP90: assistBand.p90,
    played,
  };
  if(series)expectationCache.set(series,result);
  return result;
}

function withReads(players: DrawnPlayer[], series: Map<string, ToneSeries>): SimulatedPlayer[] {
  return players.map((player) => {
    const stats = series.get(player.athlete_id);
    return {
      ...player,
      band: bandFrom(stats?.pts ?? new Uint16Array()),
      expectation: expectationFrom(stats),
      reads: readsFor(stats, player),
    };
  });
}

function shownTeam(
  teamId: string,
  lines: DrawnPlayer[],
  totals: Float64Array,
  volumeShock: number,
  series: Map<string, ToneSeries>,
): SimulatedTeam {
  const pts = teamPoints(lines);
  return {
    team_id: teamId,
    pts,
    band: bandFrom(totals),
    volumeShock,
    pointsRead: marginalRead(totals, pts),
    players: withReads(lines, series),
  };
}

function scenarioFrom(
  draw: RevisedDraw,
  game: RateGame,
  awayTotals: Float64Array,
  homeTotals: Float64Array,
  series: Map<string, ToneSeries>,
): ScenarioView {
  return {
    overtime: draw.overtime,
    budget: draw.budget,
    overtimePeriods: draw.overtimePeriods,
    regulationAwayPts: draw.regulationAwayPts,
    regulationHomePts: draw.regulationHomePts,
    away: shownTeam(game.away_team_id, draw.away, awayTotals, draw.awayVolumeShock, series),
    home: shownTeam(game.home_team_id, draw.home, homeTotals, draw.homeVolumeShock, series),
  };
}

export function simulate(game: RateGame, baseSeed: number, iterations = ITERATIONS, progress?:(completed:number)=>void): Simulation {
  if (!Number.isInteger(iterations) || iterations < 1) throw new Error('iterations must be a positive integer');
  game = fillThinRoster(game);
  validateGame(game);
  for(const team of [game.away_team_id,game.home_team_id])if(!game.players.some(p=>p.team_id===team&&p.minutes_weight!==0&&((p.fga_per_min>0&&(p.fg2_pct>0||p.tp_pct>0))||(p.fta_per_min>0&&p.ft_pct>0))))throw new Error('Forecast unavailable: no scoring support');
  const seed = baseSeed >>> 0;
  const awayTotals = new Float64Array(iterations);
  const homeTotals = new Float64Array(iterations);
  const series = new Map<string, ToneSeries>();
  const leaderAcc = createLeaderAccumulator(game.players);
  for (const player of game.players) series.set(player.athlete_id, blankSeries(iterations, !!game.context && player.stl_per_min !== undefined && player.blk_per_min !== undefined && player.tov_per_min !== undefined));
  const combinedTotals = new Array<number>(iterations);

  let relaxedMinuteCapDraws = 0;
  let overtimeDraws = 0;
  for (let index = 0; index < iterations; index += 1) {
    if(index%250===0)progress?.(index);
    const draw = drawGame(game, mulberry32(iterationSeed(seed, index)));
    if (draw.relaxedMinuteCaps) relaxedMinuteCapDraws++;
    if (draw.overtime) overtimeDraws++;
    const awayPts = teamPoints(draw.away);
    const homePts = teamPoints(draw.home);
    awayTotals[index] = awayPts;
    homeTotals[index] = homePts;
    combinedTotals[index] = awayPts + homePts;
    for (const line of [...draw.away, ...draw.home]) {
      const bucket = series.get(line.athlete_id);
      if (!bucket) continue;
      for(const key of ['fgm','fga','tpa','ftm','fta','stl','blk','tov'] as const) if(bucket[key]) bucket[key]![index] = line[key] ?? 0;
      bucket.min[index] = line.min;
      bucket.tpm[index] = line.tpm;
      bucket.pts[index] = line.pts;
      bucket.reb[index] = line.reb;
      bucket.ast[index] = line.ast;
    }
    recordGameLeaders([...draw.away, ...draw.home], leaderAcc);
  }

  const index = representativeIndex(awayTotals, homeTotals);
  const forecast = marginForecast(awayTotals, homeTotals);
  const upsideIndex = percentileDrawIndex(combinedTotals, 0.95);
  const chosen = scenarioFrom(drawGame(game, mulberry32(iterationSeed(seed, index))), game, awayTotals, homeTotals, series);
  const upside = scenarioFrom(
    drawGame(game, mulberry32(iterationSeed(seed, upsideIndex))),
    game,
    awayTotals,
    homeTotals,
    series,
  );
  return {
    ...(game.thin_rotation ? {thin_rotation: true as const} : {}),
    ...(relaxedMinuteCapDraws ? {relaxedMinuteCapDraws} : {}),
    overtime: chosen.overtime,
    budget: chosen.budget,
    index,
    upsideIndex,
    overtimePeriods: chosen.overtimePeriods,
    regulationAwayPts: chosen.regulationAwayPts,
    regulationHomePts: chosen.regulationHomePts,
    missingShootingAthleteIds: game.players
      .filter((player) => player.shooting_games === 0 && !player.replacement_level)
      .map((player) => player.athlete_id)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    combinedTotals,
    awayTotals: Array.from(awayTotals),
    homeTotals: Array.from(homeTotals),
    wins: winCounts(awayTotals, homeTotals),
    overtimeShare: overtimeDraws / iterations,
    forecast,
    distributions:{total:summarizeDistribution(combinedTotals),margin:summarizeDistribution(homeTotals.map((v,i)=>v-awayTotals[i]))},
    away: chosen.away,
    home: chosen.home,
    upside,
    playerDraws: series,
    leaders: finalizeGameLeaders(leaderAcc, iterations),
  };
}
