import { historyBarsSvg, sparkBarsSvg, type HistoryBarPoint } from '../charts.ts';
import { formatTip } from '../date.ts';
import { nflHeadshotUrl, paletteStyle } from '../display.ts';
import type { FeedGame, FeedPlayerSim, FeedRecentGame, FeedSide, FeedSlate } from '../feed.ts';
import { escapeHtml } from '../slate.ts';
import type { NflBoxResult } from './box.ts';
import {
  findNflPlayer,
  marketsFor,
  nflChances,
  nflMarketLabel,
  nflMarketShort,
  nflMarketValues,
  nflShown,
  playShare,
  renderNflPropResults,
  touchdownChance,
  type NflMarket,
} from './panel.ts';
import type { NflPosition, PlanPlayer } from './projection.ts';

/**
 * The NFL Projections tab, laid out like the NBA one: a game strip, a stat picker, a board of every player still to
 * play with his projection and how often he clears the line in the 10,000 games, and a player breakdown with the
 * simulated distribution, his recent games against the same line, and a price check. Board numbers come from the
 * published card until the page has drawn that game, then from the draws.
 */

export const NFL_BOARD_MARKETS: readonly NflMarket[] = ['pass_yds', 'pass_td', 'pass_cmp', 'int', 'rush_yds', 'car', 'rec_yds', 'rec', 'tgt', 'td'];
export type NflBoardSort = 'projection' | 'over' | 'under';
export const NFL_BOARD_LIMIT = 40;

export interface NflProjectionState {
  /** Event id of the game the board is narrowed to, or null for every game. */
  scope: string | null;
  market: NflMarket;
  query: string;
  sort: NflBoardSort;
  expanded: boolean;
  /** The opened player. */
  eventId: string | null;
  athleteId: string | null;
  side: 'over' | 'under';
  line: string;
  /** The line is the default one, so it follows the projection when the game's draws land. */
  autoLine: boolean;
  odds: string;
  /** Selected bar in the history chart. */
  bar: number | null;
}

export function initialNflProjectionState(): NflProjectionState {
  return { scope: null, market: 'rec_yds', query: '', sort: 'projection', expanded: false, eventId: null, athleteId: null, side: 'over', line: '', autoLine: true, odds: '', bar: null };
}

export function isNflBoardMarket(value: string): value is NflMarket {
  return (NFL_BOARD_MARKETS as readonly string[]).includes(value);
}

export function isNflBoardSort(value: string): value is NflBoardSort {
  return value === 'projection' || value === 'over' || value === 'under';
}

export interface NflProjectionView {
  slate: FeedSlate;
  now: Date;
  state: NflProjectionState;
  /** The game's draws when this page has played it. */
  box: (gameId: string) => NflBoxResult | null;
}

const POSITIONS = new Set<string>(['QB', 'RB', 'WR', 'TE']);

function positionOf(player: FeedPlayerSim): NflPosition | null {
  return POSITIONS.has(player.position) ? (player.position as NflPosition) : null;
}

function covers(player: FeedPlayerSim, market: NflMarket): boolean {
  const position = positionOf(player);
  if (!position || !marketsFor(position).includes(market)) return false;
  return market === 'td' || player.stats[market as keyof FeedPlayerSim['stats']] !== undefined;
}

/** Games the board covers: every simulated game not yet final, or the whole card once every game is done. */
export function nflBoardGames(slate: FeedSlate): FeedGame[] {
  const simulated = [...slate.games, ...slate.later].filter((game) => game.sim?.plan);
  const open = simulated.filter((game) => game.status !== 'final');
  return (open.length ? open : simulated).sort((a, b) => a.start_time.localeCompare(b.start_time));
}

export function nflGameById(slate: FeedSlate, id: string | null): FeedGame | null {
  if (!id) return null;
  return [...slate.games, ...slate.later].find((game) => game.id === id) ?? null;
}

