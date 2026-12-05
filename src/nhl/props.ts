import { historyBarsSvg, propBarsSvg, sparkBarsSvg, type HistoryBarPoint } from '../charts.ts';
import { chicagoDate, formatTip } from '../date.ts';
import type { FeedSide } from '../feed.ts';
import { escapeHtml } from '../slate.ts';
import type { NhlDist, NhlFeedGame, NhlFeedPlayer, NhlFeedSlate, NhlFeedStat, NhlRecentGame } from './feed.ts';

/**
 * The NHL projections tab: every player's simulated stat lines on one board, and for a picked player the histogram of
 * his simulated games against a line and his recent game log. Everything is read from the published NHL slate.
 */

export type NhlPropSort = 'projection' | 'over' | 'under';

export interface NhlPropsState {
  stat: NhlFeedStat;
  /** A game id, or null for every game on the board. */
  game: string | null;
  query: string;
  /** `${gameId}:${playerId}` of the picked player. */
  player: string | null;
  /** The viewer's line for the picked player, as typed. Empty means the default line. */
  line: string;
  sort: NhlPropSort;
  /** Selected bar in the recent-games chart. */
  bar: number | null;
}

export const NHL_PROP_MARKETS: readonly { stat: NhlFeedStat; short: string; label: string; goalie: boolean }[] = [
  { stat: 'shots', short: 'SOG', label: 'Shots on goal', goalie: false },
  { stat: 'points', short: 'PTS', label: 'Points', goalie: false },
  { stat: 'goals', short: 'G', label: 'Goals', goalie: false },
  { stat: 'assists', short: 'A', label: 'Assists', goalie: false },
  { stat: 'blocks', short: 'BLK', label: 'Blocked shots', goalie: false },
  { stat: 'saves', short: 'SV', label: 'Saves', goalie: true },
  { stat: 'goals_against', short: 'GA', label: 'Goals against', goalie: true },
];

export function initialNhlPropsState(): NhlPropsState {
  return { stat: 'shots', game: null, query: '', player: null, line: '', sort: 'projection', bar: null };
}

const MARKET_BY_STAT = new Map(NHL_PROP_MARKETS.map((market) => [market.stat, market]));
const SKATER_PLAY = 0.5;
const GOALIE_PLAY = 0.3;
const SHOWN_CARDS = 60;

export function isNhlPropStat(value: string | undefined): value is NhlFeedStat {
  return value !== undefined && MARKET_BY_STAT.has(value as NhlFeedStat);
}

export function isNhlPropSort(value: string | undefined): value is NhlPropSort {
  return value === 'projection' || value === 'over' || value === 'under';
}

/** Mean of a histogram. */
export function distMean(dist: NhlDist): number {
  return dist.p.reduce((sum, share, index) => sum + share * (dist.lo + index), 0) / Math.max(1e-9, dist.p.reduce((sum, share) => sum + share, 0));
}

/** Chances of finishing over, under and exactly on a line. */
export function distChances(dist: NhlDist, line: number): { over: number; under: number; push: number } {
  let over = 0;
  let under = 0;
  let push = 0;
  for (let index = 0; index < dist.p.length; index += 1) {
    const value = dist.lo + index;
    const share = dist.p[index]!;
    if (value > line) over += share;
    else if (value < line) under += share;
    else push += share;
  }
  const total = over + under + push || 1;
  return { over: over / total, under: under / total, push: push / total };
}

/** The half-point line whose over chance is closest to even: the line a book would most likely hang. */
export function defaultLine(dist: NhlDist): number {
  let best = dist.lo + 0.5;
  let gap = Infinity;
  const hi = dist.lo + dist.p.length - 1;
  for (let value = Math.max(0, dist.lo - 1); value <= hi; value += 1) {
    const line = value + 0.5;
    const away = Math.abs(distChances(dist, line).over - 0.5);
    if (away < gap - 1e-9) {
      gap = away;
      best = line;
    }
  }
  return best;
}

/** A line as typed: a non-negative number in half steps. */
export function parseNhlLine(raw: string): number | null {
  const value = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(value) || value < 0 || value > 99) return null;
  return Math.round(value * 2) / 2;
}

