import { chicagoDate, formatTip, shiftChicagoDate } from '../date.ts';
import { paletteStyle } from '../display.ts';
import {
  banned,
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
}

export interface NhlFeedGame {
  id: string;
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
  };
}

function validationOf(value: unknown): NhlFeedValidation | null | undefined {
  if (value === null) return null;
  const row = record(value);
  if (!row || !Number.isInteger(row.games)) return undefined;
  for (const key of ['win_brier', 'baseline_brier', 'margin_mae', 'combined_mae', 'goal_brier', 'point_brier']) if (!finite(row[key])) return undefined;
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
const oneDecimal = (value: number) => (Math.round(value * 10) / 10).toFixed(1);
const whole = (value: number) => String(Math.round(value));

function statusText(game: NhlFeedGame): string {
  if (game.status === 'scheduled' || game.away.score === null || game.home.score === null) return game.status;
  const word = game.status === 'in_progress' ? 'in progress' : game.ended ? `final/${game.ended}` : 'final';
  return `${word} · ${game.away.abbreviation} ${game.away.score}, ${game.home.abbreviation} ${game.home.score}`;
}

function signedMargin(sim: NhlFeedSim, game: NhlFeedGame): string {
  const mean = sim.margin.mean;
  if (Math.abs(mean) < 0.15) return 'Even';
  return `${mean > 0 ? game.home.abbreviation : game.away.abbreviation} by ${Math.abs(mean).toFixed(1)}`;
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
  const shotCell = shots ? `${escapeHtml(oneDecimal(shots.mean))}${actualLine(player, 'shots')}` : '–';
  const pointCell = `${escapeHtml(percent(player.point))}${points ? `<span class="nhl-sub">${escapeHtml(oneDecimal(points.mean))} avg</span>` : ''}${actualLine(player, 'points')}`;
  return `<tr data-nhl-player="${escapeHtml(player.id)}"><th scope="row">${escapeHtml(player.name)}<span class="nhl-sub">${escapeHtml(player.position)}${status}${plays}</span></th><td>${shotCell}</td><td>${escapeHtml(percent(player.goal))}${actualLine(player, 'goals')}</td><td>${escapeHtml(percent(player.assist))}${actualLine(player, 'assists')}</td><td>${pointCell}</td></tr>`;
}

function goalieRow(player: NhlFeedPlayer): string {
  const saves = player.stats.saves;
  const against = player.stats.goals_against;
  const status = player.status ? ` · ${escapeHtml(player.status)}` : '';
  const saveCell = saves ? `${escapeHtml(oneDecimal(saves.mean))} saves${actualLine(player, 'saves')}` : '–';
  const againstCell = against ? `${escapeHtml(oneDecimal(against.mean))} allowed${actualLine(player, 'goals_against')}` : '';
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
  const final = sim.players.some((player) => player.actual);
  const legend = `Shots on goal: the average. Goal, assist and point: the chance of at least one, with average points beneath.${final ? ' "had" is what the player recorded.' : ''}`;
  return `<details class="nhl-players"><summary>Player projections</summary><p class="note nhl-legend">${escapeHtml(legend)}</p><table class="nhl-table"><thead><tr><th scope="col">Player</th><th scope="col">Shots</th><th scope="col">Goal</th><th scope="col">Assist</th><th scope="col">Point</th></tr></thead><tbody>${body}</tbody></table></details>`;
}

function simMarkup(game: NhlFeedGame, sim: NhlFeedSim): string {
  const awayWin = 1 - sim.home_win;
  const away = escapeHtml(game.away.abbreviation);
  const home = escapeHtml(game.home.abbreviation);
  const regulation = sim.regulation;
  return `<div class="nfl-sim nhl-sim" data-sim>
    <p class="feed-proj-score"><span class="feed-proj-label">Projected</span><span class="feed-proj-line">${away} ${escapeHtml(oneDecimal(sim.away_goals.mean))} <span class="feed-proj-dash">–</span> ${escapeHtml(oneDecimal(sim.home_goals.mean))} ${home}</span></p>
    <div class="winbar feed-winbar" role="img" aria-label="Win chance ${away} ${percent(awayWin)}, ${home} ${percent(sim.home_win)}"><span class="seg seg-away" style="flex-grow: ${awayWin}"></span><span class="seg seg-home" style="flex-grow: ${sim.home_win}"></span></div>
    <p class="feed-proj-chances"><span>${away} ${percent(awayWin)}</span><span>${escapeHtml(signedMargin(sim, game))}</span><span>${home} ${percent(sim.home_win)}</span></p>
    <p class="feed-proj-range">After 60 minutes: ${away} ${percent(regulation.away)} · tied ${percent(regulation.tie)} · ${home} ${percent(regulation.home)}</p>
    <p class="feed-proj-range">Total ${escapeHtml(oneDecimal(sim.combined.mean))} goals · shots ${away} ${escapeHtml(oneDecimal(sim.away_shots.mean))}, ${home} ${escapeHtml(oneDecimal(sim.home_shots.mean))}</p>
    ${playersTable(game, sim)}
  </div>`;
}

function renderGame(game: NhlFeedGame): string {
  const where = game.neutral_site ? 'Neutral site' : game.venue;
  const accent = (side: FeedSide) => ({ color: side.color ?? undefined, alternate_color: side.alternate_color ?? undefined });
  const body = game.sim
    ? simMarkup(game, game.sim)
    : `${game.projection ? `<p class="status" data-projection>${escapeHtml(game.projection.summary)}</p>` : ''}<p class="note">${escapeHtml(game.projection_note)}</p>`;
  return `<article class="game-card nhl-card" data-nhl-event="${escapeHtml(game.id)}" style="${paletteStyle(accent(game.away), accent(game.home))}">
    <div class="card-top"><span class="chip chip-time">${escapeHtml(tipClock(game.start_time))}</span>${chip(game.status)}</div>
    <h2 class="matchup">${sideMarkup(game.away, 'Away')}<span class="at">@</span>${sideMarkup(game.home, 'Home')}</h2>
    ${where ? `<p class="where">${escapeHtml(where)}</p>` : ''}
    ${game.status === 'scheduled' ? '' : `<p class="status">${escapeHtml(statusText(game))}</p>`}
    ${body}
  </article>`;
}

function section(title: string, games: readonly NhlFeedGame[]): string {
  return `<section class="slate-day"><h2 class="slate-title">${escapeHtml(title)}</h2><div class="slate">${games.map(renderGame).join('')}</div></section>`;
}

function validationNote(model: NhlFeedModel): string {
  const check = model.validation;
  if (!check || !check.games) return `<details class="method-note"><summary>How this is built</summary><p class="note">${escapeHtml(model.note)}</p></details>`;
  const cover = (key: NhlFeedStat | 'margin' | 'combined') => (typeof check.coverage[key] === 'number' ? percent(check.coverage[key]!) : '–');
  const lines = [
    `Checked on ${check.games} earlier games (${check.from ?? '?'} to ${check.through ?? '?'}), each projected only from games before it.`,
    `Win Brier ${check.win_brier.toFixed(3)} against ${check.baseline_brier.toFixed(3)} for home-ice share alone (lower is better).`,
    `Goal-margin miss ${check.margin_mae.toFixed(2)} and combined-goals miss ${check.combined_mae.toFixed(2)} on average.`,
    `8-in-10 ranges held ${cover('combined')} of combined goals, ${cover('shots')} of shots on goal, ${cover('saves')} of saves.`,
    `Goal chance Brier ${check.goal_brier.toFixed(3)}, point chance Brier ${check.point_brier.toFixed(3)}.`,
  ];
  return `<details class="method-note"><summary>How this is built and how it has done</summary><p class="note">${escapeHtml(model.note)}</p><p class="note">${escapeHtml(lines.join(' '))}</p></details>`;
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
  const head = `<div class="feed-head"><div class="feed-titles"><p class="slate-meta">${escapeHtml(meta)}</p><p class="status captured">${escapeHtml(`Published ${formatTip(slate.generated_at)} · ${slate.source}`)}</p></div></div>${validationNote(slate.model)}`;
  const byDate = new Map<string, NhlFeedGame[]>();
  for (const game of games) {
    const day = chicagoDate(new Date(game.start_time));
    byDate.set(day, [...(byDate.get(day) ?? []), game]);
  }
  const windowHtml = [today, yesterday].map((day) => (byDate.has(day) ? section(day === today ? 'Today' : 'Yesterday', byDate.get(day)!) : '')).join('');
  const later = [...byDate.entries()].filter(([day]) => day > today).map(([day, rows]) => section(laterTitle(day), rows)).join('');
  const empty = `<p class="state">${current ? 'No NHL games today or yesterday.' : 'This published slate has no games for today or yesterday.'}${later ? ' Upcoming games are below.' : ''}</p>`;
  return `${stale}${head}${windowHtml || empty}${later}`;
}