function mean(values: readonly number[]): number {
  if (!values.length) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

/** The half point just under his average, as the NBA board sets a line it has no posted number for. */
export function nflHookLine(market: NflMarket, average: number): number {
  if (market === 'td') return 0.5;
  return Math.max(0.5, Math.floor(average) + 0.5);
}

export function validNflLine(raw: string): number | null {
  if (raw.trim() === '') return null;
  const line = Number(raw);
  if (!Number.isFinite(line) || line < -10 || line > 1000 || !Number.isInteger(line * 2)) return null;
  return line;
}

export function recentValue(game: FeedRecentGame, market: NflMarket): number | null {
  if (market === 'td') return game.td > 0 ? 1 : 0;
  if (market === 'pass_att') return null;
  return game.stats[market];
}

export interface NflBoardRow {
  game: FeedGame;
  player: FeedPlayerSim;
  plan: PlanPlayer | null;
  projection: number;
  line: number;
  over: number | null;
  under: number | null;
  values: number[];
  drawn: boolean;
}

function rowFor(game: FeedGame, player: FeedPlayerSim, market: NflMarket, box: NflBoxResult | null, line: number | null): NflBoardRow {
  const plan = findNflPlayer(game, player.id)?.player ?? null;
  if (box && plan) {
    const values = nflMarketValues(box, plan, market);
    const projection = market === 'td' ? touchdownChance(box, values) : mean(values);
    const at = line ?? nflHookLine(market, projection);
    const chances = values.length ? nflChances(box, values, market, at) : null;
    return { game, player, plan, projection, line: at, over: chances?.over ?? null, under: chances?.under ?? null, values: market === 'td' ? [] : values, drawn: true };
  }
  const projection = market === 'td' ? player.td : player.stats[market as keyof FeedPlayerSim['stats']]?.mean ?? 0;
  const at = line ?? nflHookLine(market, projection);
  return { game, player, plan, projection, line: at, over: market === 'td' ? player.td : null, under: market === 'td' ? 1 - player.td : null, values: [], drawn: false };
}

/** Every player on the board for the stat, with the opened player at his own line. */
export function nflBoardRows(view: NflProjectionView): NflBoardRow[] {
  const { state } = view;
  const games = state.scope ? nflBoardGames(view.slate).filter((game) => game.id === state.scope) : nflBoardGames(view.slate);
  const needle = state.query.trim().toLowerCase();
  const rows: NflBoardRow[] = [];
  for (const game of games) {
    const box = view.box(game.id);
    for (const player of game.sim?.players ?? []) {
      if (!covers(player, state.market)) continue;
      if (needle && !player.name.toLowerCase().includes(needle)) continue;
      const own = state.eventId === game.id && state.athleteId === player.id ? validNflLine(state.line) : null;
      rows.push(rowFor(game, player, state.market, box, own));
    }
  }
  const chance = (row: NflBoardRow, key: 'over' | 'under') => row[key] ?? -1;
  rows.sort((a, b) =>
    state.sort === 'over'
      ? chance(b, 'over') - chance(a, 'over') || b.projection - a.projection
      : state.sort === 'under'
        ? chance(b, 'under') - chance(a, 'under') || a.projection - b.projection
        : b.projection - a.projection || a.player.name.localeCompare(b.player.name),
  );
  return rows;
}

function percent(share: number): string {
  const tenths = Math.round(share * 1000) / 10;
  return `${Number.isInteger(tenths) ? tenths.toFixed(0) : tenths.toFixed(1)}%`;
}

function projectionText(market: NflMarket, value: number): string {
  return market === 'td' ? percent(value) : nflShown(market, value);
}

function lineText(line: number): string {
  return Number.isInteger(line) ? line.toFixed(1) : String(line);
}

function sideOf(game: FeedGame, player: FeedPlayerSim): { team: FeedSide; opponent: FeedSide; home: boolean } {
  return player.side === 'home' ? { team: game.home, opponent: game.away, home: true } : { team: game.away, opponent: game.home, home: false };
}

function logoImg(side: FeedSide): string {
  if (!side.logo_url) return '';
  return `<img class="pick-logo" referrerpolicy="no-referrer" loading="lazy" alt="" src="${escapeHtml(side.logo_url)}" width="18" height="18">`;
}

function avatar(name: string, id: string, size = 36): string {
  const url = nflHeadshotUrl(id);
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0]?.toUpperCase() ?? '')
    .join('');
  const image = url ? `<img referrerpolicy="no-referrer" loading="lazy" alt="" src="${escapeHtml(url)}" width="${size}" height="${size}">` : '';
  return `<span class="avatar" aria-hidden="true">${image}<span class="mono"${url ? ' hidden' : ''}>${escapeHtml(letters || '?')}</span></span>`;
}

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(date);
}