/** The histogram as draws, for the shared chart helpers. */
export function distValues(dist: NhlDist, count = 2_000): number[] {
  const values: number[] = [];
  for (let index = 0; index < dist.p.length; index += 1) {
    const n = Math.round(dist.p[index]! * count);
    for (let k = 0; k < n; k += 1) values.push(dist.lo + index);
  }
  return values;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
const lineText = (line: number) => (Number.isInteger(line) ? line.toFixed(1) : String(line));

interface Row {
  game: NhlFeedGame;
  player: NhlFeedPlayer;
  dist: NhlDist;
  mean: number;
  line: number;
  over: number;
  under: number;
  key: string;
  team: FeedSide;
  opp: FeedSide;
  recent: (number | null)[];
  recentGames: NhlRecentGame[];
}

/** Games the board covers: today's (Chicago) games not yet final, else every game today, else the next day's. */
export function boardGames(slate: NhlFeedSlate, now: Date): NhlFeedGame[] {
  const today = chicagoDate(now);
  const all = [...slate.games, ...slate.later]
    .filter((game) => game.sim)
    .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const todays = all.filter((game) => chicagoDate(new Date(game.start_time)) === today);
  const open = todays.filter((game) => game.status !== 'final');
  if (open.length) return open;
  const later = all.filter((game) => chicagoDate(new Date(game.start_time)) > today);
  if (later.length) {
    const next = chicagoDate(new Date(later[0]!.start_time));
    return later.filter((game) => chicagoDate(new Date(game.start_time)) === next);
  }
  return todays.length ? todays : all.filter((game) => chicagoDate(new Date(game.start_time)) === chicagoDate(new Date(all.at(-1)?.start_time ?? now)));
}

function rowOf(game: NhlFeedGame, player: NhlFeedPlayer, stat: NhlFeedStat, lineFor: (key: string, dist: NhlDist) => number): Row | null {
  const dist = player.dist?.[stat];
  if (!dist) return null;
  const key = `${game.id}:${player.id}`;
  const line = lineFor(key, dist);
  const chances = distChances(dist, line);
  const home = player.side === 'home';
  return {
    game,
    player,
    dist,
    mean: distMean(dist),
    line,
    over: chances.over,
    under: chances.under,
    key,
    team: home ? game.home : game.away,
    opp: home ? game.away : game.home,
    recent: player.recent?.[stat] ?? [],
    recentGames: game.sim?.recent?.[player.side] ?? [],
  };
}

function lineChooser(state: NhlPropsState): (key: string, dist: NhlDist) => number {
  const typed = parseNhlLine(state.line);
  return (key, dist) => (key === state.player && typed !== null ? typed : defaultLine(dist));
}

function boardRows(games: readonly NhlFeedGame[], state: NhlPropsState): Row[] {
  const goalie = MARKET_BY_STAT.get(state.stat)?.goalie ?? false;
  const query = state.query.trim().toLowerCase();
  const pick = lineChooser(state);
  const rows: Row[] = [];
  for (const game of games) {
    if (state.game && game.id !== state.game) continue;
    for (const player of game.sim?.players ?? []) {
      if ((player.position === 'G') !== goalie) continue;
      const picked = `${game.id}:${player.id}` === state.player;
      if (!picked && player.play < (goalie ? GOALIE_PLAY : SKATER_PLAY)) continue;
      if (query && !player.name.toLowerCase().includes(query)) continue;
      const row = rowOf(game, player, state.stat, pick);
      if (row) rows.push(row);
    }
  }
  const by = state.sort === 'over' ? (row: Row) => row.over : state.sort === 'under' ? (row: Row) => row.under : (row: Row) => row.mean;
  return rows.sort((a, b) => by(b) - by(a) || b.mean - a.mean || a.player.name.localeCompare(b.player.name));
}

function logo(side: FeedSide): string {
  const abbr = escapeHtml(side.abbreviation);
  return `<span class="logo pick-logo">${side.logo_url ? `<img referrerpolicy="no-referrer" loading="lazy" alt="" src="${escapeHtml(side.logo_url)}" width="22" height="22">` : ''}<span class="mono"${side.logo_url ? ' hidden' : ''}>${abbr}</span></span>`;
}

function headshotUrl(id: string): string {
  return `https://a.espncdn.com/i/headshots/nhl/players/full/${encodeURIComponent(id)}.png`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0]?.toUpperCase() ?? '')
    .join('');
}

