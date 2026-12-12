import { frozenFields, frozenTag } from '../feed-freeze.ts';
import { bookLine, whole } from '../format.ts';
import { chicagoDate, formatTip, shiftChicagoDate } from '../date.ts';
import { paletteStyle } from '../display.ts';
import {
  banned,
  BASELINE_CHIP,
  chip,
  DAY,
  laterTitle,
  projectionOf,
  sideMarkup,
  sideOf,
  STATUSES,
  textOfTime,
  tipClock,
  type FeedProjection,
  type FeedSide,
  type FeedStatus,
} from '../feed.ts';
import { escapeHtml } from '../slate.ts';
import type { NhlScoringVersion, PublishedNhlCalibration, TeamPlan } from './projection.ts';

/**
 * The published NHL slate: every game of today and yesterday in Chicago time and the next day's, each with its
 * simulated team result and player lines. Like the NFL file, it carries no price, spread or total from any book.
 */

export const NHL_FEED_STATS = ['shots', 'goals', 'assists', 'points', 'blocks', 'saves', 'goals_against'] as const;
export type NhlFeedStat = (typeof NHL_FEED_STATS)[number];

export interface NhlBand {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
}

/** The share of simulated games (the ones he played) at each whole value, starting at `lo`. */
export interface NhlDist {
  lo: number;
  p: number[];
}

/** One of a team's recent finished games, for a player's game log. */
export interface NhlRecentGame {
  date: string;
  opp: string;
  home: boolean;
}

export interface NhlFeedPlayer {
  id: string;
  name: string;
  side: 'away' | 'home';
  /** C, W, D or G. */
  position: string;
  status: string | null;
  /** Share of draws he dressed, or for a goalie, started. */
  play: number;
  stats: Partial<Record<NhlFeedStat, NhlBand>>;
  /** Chances of a goal, a point and an assist when he plays. Goalies carry zeros. */
  goal: number;
  point: number;
  assist: number;
  /** What he recorded, once the game is final. */
  actual?: Partial<Record<NhlFeedStat, number>> | null;
  /** Histograms of the simulated games he played, per stat. */
  dist?: Partial<Record<NhlFeedStat, NhlDist>>;
  /** His value in each of his team's recent games (the sim's `recent` list for his side); null when he did not play. */
  recent?: Partial<Record<NhlFeedStat, (number | null)[]>>;
}

export interface NhlFeedSim {
  draws: number;
  away_goals: NhlBand;
  home_goals: NhlBand;
  away_shots: NhlBand;
  home_shots: NhlBand;
  /** Home minus away, final score. */
  margin: NhlBand;
  /** Both teams' final scores. */
  combined: NhlBand;
  home_win: number;
  /** After sixty minutes. */
  regulation: { home: number; tie: number; away: number };
  players: NhlFeedPlayer[];
  /** Each side's recent finished games before this one, oldest first. */
  recent?: { away: NhlRecentGame[]; home: NhlRecentGame[] };
  /** What the page needs to play the game itself: both team plans and the calibration. Older files omit it. */
  plan?: NhlFeedPlan | null;
}

export interface NhlFeedPlan {
  /** Plans issued before v5 have no scoring marker and replay the v4 score effects. */
  scoring?: NhlScoringVersion;
  postseason?: boolean;
  neutral: boolean;
  home: TeamPlan;
  away: TeamPlan;
  calibration: PublishedNhlCalibration;
  assists_per_goal: number;
}

export interface NhlFeedGame {
  id: string;
  /** Generation time of the pre-start forecast this card still shows, once the game has started. */
  frozen_at?: string;
  /** Started with no saved pre-start forecast. */
  rebuilt?: true;
  start_time: string;
  status: FeedStatus;
  away: FeedSide;
  home: FeedSide;
  venue: string | null;
  neutral_site: boolean;
  /** "OT" or "SO" once a game ended past regulation. */
  ended: 'OT' | 'SO' | null;
  projection: FeedProjection | null;
  projection_note: string;
  sim: NhlFeedSim | null;
}