function cardHtml(row: NflBoardRow, market: NflMarket, selected: boolean): string {
  const { team, opponent, home } = sideOf(row.game, row.player);
  const sub = [row.player.position, `${team.abbreviation} ${home ? 'vs' : '@'} ${opponent.abbreviation}`, clock(row.game.start_time)].filter(Boolean).join(' · ');
  const lean = row.over !== null && row.under !== null && market !== 'td' ? (row.over > row.under ? 'over' : row.under > row.over ? 'under' : '') : '';
  const chances =
    row.over !== null && row.under !== null
      ? `<span class="pick-odds">
          <span class="pick-side" data-side="over"${lean === 'over' ? ' data-lead' : ''}><span class="pick-side-name">${market === 'td' ? 'Scores' : 'Over'}</span><span class="pick-pct">${escapeHtml(percent(row.over))}</span></span>
          <span class="pick-meter" aria-hidden="true"><span class="pick-meter-fill" style="width:${(row.over * 100).toFixed(1)}%"></span></span>
          <span class="pick-side" data-side="under"${lean === 'under' ? ' data-lead' : ''}><span class="pick-side-name">${market === 'td' ? 'No score' : 'Under'}</span><span class="pick-pct">${escapeHtml(percent(row.under))}</span></span>
        </span>`
      : '<span class="pick-note">Over and under fill in once this game is drawn.</span>';
  const spark = row.values.length ? `<span class="pick-spark">${sparkBarsSvg(row.values, row.line, `${row.player.name}: ${nflMarketLabel(market)} in simulated games he plays`)}</span>` : '';
  const status = row.player.status ? `<span class="pick-hits"><span class="chip chip-warn">${escapeHtml(row.player.status)}</span></span>` : '';
  return `<li class="pick-card${selected ? ' is-selected' : ''}"${lean ? ` data-lean="${lean}"` : ''}>
      <button type="button" class="pick-hit projection-player" data-nflp-player="${escapeHtml(row.player.id)}" data-nflp-event="${escapeHtml(row.game.id)}" aria-pressed="${selected ? 'true' : 'false'}">
        <span class="pick-head">
          <span class="pick-face">${avatar(row.player.name, row.player.id)}${logoImg(team)}</span>
          <span class="pick-who"><span class="pick-name">${escapeHtml(row.player.name)}</span><span class="pick-sub">${escapeHtml(sub)}</span></span>
        </span>
        <span class="pick-numbers">
          <span class="pick-stat pick-proj"><span class="pick-label">${market === 'td' ? 'TD chance' : 'Projection'}</span><span class="pick-value">${escapeHtml(projectionText(market, row.projection))}</span></span>
          <span class="pick-stat pick-line"><span class="pick-label">${selected ? 'Your line' : 'Line'}</span><span class="pick-value">${escapeHtml(lineText(row.line))}</span></span>
        </span>
        ${spark}
        ${chances}
        ${status}
      </button>
    </li>`;
}

function gameStripHtml(view: NflProjectionView): string {
  const games = nflBoardGames(view.slate);
  const all = `<button type="button" class="game-chip" data-nflp-game="" aria-pressed="${view.state.scope === null ? 'true' : 'false'}"><span class="game-row-head"><span class="abbr">All games</span></span><span class="tip">${games.length} on the board</span></button>`;
  const chips = games
    .map((game) => {
      const selected = view.state.scope === game.id;
      const ready = view.box(game.id) !== null;
      const when = game.status === 'in_progress' ? 'Live' : game.status === 'final' ? 'Final' : clock(game.start_time);
      return `<button type="button" class="game-chip projection-game" data-nflp-game="${escapeHtml(game.id)}" aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(`${game.away.name} at ${game.home.name} · ${formatTip(game.start_time)}`)}">
          <span class="game-row-head"><span class="chip-logos">${logoImg(game.away)}${logoImg(game.home)}</span><span class="abbr">${escapeHtml(`${game.away.abbreviation} @ ${game.home.abbreviation}`)}</span>${ready ? '<span class="ready-dot" title="10,000 simulations drawn" aria-label="Simulated">✓</span>' : ''}</span>
          <span class="tip">${escapeHtml(when)}</span>
        </button>`;
    })
    .join('');
  return `<nav class="game-strip" aria-label="Games">${all}${chips}</nav>`;
}