function avatar(player: NhlFeedPlayer, size = 36): string {
  return `<span class="avatar" aria-hidden="true"><img referrerpolicy="no-referrer" loading="lazy" alt="" src="${escapeHtml(headshotUrl(player.id))}" width="${size}" height="${size}"><span class="mono" hidden>${escapeHtml(initials(player.name))}</span></span>`;
}

function hitRate(values: readonly (number | null)[], line: number, last: number): { hits: number; games: number } {
  const played = values.filter((value): value is number => value !== null).slice(-last);
  return { hits: played.filter((value) => value > line).length, games: played.length };
}

function subLine(row: Row): string {
  const where = row.player.side === 'home' ? 'vs' : '@';
  const status = row.player.status ? ` · ${row.player.status}` : '';
  const plays = row.player.position === 'G' ? ` · starts ${percent(row.player.play)}` : row.player.play < 0.99 ? ` · dresses ${percent(row.player.play)}` : '';
  return `${row.player.position} · ${row.team.abbreviation} ${where} ${row.opp.abbreviation}${plays}${status}`;
}

function cardHtml(row: Row, stat: NhlFeedStat, selected: boolean): string {
  const label = MARKET_BY_STAT.get(stat)?.label ?? stat;
  const lead = row.over > row.under + 1e-9 ? 'over' : row.under > row.over + 1e-9 ? 'under' : '';
  const l10 = hitRate(row.recent, row.line, 10);
  const hits = l10.games ? `<span class="pick-hits"><span class="hit-chip">L${l10.games} over ${escapeHtml(lineText(row.line))}: ${l10.hits}/${l10.games}</span></span>` : '';
  const actual = row.player.actual?.[stat];
  return `<li class="pick-card${selected ? ' is-selected' : ''}"${lead ? ` data-lean="${lead}"` : ''}>
      <button type="button" class="pick-hit" data-nhlp-player="${escapeHtml(row.key)}" aria-pressed="${selected ? 'true' : 'false'}">
        <span class="pick-head">
          <span class="pick-face">${avatar(row.player)}${logo(row.team)}</span>
          <span class="pick-who"><span class="pick-name">${escapeHtml(row.player.name)}</span><span class="pick-sub">${escapeHtml(subLine(row))}</span></span>
        </span>
        <span class="pick-numbers">
          <span class="pick-stat pick-proj"><span class="pick-label">Projection</span><span class="pick-value">${row.mean.toFixed(1)}</span></span>
          <span class="pick-stat pick-line"><span class="pick-label">Line</span><span class="pick-value">${escapeHtml(lineText(row.line))}</span>${typeof actual === 'number' ? `<span class="pick-open">Had ${actual}</span>` : ''}</span>
        </span>
        <span class="pick-spark">${sparkBarsSvg(distValues(row.dist, 1_000), row.line, `${row.player.name}: ${label} in simulated games he played`)}</span>
        <span class="pick-odds">
          <span class="pick-side" data-side="over"${lead === 'over' ? ' data-lead' : ''}><span class="pick-side-name">Over</span><span class="pick-pct">${percent(row.over)}</span></span>
          <span class="pick-meter" aria-hidden="true"><span class="pick-meter-fill" style="width:${(row.over * 100).toFixed(1)}%"></span></span>
          <span class="pick-side" data-side="under"${lead === 'under' ? ' data-lead' : ''}><span class="pick-side-name">Under</span><span class="pick-pct">${percent(row.under)}</span></span>
        </span>
        ${hits}
      </button>
    </li>`;
}

function shortDate(day: string): string {
  const [, month, date] = day.split('-');
  return `${Number(month)}/${Number(date)}`;
}