export interface NhlFeedValidation {
  games: number;
  from: string | null;
  through: string | null;
  win_brier: number;
  /** The same games with only the home side's past share of wins, for scale. */
  baseline_brier: number;
  margin_mae: number;
  combined_mae: number;
  baseline_combined_mae?: number;
  mean_goals?: { projected: number; observed: number };
  overtime?: { projected: number; observed: number };
  one_goal?: { projected: number; observed: number };
  four_plus?: { projected: number; observed: number };
  winning_margin?: { projected: number; observed: number };
  goal_brier: number;
  point_brier: number;
  coverage: Partial<Record<NhlFeedStat | 'margin' | 'combined', number>>;
  mae: Partial<Record<NhlFeedStat, number>>;
}

export interface NhlFeedModel {
  fitted: boolean;
  name: string;
  note: string;
  validation: NhlFeedValidation | null;
}

export interface NhlFeedSlate {
  sport: 'nhl';
  source: string;
  generated_at: string;
  timezone: 'America/Chicago';
  dates: [string, string];
  games: NhlFeedGame[];
  later: NhlFeedGame[];
  model: NhlFeedModel;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const chance = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const STAT_SET = new Set<string>(NHL_FEED_STATS);
const POSITIONS = new Set(['C', 'W', 'D', 'G']);

function bandOf(value: unknown): NhlBand | null {
  const row = record(value);
  if (!row || !finite(row.mean) || !finite(row.p10) || !finite(row.p50) || !finite(row.p90)) return null;
  if (!(row.p10 <= row.p50 + 1e-9 && row.p50 <= row.p90 + 1e-9)) return null;
  return { mean: row.mean, p10: row.p10, p50: row.p50, p90: row.p90 };
}

function statMap<T>(value: unknown, read: (item: unknown) => T | null, extra: readonly string[] = []): Partial<Record<NhlFeedStat, T>> | null {
  const row = record(value);
  if (!row) return null;
  const out: Record<string, T> = {};
  for (const [key, item] of Object.entries(row)) {
    if (!STAT_SET.has(key) && !extra.includes(key)) return null;
    const parsed = read(item);
    if (parsed === null) return null;
    out[key] = parsed;
  }
  return out as Partial<Record<NhlFeedStat, T>>;
}

function distOf(value: unknown): NhlDist | null {
  const row = record(value);
  if (!row || !Number.isInteger(row.lo) || (row.lo as number) < 0 || !Array.isArray(row.p) || !row.p.length || row.p.length > 120) return null;
  if (!row.p.every((item) => chance(item))) return null;
  return { lo: row.lo as number, p: row.p as number[] };
}

function recentValues(value: unknown): (number | null)[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  return value.every((item) => item === null || (finite(item) && item >= 0)) ? (value as (number | null)[]) : null;
}

function recentGames(value: unknown): NhlRecentGame[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const out: NhlRecentGame[] = [];
  for (const item of value) {
    const row = record(item);
    const opp = text(row?.opp);
    if (!row || typeof row.date !== 'string' || !DAY.test(row.date) || !opp || typeof row.home !== 'boolean') return null;
    out.push({ date: row.date, opp, home: row.home });
  }
  return out;
}

function playerOf(value: unknown): NhlFeedPlayer | null {
  const row = record(value);
  const id = text(row?.id);
  const name = text(row?.name);
  const position = text(row?.position);
  if (!row || !id || !name || !position || !POSITIONS.has(position) || (row.side !== 'away' && row.side !== 'home')) return null;
  if (!chance(row.play) || !chance(row.goal) || !chance(row.point) || !chance(row.assist)) return null;
  if (row.status !== null && text(row.status) === null) return null;
  const stats = statMap(row.stats, bandOf);
  if (!stats) return null;
  let actual: NhlFeedPlayer['actual'];
  if (row.actual !== undefined) {
    actual = row.actual === null ? null : statMap(row.actual, (item) => (finite(item) ? item : null));
    if (row.actual !== null && actual === null) return null;
  }
  let dist: NhlFeedPlayer['dist'];
  if (row.dist !== undefined) {
    dist = statMap(row.dist, distOf) ?? undefined;
    if (!dist) return null;
  }
  let recent: NhlFeedPlayer['recent'];
  if (row.recent !== undefined) {
    recent = statMap(row.recent, recentValues) ?? undefined;
    if (!recent) return null;
  }
  return {
    id,
    name,
    side: row.side,
    position,
    status: row.status === null ? null : text(row.status),
    play: row.play,
    stats,
    goal: row.goal,
    point: row.point,
    assist: row.assist,
    ...(actual !== undefined ? { actual } : {}),
    ...(dist ? { dist } : {}),
    ...(recent ? { recent } : {}),
  };
}

const within = (value: unknown, lo: number, hi: number): value is number => finite(value) && value >= lo && value <= hi;
const SKATER_SPOTS = new Set(['C', 'W', 'D']);
const CALIBRATED = new Set<string>([...NHL_FEED_STATS, 'margin', 'combined']);

function teamPlanOf(value: unknown): TeamPlan | null {
  const row = record(value);
  const abbr = text(row?.abbr);
  if (!row || !abbr || !Array.isArray(row.skaters) || !Array.isArray(row.goalies) || row.skaters.length > 40 || row.goalies.length > 4) return null;
  if (!within(row.goals, 0, 12) || !within(row.shots, 0, 80) || !chance(row.savePct)) return null;
  const skaters: TeamPlan['skaters'] = [];
  for (const item of row.skaters) {
    const skater = record(item);
    const id = text(skater?.id);
    const name = text(skater?.name);
    if (!skater || !id || !name || typeof skater.position !== 'string' || !SKATER_SPOTS.has(skater.position)) return null;
    if (skater.status !== null && text(skater.status) === null) return null;
    if (!chance(skater.play) || !within(skater.toi, 0, 40) || !chance(skater.shotShare) || !chance(skater.shPct) || !chance(skater.assistShare) || !within(skater.blocks, 0, 10)) return null;
    skaters.push({
      id,
      name,
      position: skater.position as TeamPlan['skaters'][number]['position'],
      status: skater.status === null ? null : text(skater.status),
      play: skater.play,
      toi: skater.toi,
      shotShare: skater.shotShare,
      shPct: skater.shPct,
      assistShare: skater.assistShare,
      blocks: skater.blocks,
    });
  }
  const goalies: TeamPlan['goalies'] = [];
  for (const item of row.goalies) {
    const goalie = record(item);
    const id = text(goalie?.id);
    const name = text(goalie?.name);
    if (!goalie || !id || !name || !chance(goalie.start) || !chance(goalie.savePct)) return null;
    if (goalie.status !== null && text(goalie.status) === null) return null;
    goalies.push({ id, name, status: goalie.status === null ? null : text(goalie.status), start: goalie.start, savePct: goalie.savePct });
  }
  return { abbr, goals: row.goals, shots: row.shots, savePct: row.savePct, skaters, goalies };
}

function plattOf(value: unknown): { a: number; b: number } | null {
  const row = record(value);
  return row && finite(row.a) && finite(row.b) ? { a: row.a, b: row.b } : null;
}

function calibrationOf(value: unknown): PublishedNhlCalibration | null {
  const row = record(value);
  const ranges = record(row?.ranges);
  const bias = record(row?.bias);
  const goal = plattOf(row?.goal);
  const point = plattOf(row?.point);
  const assist = plattOf(row?.assist);
  if (!row || !ranges || !bias || !goal || !point || !assist || !within(row.sigma, 0, 2) || !within(row.temperature, 0.1, 5)) return null;
  const rangeOut: PublishedNhlCalibration['ranges'] = {};
  for (const [key, item] of Object.entries(ranges)) {
    if (!CALIBRATED.has(key) || !within(item, 0.1, 5)) return null;
    rangeOut[key as NhlFeedStat] = item;
  }
  const biasOut: Record<string, number> = {};
  for (const [key, item] of Object.entries(bias)) {
    const [position, stat] = key.split(':');
    if (!position || !stat || !POSITIONS.has(position) || !STAT_SET.has(stat) || !within(item, 0.2, 5)) return null;
    biasOut[key] = item;
  }
  return { sigma: row.sigma, temperature: row.temperature, goal, point, assist, ranges: rangeOut, bias: biasOut };
}

function planOf(value: unknown): NhlFeedPlan | null | undefined {
  if (value === null) return null;
  const row = record(value);
  if (!row || typeof row.neutral !== 'boolean' || (row.postseason !== undefined && typeof row.postseason !== 'boolean') || !within(row.assists_per_goal, 0.5, 2.5)) return undefined;
  if (row.scoring !== undefined && row.scoring !== 'v4' && row.scoring !== 'v5') return undefined;
  const home = teamPlanOf(row.home);
  const away = teamPlanOf(row.away);
  const calibration = calibrationOf(row.calibration);
  if (!home || !away || !calibration) return undefined;
  return {
    neutral: row.neutral, ...(row.postseason === undefined ? {} : { postseason: row.postseason }),
    ...(row.scoring === undefined ? {} : { scoring: row.scoring }),
    home, away, calibration, assists_per_goal: row.assists_per_goal,
  };
}

function simOf(value: unknown): NhlFeedSim | null | undefined {
  if (value === null) return null;
  const row = record(value);
  const regulation = record(row?.regulation);
  if (!row || !regulation || !Number.isInteger(row.draws) || !chance(row.home_win) || !Array.isArray(row.players)) return undefined;
  if (!chance(regulation.home) || !chance(regulation.tie) || !chance(regulation.away)) return undefined;
  const bands = ['away_goals', 'home_goals', 'away_shots', 'home_shots', 'margin', 'combined'].map((key) => bandOf(row[key]));
  if (bands.some((item) => item === null)) return undefined;
  const players: NhlFeedPlayer[] = [];
  for (const item of row.players) {
    const player = playerOf(item);
    if (!player) return undefined;
    players.push(player);
  }
  const [awayGoals, homeGoals, awayShots, homeShots, margin, combined] = bands as NhlBand[];
  let recent: NhlFeedSim['recent'];
  if (row.recent !== undefined) {
    const sides = record(row.recent);
    const away = recentGames(sides?.away);
    const home = recentGames(sides?.home);
    if (!away || !home) return undefined;
    recent = { away, home };
  }
  const plan = row.plan === undefined ? undefined : planOf(row.plan);
  if (row.plan !== undefined && plan === undefined) return undefined;
  return {
    draws: row.draws as number,
    away_goals: awayGoals!,
    home_goals: homeGoals!,
    away_shots: awayShots!,
    home_shots: homeShots!,
    margin: margin!,
    combined: combined!,
    home_win: row.home_win,
    regulation: { home: regulation.home, tie: regulation.tie, away: regulation.away },
    players,
    ...(recent ? { recent } : {}),
    ...(plan !== undefined ? { plan } : {}),
  };
}

function gameOf(value: unknown): NhlFeedGame | null {
  const row = record(value);
  if (!row) return null;
  const id = text(row.id);
  const start = text(row.start_time);
  const note = text(row.projection_note);
  const away = sideOf(row.away);
  const home = sideOf(row.home);
  const projection = projectionOf(row.projection);
  const status = row.status;
  if (!id || !start || Number.isNaN(Date.parse(start)) || typeof status !== 'string' || !STATUSES.has(status as FeedStatus)) return null;
  if (!note || !away || !home || projection === undefined || typeof row.neutral_site !== 'boolean') return null;
  if (row.ended !== null && row.ended !== 'OT' && row.ended !== 'SO') return null;
  const venue = row.venue === null ? null : text(row.venue);
  if (row.venue !== null && venue === null) return null;
  if ((status === 'scheduled' && (away.score !== null || home.score !== null)) || (status !== 'scheduled' && (away.score === null || home.score === null))) return null;
  const sim = simOf(row.sim);
  if (sim === undefined) return null;
  return {
    id,
    start_time: new Date(start).toISOString(),
    status: status as FeedStatus,
    away,
    home,
    venue,
    neutral_site: row.neutral_site,
    ended: row.ended,
    projection,
    projection_note: note,
    sim,
    ...frozenFields(row),
  };
}

function validationOf(value: unknown): NhlFeedValidation | null | undefined {
  if (value === null) return null;
  const row = record(value);
  if (!row || !Number.isInteger(row.games)) return undefined;
  for (const key of ['win_brier', 'baseline_brier', 'margin_mae', 'combined_mae', 'goal_brier', 'point_brier']) if (!finite(row[key])) return undefined;
  if (row.baseline_combined_mae !== undefined && (!finite(row.baseline_combined_mae) || row.baseline_combined_mae < 0)) return undefined;
  const keys = ['mean_goals', 'overtime', 'one_goal', 'four_plus', 'winning_margin'] as const;
  const comparisons: Pick<NhlFeedValidation, typeof keys[number]> = {};
  for (const key of keys) {
    if (row[key] === undefined) continue;
    const pair = record(row[key]);
    const max = key === 'mean_goals' || key === 'winning_margin' ? Infinity : 1;
    if (!pair || !within(pair.projected, 0, max) || !within(pair.observed, 0, max)) return undefined;
    comparisons[key] = { projected: pair.projected, observed: pair.observed };
  }
  const day = (item: unknown) => item === null || (typeof item === 'string' && DAY.test(item));
  if (!day(row.from) || !day(row.through)) return undefined;
  const coverage = statMap(row.coverage, (item) => (chance(item) ? item : null), ['margin', 'combined']);
  const mae = statMap(row.mae, (item) => (finite(item) && item >= 0 ? item : null));
  if (!coverage || !mae) return undefined;
  return {
    games: row.games as number,
    from: row.from as string | null,
    through: row.through as string | null,
    win_brier: row.win_brier as number,
    baseline_brier: row.baseline_brier as number,
    margin_mae: row.margin_mae as number,
    combined_mae: row.combined_mae as number,
    ...(row.baseline_combined_mae === undefined ? {} : { baseline_combined_mae: row.baseline_combined_mae as number }),
    ...comparisons,
    goal_brier: row.goal_brier as number,
    point_brier: row.point_brier as number,
    coverage,
    mae,
  };
}

/** Rejects a file that carries a price, spread, or total, or that does not match the NHL shape. */
export function parseNhlSlate(source: string): NhlFeedSlate | null {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  if (banned(value)) return null;
  const row = record(value);
  if (!row || row.sport !== 'nhl' || row.timezone !== 'America/Chicago' || !text(row.source)) return null;
  const generated = textOfTime(row.generated_at);
  const dates = row.dates;
  if (!generated || !Array.isArray(dates) || dates.length !== 2 || typeof dates[0] !== 'string' || typeof dates[1] !== 'string' || !DAY.test(dates[0]) || !DAY.test(dates[1])) return null;
  if (!Array.isArray(row.games) || !Array.isArray(row.later)) return null;
  const games: NhlFeedGame[] = [];
  for (const item of row.games) {
    const game = gameOf(item);
    if (!game) return null;
    games.push(game);
  }
  const later: NhlFeedGame[] = [];
  for (const item of row.later) {
    const game = gameOf(item);
    if (!game) return null;
    later.push(game);
  }
  const model = record(row.model);
  const name = text(model?.name);
  const note = text(model?.note);
  if (!model || typeof model.fitted !== 'boolean' || !name || !note) return null;
  const validation = validationOf(model.validation);
  if (validation === undefined) return null;
  return {
    sport: 'nhl',
    source: text(row.source)!,
    generated_at: generated,
    timezone: 'America/Chicago',
    dates: [dates[0], dates[1]],
    games,
    later,
    model: { fitted: model.fitted, name, note, validation },
  };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

function statusText(game: NhlFeedGame): string {
  const status = game.status === 'in_progress' ? 'In progress' : game.status.charAt(0).toUpperCase() + game.status.slice(1);
  if (game.status === 'scheduled' || game.away.score === null || game.home.score === null) return status;
  const word = game.status === 'in_progress' ? 'In progress' : game.ended ? `Final/${game.ended}` : 'Final';
  return `${word} · ${game.away.abbreviation} ${game.away.score}, ${game.home.abbreviation} ${game.home.score}`;
}

function signedMargin(sim: NhlFeedSim, game: NhlFeedGame): string {
  const mean = sim.margin.mean;
  if (Math.abs(mean) < 1) return 'Within 1 goal';
  return `${mean > 0 ? game.home.abbreviation : game.away.abbreviation} by ${whole(Math.abs(mean))}`;
}

function actualLine(player: NhlFeedPlayer, stat: NhlFeedStat): string {
  const value = player.actual?.[stat];
  return typeof value === 'number' ? `<span class="nhl-sub" data-actual>had ${escapeHtml(whole(value))}</span>` : '';
}

function skaterRow(player: NhlFeedPlayer): string {
  const shots = player.stats.shots;
  const points = player.stats.points;
  const status = player.status ? ` · ${escapeHtml(player.status)}` : '';
  const plays = player.play < 0.99 ? ` · dresses ${percent(player.play)}` : '';
  const shotCell = shots ? `${whole(shots.mean)}${actualLine(player, 'shots')}` : '–';
  const pointCell = `${escapeHtml(percent(player.point))}${points ? `<span class="nhl-sub">${whole(points.mean)} avg</span>` : ''}${actualLine(player, 'points')}`;
  return `<tr data-nhl-player="${escapeHtml(player.id)}"><th scope="row">${escapeHtml(player.name)}<span class="nhl-sub">${escapeHtml(player.position)}${status}${plays}</span></th><td>${shotCell}</td><td>${escapeHtml(percent(player.goal))}${actualLine(player, 'goals')}</td><td>${escapeHtml(percent(player.assist))}${actualLine(player, 'assists')}</td><td>${pointCell}</td></tr>`;
}

function goalieRow(player: NhlFeedPlayer): string {
  const saves = player.stats.saves;
  const against = player.stats.goals_against;
  const status = player.status ? ` · ${escapeHtml(player.status)}` : '';
  const saveCell = saves ? `${whole(saves.mean)} saves${actualLine(player, 'saves')}` : '–';
  const againstCell = against ? `${whole(against.mean)} allowed${actualLine(player, 'goals_against')}` : '';
  return `<tr data-nhl-player="${escapeHtml(player.id)}" data-goalie><th scope="row">${escapeHtml(player.name)}<span class="nhl-sub">G · starts ${escapeHtml(percent(player.play))}${status}</span></th><td colspan="2">${saveCell}</td><td colspan="2">${againstCell}</td></tr>`;
}

/** Skaters by expected points, then the goalies by how often they start. */
export function orderedPlayers(players: readonly NhlFeedPlayer[], side: 'away' | 'home'): NhlFeedPlayer[] {
  const mine = players.filter((player) => player.side === side);
  const skaters = mine.filter((player) => player.position !== 'G').sort((a, b) => (b.stats.points?.mean ?? 0) - (a.stats.points?.mean ?? 0) || a.name.localeCompare(b.name));
  const goalies = mine.filter((player) => player.position === 'G').sort((a, b) => b.play - a.play);
  return [...skaters, ...goalies];
}

function playersTable(game: NhlFeedGame, sim: NhlFeedSim): string {
  const body = (['away', 'home'] as const)
    .map((side) => {
      const rows = orderedPlayers(sim.players, side);
      if (!rows.length) return '';
      const team = side === 'away' ? game.away.abbreviation : game.home.abbreviation;
      return `<tr class="team-row"><th colspan="5" scope="rowgroup">${escapeHtml(team)}</th></tr>${rows.map((player) => (player.position === 'G' ? goalieRow(player) : skaterRow(player))).join('')}`;
    })
    .join('');
  if (!body) return '';
  return `<details class="nhl-players"><summary>Player projections</summary><table class="nhl-table"><thead><tr><th scope="col">Player</th><th scope="col">Shots</th><th scope="col">Goal</th><th scope="col">Assist</th><th scope="col">Point</th></tr></thead><tbody>${body}</tbody></table></details>`;
}

function simMarkup(game: NhlFeedGame, sim: NhlFeedSim): string {
  const awayWin = 1 - sim.home_win;
  const away = escapeHtml(game.away.abbreviation);
  const home = escapeHtml(game.home.abbreviation);
  const regulation = sim.regulation;
  return `<div class="nfl-sim nhl-sim" data-sim>
    <p class="feed-proj-score"><span class="feed-proj-label">Rounded avg goals</span><span class="feed-proj-line">${away} ${whole(sim.away_goals.mean)} · ${home} ${whole(sim.home_goals.mean)}</span></p>
    <div class="winbar feed-winbar" role="img" aria-label="Win chance ${away} ${percent(awayWin)}, ${home} ${percent(sim.home_win)}"><span class="seg seg-away" style="flex-grow: ${awayWin}"></span><span class="seg seg-home" style="flex-grow: ${sim.home_win}"></span></div>
    <p class="feed-proj-chances"><span>${away} ${percent(awayWin)}</span><span>${escapeHtml(signedMargin(sim, game))}</span><span>${home} ${percent(sim.home_win)}</span></p>
    <p class="feed-proj-range">After 60 minutes · ${away} leads ${percent(regulation.away)} · Tied ${percent(regulation.tie)} · ${home} leads ${percent(regulation.home)}</p>
    <p class="feed-proj-range">Avg total ${bookLine(sim.combined.mean)} goals · shots ${away} ${whole(sim.away_shots.mean)}, ${home} ${whole(sim.home_shots.mean)}</p>
    ${playersTable(game, sim)}
  </div>`;
}

function renderGame(game: NhlFeedGame, baseline: boolean): string {
  // The arena is not news; a neutral site is.
  const where = game.neutral_site ? 'Neutral site' : null;
  const accent = (side: FeedSide) => ({ color: side.color ?? undefined, alternate_color: side.alternate_color ?? undefined });
  // A game with a published plan reads like an NFL or NBA card: the matchup, then Simulate, which opens the box score.
  const body = game.sim?.plan
    ? `<div class="card-actions"><button type="button" data-nhl-simulate="${escapeHtml(game.id)}">Simulate</button></div>`
    : game.sim
    ? simMarkup(game, game.sim)
    : game.projection ? `<p class="status" data-projection>${escapeHtml(game.projection.summary)}</p>` : '';
  return `<article class="game-card nhl-card" data-nhl-event="${escapeHtml(game.id)}" style="${paletteStyle(accent(game.away), accent(game.home))}">
    <div class="card-top"><span class="chip chip-time">${escapeHtml(tipClock(game.start_time))}</span>${baseline && game.sim ? BASELINE_CHIP : ''}${chip(game.status)}</div>
    ${frozenTag(game, tipClock)}
    <h2 class="matchup">${sideMarkup(game.away, 'Away')}<span class="at">@</span>${sideMarkup(game.home, 'Home')}</h2>
    ${where ? `<p class="where">${escapeHtml(where)}</p>` : ''}
    ${game.status === 'scheduled' ? '' : `<p class="status">${escapeHtml(statusText(game))}</p>`}
    ${body}
  </article>`;
}

function section(title: string, games: readonly NhlFeedGame[], baseline: boolean): string {
  return `<section class="slate-day"><h2 class="slate-title">${escapeHtml(title)}</h2><div class="slate">${games.map((game) => renderGame(game, baseline)).join('')}</div></section>`;
}

export function renderNhlSlate(slate: NhlFeedSlate, now: Date): string {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const current = slate.dates[0] === yesterday && slate.dates[1] === today;
  const stale = current ? '' : `<p class="state" role="alert">This NHL slate was published for ${escapeHtml(slate.dates[0])} and ${escapeHtml(slate.dates[1])}, not the current Chicago window.</p>`;
  const publishedLater = slate.later.filter((game) => chicagoDate(new Date(game.start_time)) > slate.dates[1]);
  const games = [...slate.games, ...publishedLater].filter((game) => chicagoDate(new Date(game.start_time)) >= yesterday).sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const next = games.find((game) => game.status === 'scheduled' && Date.parse(game.start_time) > now.getTime());
  const meta = [`NHL · ${games.length} ${games.length === 1 ? 'game' : 'games'}`, next ? `next puck drop ${formatTip(next.start_time)}` : ''].filter(Boolean).join(' · ');
  const head = `<div class="feed-head"><div class="feed-titles"><p class="slate-meta">${escapeHtml(meta)}</p><p class="status captured">${escapeHtml(`Updated ${formatTip(slate.generated_at)}`)}</p></div></div>`;
  const byDate = new Map<string, NhlFeedGame[]>();
  for (const game of games) {
    const day = chicagoDate(new Date(game.start_time));
    byDate.set(day, [...(byDate.get(day) ?? []), game]);
  }
  const windowHtml = [today, yesterday].map((day) => (byDate.has(day) ? section(day === today ? 'Today' : 'Yesterday', byDate.get(day)!, !slate.model.fitted) : '')).join('');
  const later = [...byDate.entries()].filter(([day]) => day > today).map(([day, rows]) => section(laterTitle(day), rows, !slate.model.fitted)).join('');
  const empty = `<p class="state">${current ? 'No NHL games today or yesterday.' : 'This published slate has no games for today or yesterday.'}${later ? ' Upcoming games are below.' : ''}</p>`;
  const validation = slate.model.validation;
  const means = validation?.mean_goals;
  const margin = validation?.winning_margin;
  const scoring = means ? ` Average goals per game were ${means.projected.toFixed(2)} projected and ${means.observed.toFixed(2)} observed.` : '';
  const comparison = (label: string, pair: NhlFeedValidation['overtime']) => pair
    ? `<p>${label} in ${(pair.projected * 100).toFixed(1)}% of simulations and ${(pair.observed * 100).toFixed(1)}% of actual games.</p>` : '';
  const check = validation?.baseline_combined_mae !== undefined
    ? `<details class="method"><summary>How accurate is this?</summary><p>${validation.games} games, ${escapeHtml(validation.from ?? '')} to ${escapeHtml(validation.through ?? '')}.</p>
      ${comparison('Teams were tied after 60 minutes', validation.overtime)}
      ${comparison('One goal separated the teams at the finish', validation.one_goal)}
      ${comparison('The winning margin was at least four goals', validation.four_plus)}
      ${margin ? `<p>Teams won by an average of ${margin.projected.toFixed(2)} goals in simulations and ${margin.observed.toFixed(2)} goals in actual games.</p>` : ''}
      <p>Winner Brier ${validation.win_brier.toFixed(3)} versus ${validation.baseline_brier.toFixed(3)} for the prior home-win rate. Total-goal mean absolute error ${validation.combined_mae.toFixed(2)} versus ${validation.baseline_combined_mae.toFixed(2)} for the prior league mean. Lower is better.${scoring} Rosters use prior appearances. Fitted parameters were frozen before the evaluation block. Fixed scoring rules were developed with this season’s games.</p></details>` : '';
  return `${stale}${head}${windowHtml || empty}${later}${check}`;
}