function marketPillsHtml(active: NflMarket, allowed: readonly NflMarket[] = NFL_BOARD_MARKETS): string {
  const buttons = allowed
    .map((market) => `<button type="button" class="market-pill" data-nflp-market="${market}" aria-pressed="${market === active ? 'true' : 'false'}" title="${escapeHtml(nflMarketLabel(market))}"><span class="pill-name">${escapeHtml(nflMarketShort(market))}</span></button>`)
    .join('');
  return `<div class="market-pills" role="group" aria-label="Stat">${buttons}</div>`;
}

function sortBarHtml(sort: NflBoardSort): string {
  const button = (value: NflBoardSort, label: string) => `<button type="button" class="mini-tab" data-nflp-sort="${value}" aria-pressed="${sort === value ? 'true' : 'false'}">${label}</button>`;
  return `<div class="mini-tabs board-sort" role="group" aria-label="Order the board">${button('projection', 'Projection')}${button('over', 'Highest over')}${button('under', 'Highest under')}</div>`;
}

/** The board's inside: sort, the cards, and a button for the rest. */
export function nflBoardInnerHtml(view: NflProjectionView): string {
  const rows = nflBoardRows(view);
  const { state } = view;
  const pending = (state.scope ? nflBoardGames(view.slate).filter((game) => game.id === state.scope) : nflBoardGames(view.slate)).filter((game) => !view.box(game.id)).length;
  const shown = !state.expanded && rows.length > NFL_BOARD_LIMIT ? rows.slice(0, NFL_BOARD_LIMIT) : rows;
  const chosen = rows.find((row) => row.player.id === state.athleteId && row.game.id === state.eventId);
  if (chosen && !shown.includes(chosen)) shown.push(chosen);
  const cards = shown.map((row) => cardHtml(row, state.market, row === chosen)).join('');
  const more = shown.length < rows.length ? `<button type="button" class="ghost board-more" data-nflp-more>Show all ${rows.length} players</button>` : '';
  const waiting = pending ? `<p class="board-grade-note" role="status">${pending} ${pending === 1 ? 'game is' : 'games are'} still drawing 10,000 simulations; over and under fill in as each lands.</p>` : '';
  const empty = rows.length ? '' : `<p class="prop-note">${state.query.trim() ? 'No player on the board matches that search.' : 'No player on the board for this stat.'}</p>`;
  const note = state.market === 'td' ? 'Anytime touchdown, rushing or receiving.' : 'Line is the half point under his projection. Open a player to set your own.';
  return `<div class="board-tools">${sortBarHtml(state.sort)}</div><p class="board-grade-note">${note}</p>${waiting}${empty}<ul class="pick-grid">${cards}</ul>${more}`;
}