function recentHtml(row: Row, stat: NhlFeedStat, line: number, bar: number | null): string {
  const label = MARKET_BY_STAT.get(stat)?.label ?? stat;
  const points: HistoryBarPoint[] = [];
  const pairs: { game: NhlRecentGame; value: number }[] = [];
  row.recentGames.forEach((game, index) => {
    const value = row.recent[index];
    if (value === null || value === undefined) return;
    pairs.push({ game, value });
    const opp = `${game.home ? '' : '@'}${game.opp}`;
    points.push({ oppLabel: opp, shortDate: shortDate(game.date), value, ariaLabel: `${shortDate(game.date)} ${game.home ? 'vs' : 'at'} ${game.opp}: ${value} ${label.toLowerCase()}` });
  });
  if (!points.length) return '<p class="prop-note">No recent games for this player in the box scores yet.</p>';
  const average = pairs.reduce((sum, item) => sum + item.value, 0) / pairs.length;
  const l5 = hitRate(row.recent, line, 5);
  const l10 = hitRate(row.recent, line, 10);
  const active = bar !== null && bar >= 0 && bar < points.length ? bar : points.length - 1;
  const picked = pairs[active]!;
  const verdict = picked.value === line ? 'push' : picked.value > line ? 'over' : 'under';
  const missed = row.recentGames.length - pairs.length;
  const diff = average - line;
  return `<dl class="history-kpis">
      <div><dt>Line</dt><dd>${escapeHtml(lineText(line))}</dd><span>${missed > 0 ? `${row.player.position === 'G' ? 'started' : 'played'} ${pairs.length} of ${row.recentGames.length}` : 'graded here'}</span></div>
      <div><dt>L${pairs.length} avg</dt><dd>${average.toFixed(1)}</dd><span>games he played</span></div>
      <div><dt>L${l5.games} over</dt><dd>${l5.hits}/${l5.games}</dd><span>most recent</span></div>
      <div><dt>L${l10.games} over</dt><dd class="${diff > 0 ? 'edge-up' : diff < 0 ? 'edge-down' : ''}">${l10.hits}/${l10.games}</dd><span>avg ${diff >= 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} vs line</span></div>
    </dl>
    <div class="history-chart-wrap">${historyBarsSvg(points, line, active, `Last ${points.length} games, ${label.toLowerCase()}`)}</div>
    <div class="history-callout"><div class="callout-main"><span class="callout-date">${escapeHtml(shortDate(picked.game.date))} · ${picked.game.home ? 'HOME' : 'AWAY'} vs ${escapeHtml(picked.game.opp)}</span><strong>${picked.value} ${escapeHtml(label.toLowerCase())}</strong><span class="result-pill ${verdict}">${verdict} ${escapeHtml(lineText(line))}</span></div></div>`;
}

function detailHtml(row: Row, state: NhlPropsState): string {
  const stat = state.stat;
  const market = MARKET_BY_STAT.get(stat)!;
  const goalie = row.player.position === 'G';
  const chances = distChances(row.dist, row.line);
  const pills = NHL_PROP_MARKETS.filter((item) => item.goalie === goalie && row.player.dist?.[item.stat])
    .map((item) => {
      const mean = distMean(row.player.dist![item.stat]!);
      return `<button type="button" class="market-pill" data-nhlp-stat="${item.stat}" aria-pressed="${item.stat === stat ? 'true' : 'false'}"><span class="pill-name">${item.short}</span><span class="pill-val">${mean.toFixed(1)}</span></button>`;
    })
    .join('');
  const actual = row.player.actual?.[stat];
  const typed = parseNhlLine(state.line);
  const final = typeof actual === 'number'
    ? `<p class="prop-note">Final: <strong>${actual}</strong> ${escapeHtml(market.label.toLowerCase())}, ${actual > row.line ? 'over' : actual < row.line ? 'under' : 'push on'} ${escapeHtml(lineText(row.line))}.</p>`
    : '';
  return `<section class="team-box projection-detail nhlp-detail" aria-label="${escapeHtml(row.player.name)}">
      <div class="nhlp-detail-head">
        ${avatar(row.player, 56)}
        <div class="pick-who"><h2 class="pick-name">${escapeHtml(row.player.name)}</h2><p class="pick-sub">${escapeHtml(subLine(row))} · ${escapeHtml(formatTip(row.game.start_time))}</p></div>
        <button type="button" class="ghost mini-action" data-nhlp-close>Close</button>
      </div>
      <div class="market-pills" role="group" aria-label="Stat">${pills}</div>
      <div class="nhlp-line-row">
        <label class="field nhlp-line"><span class="field-label">Line</span>
          <span class="nhlp-stepper"><button type="button" class="ghost" data-nhlp-step="-1" aria-label="Lower the line">−</button><input data-nhlp-line inputmode="decimal" value="${escapeHtml(typed !== null ? state.line : lineText(row.line))}" aria-label="${escapeHtml(market.label)} line"><button type="button" class="ghost" data-nhlp-step="1" aria-label="Raise the line">+</button></span>
        </label>
        <div class="nhlp-chances" data-nhlp-chances>
          <span class="pick-side" data-side="over"${chances.over > chances.under ? ' data-lead' : ''}><span class="pick-side-name">Over ${escapeHtml(lineText(row.line))}</span><span class="pick-pct">${percent(chances.over)}</span></span>
          ${chances.push > 0.0005 ? `<span class="pick-side"><span class="pick-side-name">Push</span><span class="pick-pct">${percent(chances.push)}</span></span>` : ''}
          <span class="pick-side" data-side="under"${chances.under > chances.over ? ' data-lead' : ''}><span class="pick-side-name">Under ${escapeHtml(lineText(row.line))}</span><span class="pick-pct">${percent(chances.under)}</span></span>
          <span class="pick-side"><span class="pick-side-name">Projection</span><span class="pick-pct">${row.mean.toFixed(2)}</span></span>
        </div>
      </div>
      ${final}
      <figure class="chart projection-chart">
        <figcaption><span>${escapeHtml(market.label)} in 10,000 simulated games he ${goalie ? 'started' : 'played'}</span><span class="legend-pair"><i class="key under"></i>Under<i class="key push"></i>Push<i class="key over"></i>Over</span></figcaption>
        ${propBarsSvg(distValues(row.dist, 10_000), row.line, `${market.label} in simulated games ${row.player.name} played`)}
      </figure>
      <h3 class="nhlp-sub">Recent games</h3>
      ${recentHtml(row, stat, row.line, state.bar)}
    </section>`;
}