function historyHtml(player: FeedPlayerSim, market: NflMarket, line: number | null, bar: number | null): string {
  const games = player.recent ?? [];
  const rows = games.map((game) => ({ game, value: recentValue(game, market) })).filter((row): row is { game: FeedRecentGame; value: number } => row.value !== null);
  if (!rows.length) return '';
  const label = nflMarketLabel(market);
  const points: HistoryBarPoint[] = rows.map(({ game, value }) => ({
    oppLabel: `${game.home ? 'vs' : '@'} ${game.opp}`,
    shortDate: `${Number(game.date.slice(5, 7))}/${Number(game.date.slice(8, 10))}`,
    value,
    ariaLabel: `${game.date} ${game.home ? 'vs' : 'at'} ${game.opp}: ${value} ${label.toLowerCase()}`,
  }));
  const graded = market === 'td' ? 0.5 : line;
  const hits = (count: number) => {
    const slice = rows.slice(-count);
    if (graded === null || slice.length < count) return null;
    const over = slice.filter((row) => row.value > graded).length;
    return `${over}/${slice.length}`;
  };
  const avg = (count: number) => mean(rows.slice(-count).map((row) => row.value));
  const tiles = [
    ['Last 3', hits(3), avg(3)],
    ['Last 5', hits(5), avg(5)],
    [`Last ${rows.length}`, hits(rows.length), avg(rows.length)],
  ] as const;
  const tileHtml = tiles
    .map(
      ([name, hit, average]) =>
        `<div class="stat-tile"><dt>${escapeHtml(name)}</dt><dd>${hit === null ? escapeHtml(projectionText(market, average)) : escapeHtml(hit)}</dd><span class="stat-name">${hit === null ? 'average' : `${market === 'td' ? 'scored' : `over ${escapeHtml(lineText(graded!))}`} · avg ${escapeHtml(market === 'td' ? percent(average) : nflShown(market, average))}`}</span></div>`,
    )
    .join('');
  const active = bar !== null && bar >= 0 && bar < rows.length ? bar : rows.length - 1;
  const picked = rows[active]!;
  const verdict =
    graded === null
      ? ''
      : picked.value === graded
        ? `<span class="result-pill push">push ${graded}</span>`
        : picked.value > graded
          ? `<span class="result-pill over">${market === 'td' ? 'scored' : `over ${graded}`}</span>`
          : `<span class="result-pill under">${market === 'td' ? 'no score' : `under ${graded}`}</span>`;
  const callout = `<div class="history-callout">
      <div class="callout-main">
        <span class="callout-date">${escapeHtml(`${Number(picked.game.date.slice(5, 7))}/${Number(picked.game.date.slice(8, 10))} · ${picked.game.home ? 'HOME' : 'AWAY'}`)}</span>
        <strong>${escapeHtml(`${picked.game.home ? 'vs' : '@'} ${picked.game.opp}`)}</strong>
        ${verdict}
      </div>
      <div class="callout-stats"><span>${escapeHtml(statLine(player, picked.game))}</span></div>
    </div>`;
  return `<section class="projection-card history-panel" data-block="nflp-history" aria-label="Recent games">
      <div class="section-head">
        <div>
          <h3 class="section-kicker">${escapeHtml(label)} · recent games</h3>
          <p class="section-sub">His last ${rows.length} games against the same line. Real games, not simulations. Tap a bar for the game.</p>
        </div>
      </div>
      <dl class="line line-pair">${tileHtml}</dl>
      <div class="history-chart-wrap">${historyBarsSvg(points, graded, active, `${label} in his last ${rows.length} games`)}</div>
      ${callout}
    </section>`;
}

function statLine(player: FeedPlayerSim, game: FeedRecentGame): string {
  const s = game.stats;
  const parts: string[] = [];
  if (player.position === 'QB') parts.push(`${s.pass_cmp} cmp, ${s.pass_yds} pass yds, ${s.pass_td} TD, ${s.int} INT`);
  if (s.car > 0 || player.position === 'RB') parts.push(`${s.car} car, ${s.rush_yds} rush yds`);
  if (s.tgt > 0 || player.position === 'WR' || player.position === 'TE') parts.push(`${s.rec}/${s.tgt} rec, ${s.rec_yds} rec yds`);
  parts.push(`${game.td} TD scored`);
  return parts.join(' · ');
}

const LOG_COLUMNS: Record<NflPosition, readonly [keyof FeedRecentGame['stats'] | 'td', string][]> = {
  QB: [['pass_cmp', 'CMP'], ['pass_yds', 'YDS'], ['pass_td', 'TD'], ['int', 'INT'], ['car', 'CAR'], ['rush_yds', 'RUSH']],
  RB: [['car', 'CAR'], ['rush_yds', 'RUSH'], ['tgt', 'TGT'], ['rec', 'REC'], ['rec_yds', 'REC YDS'], ['td', 'TD']],
  WR: [['tgt', 'TGT'], ['rec', 'REC'], ['rec_yds', 'YDS'], ['car', 'CAR'], ['rush_yds', 'RUSH'], ['td', 'TD']],
  TE: [['tgt', 'TGT'], ['rec', 'REC'], ['rec_yds', 'YDS'], ['td', 'TD']],
};

function gameLogHtml(player: FeedPlayerSim): string {
  const position = positionOf(player);
  const games = player.recent ?? [];
  if (!position || !games.length) return '';
  const columns = LOG_COLUMNS[position];
  const head = columns.map(([, label]) => `<th scope="col">${escapeHtml(label)}</th>`).join('');
  const body = [...games]
    .reverse()
    .map((game) => {
      const cells = columns.map(([key]) => `<td>${key === 'td' ? game.td : game.stats[key]}</td>`).join('');
      return `<tr><th scope="row">${escapeHtml(`${Number(game.date.slice(5, 7))}/${Number(game.date.slice(8, 10))} ${game.home ? 'vs' : '@'} ${game.opp}`)}</th>${cells}</tr>`;
    })
    .join('');
  return `<section class="projection-card gamelog-panel" data-block="nflp-log" aria-label="Recent game log">
      <div class="section-head"><h3 class="section-kicker">Game log</h3><span class="meta-pill">last ${games.length} played</span></div>
      <div class="table-scroll"><table><thead><tr><th scope="col">Game</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
    </section>`;
}

function propFormHtml(state: NflProjectionState, market: NflMarket): string {
  const locked = market === 'td';
  return `<form class="prop-form" data-nflp-form>
    <fieldset class="side-toggle">
      <legend class="field-label">Side</legend>
      <div class="side-options">
        <label class="side-opt"><input type="radio" name="nflp-side" value="over" data-nflp-side${state.side === 'over' ? ' checked' : ''}><span>${locked ? 'Scores' : 'Over'}</span></label>
        <label class="side-opt"><input type="radio" name="nflp-side" value="under" data-nflp-side${state.side === 'under' ? ' checked' : ''}><span>${locked ? 'No score' : 'Under'}</span></label>
      </div>
    </fieldset>
    <label class="field"><span class="field-label">Line</span><span class="field-hint">${locked ? 'An anytime touchdown is over 0.5.' : 'Whole or half point.'}</span><input data-nflp-line inputmode="decimal" value="${escapeHtml(locked ? '0.5' : state.line)}"${locked ? ' readonly' : ''}></label>
    <div class="line-step-row">
      <button type="button" class="ghost" data-nflp-nudge="-0.5"${locked ? ' disabled' : ''}>−0.5</button>
      <button type="button" class="ghost" data-nflp-nudge="0.5"${locked ? ' disabled' : ''}>+0.5</button>
      <button type="button" class="ghost" data-nflp-nudge="projection"${locked ? ' disabled' : ''}>Projection</button>
    </div>
    <label class="field"><span class="field-label">Price, optional</span><span class="field-hint">American -110, multiplier 1.91x, or percent 52.4%.</span><input data-nflp-odds inputmode="decimal" placeholder="-110" value="${escapeHtml(state.odds)}"></label>
  </form>`;
}

/** The chances, the distribution against the line, and the price check, for the opened player. */
export function nflDetailResultsHtml(box: NflBoxResult, plan: PlanPlayer, state: NflProjectionState): string {
  return renderNflPropResults(box, plan, { market: state.market, side: state.side, line: state.market === 'td' ? '0.5' : state.line, odds: state.odds });
}

function detailHtml(view: NflProjectionView, game: FeedGame, player: FeedPlayerSim): string {
  const { state } = view;
  const box = view.box(game.id);
  const plan = findNflPlayer(game, player.id)?.player ?? null;
  const { team, opponent, home } = sideOf(game, player);
  const position = positionOf(player);
  const markets = position ? marketsFor(position).filter(isNflBoardMarket) : [];
  const line = state.market === 'td' ? 0.5 : validNflLine(state.line);
  const chips = [
    `<span class="chip">${escapeHtml(player.position)}</span>`,
    player.status ? `<span class="chip chip-warn">${escapeHtml(player.status)}</span>` : '',
    box && plan && playShare(box, plan) < 0.995 ? `<span class="chip">Plays in ${escapeHtml(percent(playShare(box, plan)))} of games</span>` : '',
  ].join('');
  let spotlight: string;
  if (box && plan) {
    const tiles = markets
      .map((market, index) => {
        const list = nflMarketValues(box, plan, market);
        const value = market === 'td' ? touchdownChance(box, list) : mean(list);
        return `<div class="stat-tile${market === state.market ? ' stat-hero' : index < 2 ? ' stat-lead' : ''}"><dt>${escapeHtml(nflMarketShort(market))}</dt><dd>${list.length ? escapeHtml(projectionText(market, value)) : '—'}</dd><span class="stat-name">${escapeHtml(nflMarketLabel(market))}</span></div>`;
      })
      .join('');
    spotlight = `<dl class="line line-hero">${tiles}</dl>`;
  } else {
    spotlight = '<div class="projection-drawing" role="status"><p class="prop-note">Drawing 10,000 games…</p></div>';
  }
  const results = box && plan ? nflDetailResultsHtml(box, plan, state) : '';
  return `<article class="projection-card projection-detail nflp-detail" data-block="nflp-player" style="${paletteStyle({ color: game.away.color ?? undefined, alternate_color: game.away.alternate_color ?? undefined }, { color: game.home.color ?? undefined, alternate_color: game.home.alternate_color ?? undefined })}">
      <div class="detail-top">
        <div class="who">
          <div class="photo">${avatar(player.name, player.id, 64)}</div>
          <div class="who-copy">
            <h2 class="who-name">${escapeHtml(player.name)}</h2>
            <p class="who-team">${escapeHtml(`${team.name} ${home ? 'vs' : 'at'} ${opponent.name}`)}</p>
            <p class="tip">${escapeHtml(formatTip(game.start_time))}</p>
            <p class="who-pos">${chips}</p>
          </div>
        </div>
        <button type="button" class="ghost detail-close" data-nflp-close>Back to board</button>
      </div>
      ${marketPillsHtml(state.market, markets)}
      <div class="detail-spotlight"><div class="detail-projection">${spotlight}</div></div>
      <section class="detail-price" aria-label="Check a line">
        <h3 class="section-kicker">Check a line</h3>
        <div class="projection-form">
          ${propFormHtml(state, state.market)}
          <div data-nflp-results aria-live="polite">${results}</div>
        </div>
      </section>
    </article>
    <div data-nflp-history>${historyHtml(player, state.market, line, state.bar)}</div>
    ${gameLogHtml(player)}`;
}