function gameStrip(games: readonly NhlFeedGame[], state: NhlPropsState): string {
  const all = `<button type="button" class="game-chip" data-nhlp-game="" aria-pressed="${state.game === null ? 'true' : 'false'}"><span class="game-row-head"><span class="abbr">All games</span></span><span class="tip">${games.length} on the board</span></button>`;
  const chips = games
    .map((game) => {
      const when = game.status === 'final' ? 'Final' : game.status === 'in_progress' ? 'Live' : formatTip(game.start_time);
      return `<button type="button" class="game-chip" data-nhlp-game="${escapeHtml(game.id)}" aria-pressed="${state.game === game.id ? 'true' : 'false'}"><span class="game-row-head"><span class="chip-logos">${logo(game.away)}${logo(game.home)}</span><span class="abbr">${escapeHtml(`${game.away.abbreviation} @ ${game.home.abbreviation}`)}</span></span><span class="tip">${escapeHtml(when)}</span></button>`;
    })
    .join('');
  return `<nav class="game-strip" aria-label="Games">${all}${chips}</nav>`;
}

function sortBar(sort: NhlPropSort): string {
  const button = (value: NhlPropSort, label: string) => `<button type="button" class="mini-tab" data-nhlp-sort="${value}" aria-pressed="${sort === value ? 'true' : 'false'}">${label}</button>`;
  return `<div class="mini-tabs board-sort" role="group" aria-label="Order the board">${button('projection', 'Projection')}${button('over', 'Highest over')}${button('under', 'Highest under')}</div>`;
}

/** The picked player's row, found on any game of the slate even when the board's filters hide him. */
function pickedRow(slate: NhlFeedSlate, state: NhlPropsState): Row | null {
  if (!state.player) return null;
  const [gameId, playerId] = state.player.split(':');
  const game = [...slate.games, ...slate.later].find((item) => item.id === gameId);
  const player = game?.sim?.players.find((item) => item.id === playerId);
  if (!game || !player) return null;
  return rowOf(game, player, state.stat, lineChooser(state));
}