/** Just the history block, for repainting it when the line moves. */
export function nflHistoryHtml(view: NflProjectionView): string {
  const found = openedPlayer(view);
  if (!found) return '';
  return historyHtml(found.player, view.state.market, view.state.market === 'td' ? 0.5 : validNflLine(view.state.line), view.state.bar);
}

export function openedPlayer(view: NflProjectionView): { game: FeedGame; player: FeedPlayerSim } | null {
  const game = nflGameById(view.slate, view.state.eventId);
  const player = game?.sim?.players.find((item) => item.id === view.state.athleteId) ?? null;
  return game && player ? { game, player } : null;
}

/** The whole Projections page for NFL. */
export function renderNflProjections(view: NflProjectionView): string {
  const { state } = view;
  const games = nflBoardGames(view.slate);
  if (!games.length) {
    return `<div class="projection-page nflp-page"><header class="projection-intro"><div class="projection-titles"><h2>Projections</h2></div></header><p class="state">No simulated NFL game is on the card yet. Projections appear once the week's games are simulated.</p></div>`;
  }
  const opened = openedPlayer(view);
  const detail = opened ? detailHtml(view, opened.game, opened.player) : '';
  const scoped = nflGameById(view.slate, state.scope);
  const title = scoped ? `${nflMarketLabel(state.market)} · ${scoped.away.abbreviation} @ ${scoped.home.abbreviation}` : `${nflMarketLabel(state.market)} · every game`;
  return `<div class="projection-page nflp-page" data-proj-view="players">
      <header class="projection-intro"><div class="projection-titles"><h2>Projections</h2><p class="projection-note">Every player, 10,000 simulated games. Pick a stat, then tap a player for the full breakdown.</p></div></header>
      ${gameStripHtml(view)}
      <div class="projection-controls">
        ${marketPillsHtml(state.market)}
        <label class="field projection-search"><span class="field-label">Find a player</span><input data-nflp-search type="search" value="${escapeHtml(state.query)}" placeholder="Search a player" autocomplete="off"></label>
      </div>
      <div class="projection-layout is-wide">
        <div class="projection-main">
          ${detail}
          <section class="team-box projection-board" data-block="nflp-board"><div class="board-head"><h2>${escapeHtml(title)}</h2></div><div data-nflp-board>${nflBoardInnerHtml(view)}</div></section>
        </div>
      </div>
    </div>`;
}

/** A fresh line for a player at a stat: the half point under his projection. */
export function nflDefaultLine(view: NflProjectionView, game: FeedGame, player: FeedPlayerSim, market: NflMarket): string {
  if (market === 'td') return '0.5';
  const row = rowFor(game, player, market, view.box(game.id), null);
  return String(row.line);
}