export function renderNhlProps(slate: NhlFeedSlate, state: NhlPropsState, now: Date): string {
  const games = boardGames(slate, now);
  const intro = `<header class="projection-intro"><div class="projection-titles"><h2>Projections</h2><p class="projection-note">Every player, 10,000 simulated games. Pick a stat, then tap a player for the histogram and his recent games.</p></div></header>`;
  if (!games.length) return `<div class="projection-page nhl-props">${intro}<p class="state">No NHL game on the board has a simulation yet.</p></div>`;
  if (!games.some((game) => game.sim?.players.some((player) => player.dist))) {
    return `<div class="projection-page nhl-props">${intro}<p class="state">Player histograms arrive with the next data refresh.</p></div>`;
  }
  const market = MARKET_BY_STAT.get(state.stat)!;
  const pills = NHL_PROP_MARKETS.map((item) => `<button type="button" class="market-pill" data-nhlp-stat="${item.stat}" aria-pressed="${item.stat === state.stat ? 'true' : 'false'}"><span class="pill-name">${item.short}</span></button>`).join('');
  const picked = pickedRow(slate, state);
  const rows = boardRows(games, state);
  const shown = rows.slice(0, SHOWN_CARDS);
  if (picked && !shown.some((row) => row.key === picked.key) && rows.some((row) => row.key === picked.key)) shown.push(picked);
  const scope = state.game ? games.find((game) => game.id === state.game) : null;
  const title = `${market.label} · ${scope ? `${scope.away.abbreviation} @ ${scope.home.abbreviation}` : 'every game'}`;
  const note = `Lines are the half point nearest an even over and under for each player. No sportsbook line is used.${rows.length > shown.length ? ` Showing the top ${shown.length} of ${rows.length}; search or pick a game for the rest.` : ''}`;
  const cards = shown.map((row) => cardHtml(row, state.stat, row.key === state.player)).join('');
  const board = `<section class="team-box projection-board"><div class="board-head"><h2>${escapeHtml(title)}</h2></div>
      <div class="board-tools">${sortBar(state.sort)}</div>
      <p class="board-grade-note">${escapeHtml(note)}</p>
      ${rows.length ? `<ul class="pick-grid">${cards}</ul>` : '<p class="prop-note">No player matches.</p>'}
    </section>`;
  return `<div class="projection-page nhl-props">
      ${intro}
      ${gameStrip(games, state)}
      <div class="projection-controls">
        <div class="market-pills" role="group" aria-label="Stat">${pills}</div>
        <label class="field projection-search"><span class="field-label">Find a player</span><input data-nhlp-search type="search" value="${escapeHtml(state.query)}" placeholder="Search a player" autocomplete="off"></label>
      </div>
      <div class="projection-layout is-wide"><div class="projection-main">
        ${picked ? detailHtml(picked, state) : ''}
        ${board}
      </div></div>
    </div>`;
}

/**
 * Applies a click inside the NHL projections tab to the state. Returns the new state, or null when the click was not
 * for this tab.
 */
export function nhlPropsClick(target: Element, state: NhlPropsState, slate: NhlFeedSlate | null): NhlPropsState | null {
  const stat = target.closest<HTMLElement>('[data-nhlp-stat]');
  if (stat) {
    const value = stat.dataset.nhlpStat;
    if (!isNhlPropStat(value)) return state;
    const goalie = MARKET_BY_STAT.get(value)!.goalie;
    const keep = state.player && slate ? pickedPlayerIsGoalie(slate, state.player) === goalie : false;
    return { ...state, stat: value, line: '', bar: null, player: keep ? state.player : null };
  }
  const game = target.closest<HTMLElement>('[data-nhlp-game]');
  if (game) return { ...state, game: game.dataset.nhlpGame || null };
  const sort = target.closest<HTMLElement>('[data-nhlp-sort]');
  if (sort) return isNhlPropSort(sort.dataset.nhlpSort) ? { ...state, sort: sort.dataset.nhlpSort } : state;
  const player = target.closest<HTMLElement>('[data-nhlp-player]');
  if (player) {
    const key = player.dataset.nhlpPlayer ?? null;
    return key === state.player ? { ...state, player: null, line: '', bar: null } : { ...state, player: key, line: '', bar: null };
  }
  if (target.closest('[data-nhlp-close]')) return { ...state, player: null, line: '', bar: null };
  const step = target.closest<HTMLElement>('[data-nhlp-step]');
  if (step && slate) {
    const row = pickedRow(slate, state);
    if (!row) return state;
    const next = Math.max(0.5, row.line + Number(step.dataset.nhlpStep ?? 0));
    return { ...state, line: lineText(next) };
  }
  const bar = target.closest<HTMLElement>('[data-history-bar]');
  if (bar && target.closest('.nhlp-detail')) return { ...state, bar: Number(bar.dataset.historyBar) };
  return null;
}

function pickedPlayerIsGoalie(slate: NhlFeedSlate, key: string): boolean | null {
  const [gameId, playerId] = key.split(':');
  const player = [...slate.games, ...slate.later].find((game) => game.id === gameId)?.sim?.players.find((item) => item.id === playerId);
  return player ? player.position === 'G' : null;
}
