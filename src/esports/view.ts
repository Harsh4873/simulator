import { histogramSvg, historyBarsSvg, propBarsSvg, sparkBarsSvg, type HistoryBarPoint } from '../charts.ts';
import { chicagoDate, formatTip, shiftChicagoDate } from '../date.ts';
import { laterTitle, tipClock } from '../feed.ts';
import { bookLine, pct, whole } from '../format.ts';
import { escapeHtml, viewToggles } from '../slate.ts';
import type { EsportsDocument, EsportsMatch, EsportsPlayer, EsportsProp, EsportsStat } from './props.ts';
import {
  boardScope,
  evenLine,
  meanOf,
  pmfChances,
  pmfMean,
  pmfValues,
  propPmf,
  STAT_LABEL,
  STAT_SHORT,
  teamSide,
  TITLE_SHORT,
  TITLE_STATS,
  type PropScope,
  type SimMatch,
  type TitleName,
} from './sim.ts';

/**
 * The esports desk, laid out like the other leagues: game cards with a Simulate button that opens a box score, and a
 * Projections tab with every player's calibrated stat lines on one board.
 */

const TITLES: readonly TitleName[] = ['CS2', 'Dota 2', 'League of Legends'];
const percent = pct;
const lineText = bookLine;

export interface EsportsGame {
  title: TitleName;
  match: EsportsMatch;
  /** `${title}|${match id}`: ids are unique within a title only. */
  key: string;
}

export function esportsGames(doc: EsportsDocument): EsportsGame[] {
  return doc.titles.flatMap((title) => title.matches.map((match) => ({ title: title.title, match, key: `${title.title}|${match.id}` })));
}

export function findEsportsGame(doc: EsportsDocument | null, key: string): EsportsGame | null {
  return doc ? esportsGames(doc).find((game) => game.key === key) ?? null : null;
}

export function isTitleName(value: string | undefined): value is TitleName {
  return value === 'CS2' || value === 'Dota 2' || value === 'League of Legends';
}

function hasProjection(match: EsportsMatch): boolean {
  return match.players.some((player) => player.props.some((prop) => prop.projection));
}

function statusChip(match: EsportsMatch): string {
  if (match.status === 'finished') return '<span class="chip" data-state="post">Final</span>';
  if (match.status === 'live') return '<span class="chip" data-state="live">Live</span>';
  return '<span class="chip" data-state="pre">Upcoming</span>';
}

/** "Final: BIG 2, GamerLegion 1", "Final: Spirit won", or null before the end. */
export function finalText(match: EsportsMatch): string | null {
  if (match.status === 'live' && match.score) return `Live: ${match.teams[0]} ${match.score[0]}, ${match.teams[1]} ${match.score[1]}`;
  if (match.status !== 'finished') return null;
  if (match.score) return `Final: ${match.teams[0]} ${match.score[0]}, ${match.teams[1]} ${match.score[1]}`;
  return match.winner ? `Final: ${match.winner} won` : 'Final';
}

function whereText(match: EsportsMatch): string | null {
  const parts = [match.competition, match.best_of ? `Best of ${match.best_of}` : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

function dayTitle(iso: string, now: Date): string {
  const day = chicagoDate(new Date(iso));
  const today = chicagoDate(now);
  if (day === today) return 'Today';
  if (day === shiftChicagoDate(today, -1)) return 'Yesterday';
  return laterTitle(day);
}

/** A team on a card: its tag and full name, as the other leagues show a side. Esports feeds carry no logos. */
function sideMarkup(name: string): string {
  return `<span class="side"><span class="side-copy"><span class="abbr">${escapeHtml(teamSide(name).abbreviation)}</span><span class="name">${escapeHtml(name)}</span></span></span>`;
}

function gameCard(game: EsportsGame, now: Date): string {
  const { match } = game;
  const where = whereText(match);
  const final = finalText(match);
  const action = hasProjection(match)
    ? `<div class="card-actions"><button type="button" data-esp-simulate="${escapeHtml(game.key)}">Simulate</button></div>`
    : '<p class="status">Projections arrive once these players have earlier games in the feed.</p>';
  return `<article class="game-card esp-card" data-esp-event="${escapeHtml(game.key)}">
    <div class="card-top"><span class="chip chip-time">${escapeHtml(`${dayTitle(match.start_time, now)} · ${tipClock(match.start_time)}`)}</span>${statusChip(match)}</div>
    <h2 class="matchup">${sideMarkup(match.teams[0])}<span class="at">vs</span>${sideMarkup(match.teams[1])}</h2>
    ${where ? `<p class="where">${escapeHtml(where)}</p>` : ''}
    ${final ? `<p class="status">${escapeHtml(final)}</p>` : ''}
    ${action}
  </article>`;
}

function titleChips(doc: EsportsDocument, selected: TitleName | null, attr: string): string {
  const present = TITLES.filter((title) => doc.titles.some((row) => row.title === title));
  if (present.length < 2) return '';
  const count = (title: TitleName | null) => esportsGames(doc).filter((game) => title === null || game.title === title).length;
  const button = (title: TitleName | null) =>
    `<button type="button" class="market-pill" ${attr}="${title ?? ''}" aria-pressed="${selected === title ? 'true' : 'false'}"><span class="pill-name">${escapeHtml(title ? TITLE_SHORT[title] : 'All')}</span><span class="pill-val">${count(title)}</span></button>`;
  return `<div class="market-pills esp-titles" role="group" aria-label="Game">${button(null)}${present.map(button).join('')}</div>`;
}

/** Upcoming and live matches first, then the latest finished ones. */
function ordered(games: readonly EsportsGame[]): EsportsGame[] {
  const rank = (game: EsportsGame) => (game.match.status === 'live' ? 0 : game.match.status === 'finished' ? 2 : 1);
  return [...games].sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.match.start_time.localeCompare(a.match.start_time) : a.match.start_time.localeCompare(b.match.start_time)) || a.key.localeCompare(b.key));
}

export function renderEsportsGames(doc: EsportsDocument, now: Date, title: TitleName | null = null): string {
  const games = esportsGames(doc).filter((game) => title === null || game.title === title);
  const meta = `Esports · ${games.length} ${games.length === 1 ? 'match' : 'matches'}`;
  const head = `<div class="feed-head"><div class="feed-titles"><p class="slate-meta">${escapeHtml(meta)}</p><p class="status captured">${escapeHtml(`Updated ${formatTip(doc.generated_at)}`)}</p></div></div>`;
  const sections = TITLES.filter((name) => title === null || name === title)
    .map((name) => {
      const rows = ordered(games.filter((game) => game.title === name));
      if (!rows.length) return '';
      return `<section class="slate-day"><h2 class="slate-title">${escapeHtml(name)}</h2><div class="slate">${rows.map((game) => gameCard(game, now)).join('')}</div></section>`;
    })
    .join('');
  return `${head}${titleChips(doc, title, 'data-esp-title')}${sections || '<p class="state">No esports matches in this window.</p>'}`;
}

/* ---------- Box score ---------- */

function sharePct(share: number): string {
  return pct(share).replace('%', '');
}

/** A team's expected count of the title's first stat: the sum of its players' means for one game, the series mean otherwise. */
function teamMean(sim: SimMatch, side: 0 | 1): number {
  const lead = TITLE_STATS[sim.title][0]!;
  if (sim.title === 'CS2' && (sim.match.best_of ?? 1) > 1) return meanOf(sim.totals[side]);
  return sim.players.filter((row) => row.side === side).reduce((sum, row) => sum + (row.perUnit[lead] ?? 0), 0);
}

function scoreboard(sim: SimMatch): string {
  const [a, b] = sim.match.teams.map(teamSide) as [ReturnType<typeof teamSide>, ReturnType<typeof teamSide>];
  const left = sim.winShare;
  const right = 1 - left;
  const kills = [teamMean(sim, 0), teamMean(sim, 1)];
  const stat = STAT_LABEL[TITLE_STATS[sim.title][0]!].toLowerCase();
  const series = sim.title === 'CS2' && (sim.match.best_of ?? 1) > 1;
  const need = series ? Math.floor(sim.match.best_of! / 2) + 1 : 1;
  let decider = 0;
  if (series) for (let draw = 0; draw < sim.draws; draw += 1) if (sim.maps[draw] === sim.match.best_of) decider += 1;
  const what = series ? 'series' : 'game';
  const winLabel = sim.chance === null ? `${escapeHtml(a.abbreviation)} and ${escapeHtml(b.abbreviation)} are not both rated yet, so each side is even` : `Win chance, ${what}`;
  return `<div class="scoreboard">
    <div class="team-head away"><div class="head-id"><p class="abbr away">${escapeHtml(a.abbreviation)}</p></div></div>
    <div class="bar-slot">
      <div class="winbar" role="img" aria-label="${escapeHtml(`${a.name} wins ${sharePct(left)}%. ${b.name} wins ${sharePct(right)}%.`)}">
        <span class="seg seg-away" style="flex-grow: ${left}"></span>
        <span class="seg seg-home" style="flex-grow: ${right}"></span>
      </div>
    </div>
    <div class="team-head home"><div class="head-id"><p class="abbr home">${escapeHtml(b.abbreviation)}</p></div></div>
    <p class="club-name away">${escapeHtml(a.name)}</p>
    <p class="club-name home">${escapeHtml(b.name)}</p>
    <p class="score away">${whole(kills[0]!)}</p>
    <p class="score home">${whole(kills[1]!)}</p>
    <p class="percentile-caption">Projected team ${stat}${series ? ', whole series' : ''}</p>
    <p class="win-pct win-away">${sharePct(left)}%</p>
    <p class="tie-line">${series ? `Goes ${sim.match.best_of} maps ${sharePct(decider / sim.draws)}%` : need === 1 ? '' : ''}</p>
    <p class="win-pct win-home">${sharePct(right)}%</p>
    <p class="win-caption">${winLabel}</p>
  </div>`;
}

function tiles(sim: SimMatch): string {
  const teams = sim.match.teams;
  const tile = (label: string, value: string, sub: string) => `<div class="tile"><p class="tile-label">${escapeHtml(label)}</p><p class="tile-value">${escapeHtml(value)}</p><p class="tile-sub">${escapeHtml(sub)}</p></div>`;
  const lead = TITLE_STATS[sim.title][0]!;
  const favorite = sim.winShare >= 0.5 ? 0 : 1;
  const a = teamMean(sim, 0);
  const b = teamMean(sim, 1);
  const margin = a - b;
  const top = [...sim.players].filter((row) => row.draws[lead]).sort((x, y) => meanOf(y.draws[lead]!) - meanOf(x.draws[lead]!))[0];
  const maps = sim.title === 'CS2' && (sim.match.best_of ?? 1) > 1 ? meanOf(sim.maps) : null;
  return `<div class="tiles" aria-label="Key numbers">
    ${tile('Win chance', `${teamSide(teams[favorite]).abbreviation} ${percent(Math.max(sim.winShare, 1 - sim.winShare))}`, sim.chance === null ? 'teams not rated yet' : `${sim.draws.toLocaleString('en-US')} simulations`)}
    ${tile(`${STAT_LABEL[lead]} margin`, `${teamSide(teams[margin >= 0 ? 0 : 1]).abbreviation} +${whole(Math.abs(margin))}`, maps === null ? 'per game' : 'whole series')}
    ${tile(`Total ${STAT_LABEL[lead].toLowerCase()}`, whole(a + b), maps === null ? 'both teams' : `both teams, ${whole(maps)} maps on average`)}
    ${top ? tile('Top fragger', whole(meanOf(top.draws[lead]!)), top.player.name) : ''}
  </div>`;
}

function charts(sim: SimMatch): string {
  const [a, b] = sim.match.teams.map((name) => escapeHtml(teamSide(name).abbreviation));
  const lead = STAT_LABEL[TITLE_STATS[sim.title][0]!];
  const margin = new Float64Array(sim.draws);
  const total = new Float64Array(sim.draws);
  for (let draw = 0; draw < sim.draws; draw += 1) {
    margin[draw] = sim.totals[0][draw]! - sim.totals[1][draw]!;
    total[draw] = sim.totals[0][draw]! + sim.totals[1][draw]!;
  }
  const bin = (values: Float64Array) => {
    const sorted = Float64Array.from(values).sort();
    const span = (sorted[Math.floor(sorted.length * 0.99)] ?? 0) - (sorted[Math.floor(sorted.length * 0.01)] ?? 0);
    return span > 60 ? 5 : span > 30 ? 2 : 1;
  };
  return `<div class="charts" data-block="esp-box-charts">
    <figure class="chart"><figcaption><span>${escapeHtml(lead)} margin</span><span class="legend-pair"><i class="key home"></i>${b} ahead<i class="key away"></i>${a} ahead</span></figcaption>${histogramSvg(margin, { label: `${lead} margin`, binWidth: bin(margin), split: 0, format: (value) => (value > 0 ? `+${value.toFixed(0)}` : value.toFixed(0)) })}</figure>
    <figure class="chart"><figcaption><span>Total ${escapeHtml(lead.toLowerCase())}</span></figcaption>${histogramSvg(total, { label: `Total ${lead.toLowerCase()}`, binWidth: bin(total) })}</figure>
  </div>`;
}

function initials(name: string): string {
  return Array.from(name.replace(/[^\p{L}\p{N}]/gu, '')).slice(0, 2).join('').toUpperCase() || '?';
}

function avatar(name: string): string {
  return `<span class="avatar" aria-hidden="true"><span class="mono">${escapeHtml(initials(name))}</span></span>`;
}

function playedValue(prop: EsportsProp | undefined): number | null {
  return typeof prop?.actual === 'number' && Number.isFinite(prop.actual) ? prop.actual : null;
}

function teamTable(sim: SimMatch, side: 0 | 1, key: string): string {
  const stats = TITLE_STATS[sim.title];
  const perMap = sim.title === 'CS2';
  const rows = sim.players.filter((row) => row.side === side && stats.some((stat) => row.perUnit[stat] !== undefined));
  const name = sim.match.teams[side];
  if (!rows.length) return `<section class="team-box"><h2>${escapeHtml(name)}</h2><p class="prop-note">No projections for this lineup yet.</p></section>`;
  const lead = stats[0]!;
  rows.sort((a, b) => (b.perUnit[lead] ?? 0) - (a.perUnit[lead] ?? 0) || a.player.name.localeCompare(b.player.name));
  const head = stats.map((stat) => `<th title="${escapeHtml(STAT_LABEL[stat])}${perMap ? ' a map' : ''}">${STAT_SHORT[stat]}${perMap ? '/MAP' : ''}</th>`).join('');
  const seriesHead = perMap && (sim.match.best_of ?? 1) > 1 ? `<th title="Kills over the whole series">K/SERIES</th>` : '';
  const body = rows
    .map((row) => {
      const cells = stats
        .map((stat) => {
          const mean = row.perUnit[stat];
          const played = playedValue(row.player.props.find((prop) => prop.stat === stat));
          const mark = played === null ? '' : `<span class="pct" data-actual>Played ${escapeHtml(whole(played))}</span>`;
          return `<td data-label="${STAT_SHORT[stat]}"><span class="stat">${mean === undefined ? '—' : whole(mean)}</span>${mark}</td>`;
        })
        .join('');
      const series = seriesHead ? `<td data-label="K/SERIES"><span class="stat">${row.draws.kills ? whole(meanOf(row.draws.kills)) : '—'}</span></td>` : '';
      const pick = `${key}|${row.player.name}`;
      return `<tr><th scope="row"><span class="who-cell">${avatar(row.player.name)}<button type="button" class="player-btn" data-esp-open="${escapeHtml(pick)}">${escapeHtml(row.player.name)}</button></span></th>${cells}${series}</tr>`;
    })
    .join('');
  const totals = stats.map((stat) => `<td data-label="${STAT_SHORT[stat]}">${whole(rows.reduce((sum, row) => sum + (row.perUnit[stat] ?? 0), 0))}</td>`).join('');
  const seriesTotal = seriesHead ? `<td data-label="K/SERIES">${whole(meanOf(sim.totals[side]))}</td>` : '';
  return `<section class="team-box" data-side="${side === 0 ? 'away' : 'home'}">
    <h2>${escapeHtml(name)}</h2>
    <div class="table-scroll"><table><thead><tr><th>Player</th>${head}${seriesHead}</tr></thead><tbody>${body}<tr data-footer><th scope="row">Team</th>${totals}${seriesTotal}</tr></tbody></table></div>
  </section>`;
}

export function renderEsportsBox(game: EsportsGame, sim: SimMatch): string {
  const match = game.match;
  const where = whereText(match);
  const final = finalText(match);
  const toggles = [
    { id: 'esp-box-score', label: 'Score' },
    { id: 'esp-box-charts', label: 'Charts' },
    { id: 'esp-box-players', label: 'Box scores' },
  ];
  const sub = [game.title, where, formatTip(match.start_time)].filter(Boolean).join(' · ');
  return `<div class="box-view esp-box" data-esp-event="${escapeHtml(game.key)}">
      <div class="toolbar">
        <button type="button" data-esp-back>Back to matches</button>
        <div class="toolbar-title"><h2>${escapeHtml(`${match.teams[0]} vs ${match.teams[1]}`)}</h2><p class="toolbar-sub">${escapeHtml(sub)}</p></div>
      </div>
      ${viewToggles(toggles)}
      <div data-block="esp-box-score">
      <section class="hero">${where ? `<p class="where">${escapeHtml(where)}</p>` : ''}${scoreboard(sim)}</section>
      <p class="status-row"><span class="tip">${escapeHtml(formatTip(match.start_time))}</span><span class="status">${escapeHtml(final ?? (match.status === 'live' ? 'Live' : 'Upcoming'))}</span></p>
      ${tiles(sim)}
      </div>
      ${charts(sim)}
      <div data-block="esp-box-players">
      ${teamTable(sim, 0, game.key)}
      ${teamTable(sim, 1, game.key)}
      </div>
    </div>`;
}

/* ---------- Projections board ---------- */

export type EsportsSort = 'projection' | 'over' | 'under';

export interface EsportsBoardState {
  title: TitleName | null;
  stat: EsportsStat;
  /** A game key, or null for every match on the board. */
  game: string | null;
  query: string;
  /** `${game key}|${player name}`. */
  player: string | null;
  line: string;
  sort: EsportsSort;
  bar: number | null;
}

export function initialEsportsBoard(): EsportsBoardState {
  return { title: null, stat: 'kills', game: null, query: '', player: null, line: '', sort: 'projection', bar: null };
}

const SHOWN_CARDS = 60;

/** A line as typed: a non-negative number in half steps. */
export function parseEsportsLine(raw: string): number | null {
  const value = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(value) || value < 0 || value > 199) return null;
  return Math.round(value * 2) / 2;
}

interface Row {
  game: EsportsGame;
  player: EsportsPlayer;
  prop: EsportsProp;
  scope: PropScope;
  pmf: number[];
  mean: number;
  line: number;
  over: number;
  under: number;
  key: string;
}

/** Matches on the board: upcoming and live ones when there are any, else every match in the file. */
export function boardGames(doc: EsportsDocument, title: TitleName | null): EsportsGame[] {
  const all = ordered(esportsGames(doc).filter((game) => (title === null || game.title === title) && hasProjection(game.match)));
  const open = all.filter((game) => game.match.status !== 'finished');
  return open.length ? open : all;
}

function rowOf(doc: EsportsDocument, game: EsportsGame, player: EsportsPlayer, stat: EsportsStat, state: EsportsBoardState): Row | null {
  const prop = player.props.find((item) => item.stat === stat);
  if (!prop) return null;
  const scope = boardScope(game.title, game.match, prop);
  if (!scope) return null;
  const pmf = propPmf(doc, game.title, prop, scope);
  if (!pmf) return null;
  const key = `${game.key}|${player.name}`;
  const typed = key === state.player ? parseEsportsLine(state.line) : null;
  const line = typed ?? evenLine(pmf);
  const chances = pmfChances(pmf, line);
  return { game, player, prop, scope, pmf, mean: pmfMean(pmf), line, over: chances.over, under: chances.under, key };
}

function statsFor(games: readonly EsportsGame[]): EsportsStat[] {
  const out: EsportsStat[] = [];
  for (const name of TITLES) if (games.some((game) => game.title === name)) for (const stat of TITLE_STATS[name]) if (!out.includes(stat)) out.push(stat);
  return out;
}

function boardRows(doc: EsportsDocument, games: readonly EsportsGame[], state: EsportsBoardState): Row[] {
  const query = state.query.trim().toLowerCase();
  const rows: Row[] = [];
  for (const game of games) {
    if (state.game && game.key !== state.game) continue;
    for (const player of game.match.players) {
      if (query && !player.name.toLowerCase().includes(query) && !player.team.toLowerCase().includes(query)) continue;
      const row = rowOf(doc, game, player, state.stat, state);
      if (row) rows.push(row);
    }
  }
  const by = state.sort === 'over' ? (row: Row) => row.over : state.sort === 'under' ? (row: Row) => row.under : (row: Row) => row.mean;
  return rows.sort((a, b) => by(b) - by(a) || b.mean - a.mean || a.player.name.localeCompare(b.player.name));
}

const SCOPE_WORD: Record<PropScope, string> = { game: 'a game', map: 'a map', maps12: 'maps 1–2' };

function subLine(row: Row): string {
  const enemy = row.player.team === row.game.match.teams[0] ? row.game.match.teams[1] : row.game.match.teams[0];
  return `${row.player.team} vs ${enemy} · ${TITLE_SHORT[row.game.title]} · ${SCOPE_WORD[row.scope]}`;
}

/** The value he played, on the board's scope when it can be read there. CS2 results are a map's average. */
function hadText(row: Row): string | null {
  const played = playedValue(row.prop);
  if (played === null) return null;
  const text = whole(played);
  return row.game.title === 'CS2' ? `Had ${text} a map` : `Had ${text}`;
}

/** Recent games are on a per-game or per-map scale, so they grade a line only on that scale. */
function recentGrades(row: Row): boolean {
  return row.scope !== 'maps12';
}

function hitRate(values: readonly number[], line: number, last: number): { hits: number; games: number } {
  const played = values.slice(-last);
  return { hits: played.filter((value) => value > line).length, games: played.length };
}

function cardHtml(row: Row, selected: boolean): string {
  const lead = row.over > row.under + 1e-9 ? 'over' : row.under > row.over + 1e-9 ? 'under' : '';
  const recent = row.prop.recent ?? [];
  const l10 = recentGrades(row) ? hitRate(recent, row.line, 10) : { hits: 0, games: 0 };
  const hits = l10.games ? `<span class="pick-hits"><span class="hit-chip">L${l10.games} over ${escapeHtml(lineText(row.line))}: ${l10.hits}/${l10.games}</span></span>` : '';
  const had = hadText(row);
  const team = teamSide(row.player.team);
  return `<li class="pick-card${selected ? ' is-selected' : ''}"${lead ? ` data-lean="${lead}"` : ''}>
      <button type="button" class="pick-hit" data-espb-player="${escapeHtml(row.key)}" aria-pressed="${selected ? 'true' : 'false'}">
        <span class="pick-head">
          <span class="pick-face">${avatar(row.player.name)}<span class="logo pick-logo"><span class="mono">${escapeHtml(team.abbreviation)}</span></span></span>
          <span class="pick-who"><span class="pick-name">${escapeHtml(row.player.name)}</span><span class="pick-sub">${escapeHtml(subLine(row))}</span></span>
        </span>
        <span class="pick-numbers">
          <span class="pick-stat pick-proj"><span class="pick-label">Projection</span><span class="pick-value">${whole(row.mean)}</span></span>
          <span class="pick-stat pick-line"><span class="pick-label">Line</span><span class="pick-value">${escapeHtml(lineText(row.line))}</span>${had ? `<span class="pick-open">${escapeHtml(had)}</span>` : ''}</span>
        </span>
        <span class="pick-spark">${sparkBarsSvg(pmfValues(row.pmf, 1_000), row.line, `${row.player.name}: ${STAT_LABEL[row.prop.stat]} in simulated games`)}</span>
        <span class="pick-odds">
          <span class="pick-side" data-side="over"${lead === 'over' ? ' data-lead' : ''}><span class="pick-side-name">Over</span><span class="pick-pct">${percent(row.over)}</span></span>
          <span class="pick-meter" aria-hidden="true"><span class="pick-meter-fill" style="width:${(row.over * 100).toFixed(1)}%"></span></span>
          <span class="pick-side" data-side="under"${lead === 'under' ? ' data-lead' : ''}><span class="pick-side-name">Under</span><span class="pick-pct">${percent(row.under)}</span></span>
        </span>
        ${hits}
      </button>
    </li>`;
}

function recentHtml(row: Row, bar: number | null): string {
  const recent = row.prop.recent ?? [];
  const label = STAT_LABEL[row.prop.stat];
  const unit = row.game.title === 'CS2' ? 'map average' : 'game';
  if (!recent.length) return '<p class="prop-note">No recent games for this player in the feed yet.</p>';
  const graded = recentGrades(row);
  const points: HistoryBarPoint[] = recent.map((value, index) => {
    const ago = recent.length - index;
    return { oppLabel: ago === 1 ? 'Last' : `${ago} ago`, shortDate: '', value, ariaLabel: `${ago === 1 ? 'Last game' : `${ago} games ago`}: ${whole(value)} ${label.toLowerCase()}` };
  });
  const average = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  const active = bar !== null && bar >= 0 && bar < points.length ? bar : points.length - 1;
  const picked = recent[active]!;
  const l5 = hitRate(recent, row.line, 5);
  const l10 = hitRate(recent, row.line, 10);
  const kpis = graded
    ? `<div><dt>L${l5.games} over</dt><dd>${l5.hits}/${l5.games}</dd><span>most recent</span></div><div><dt>L${l10.games} over</dt><dd>${l10.hits}/${l10.games}</dd><span>line ${escapeHtml(lineText(row.line))}</span></div>`
    : '';
  const verdict = graded ? (picked === row.line ? 'push' : picked > row.line ? 'over' : 'under') : null;
  return `<dl class="history-kpis">
      <div><dt>L${recent.length} avg</dt><dd>${whole(average)}</dd><span>${unit === 'game' ? 'per game' : 'per map'}</span></div>
      ${kpis}
    </dl>
    <div class="history-chart-wrap">${historyBarsSvg(points, graded ? row.line : null, active, `Last ${points.length} ${unit === 'game' ? 'games' : 'series'}, ${label.toLowerCase()}${unit === 'game' ? '' : ' a map'}`)}</div>
    <div class="history-callout"><div class="callout-main"><span class="callout-date">${escapeHtml(points[active]!.oppLabel)}</span><strong>${escapeHtml(whole(picked))} ${escapeHtml(label.toLowerCase())}${unit === 'game' ? '' : ' a map'}</strong>${verdict ? `<span class="result-pill ${verdict}">${verdict} ${escapeHtml(lineText(row.line))}</span>` : ''}</div></div>`;
}

function detailHtml(doc: EsportsDocument, row: Row, state: EsportsBoardState): string {
  const label = STAT_LABEL[row.prop.stat];
  const pills = TITLE_STATS[row.game.title]
    .map((stat) => {
      const other = rowOf(doc, row.game, row.player, stat, { ...state, line: '' });
      if (!other) return '';
      return `<button type="button" class="market-pill" data-espb-stat="${stat}" aria-pressed="${stat === row.prop.stat ? 'true' : 'false'}"><span class="pill-name">${STAT_SHORT[stat]}</span><span class="pill-val">${whole(other.mean)}</span></button>`;
    })
    .join('');
  const typed = parseEsportsLine(state.line);
  const chances = pmfChances(row.pmf, row.line);
  const had = hadText(row);
  const played = playedValue(row.prop);
  const final = had && played !== null && row.scope !== 'maps12'
    ? `<p class="prop-note">Final: <strong>${escapeHtml(had.replace(/^Had /, ''))}</strong> ${escapeHtml(label.toLowerCase())}, ${played > row.line ? 'over' : played < row.line ? 'under' : 'push on'} ${escapeHtml(lineText(row.line))}.</p>`
    : had
      ? `<p class="prop-note">${escapeHtml(had)}.</p>`
      : '';
  return `<section class="team-box projection-detail espb-detail" aria-label="${escapeHtml(row.player.name)}">
      <div class="espb-detail-head">
        ${avatar(row.player.name)}
        <div class="pick-who"><h2 class="pick-name">${escapeHtml(row.player.name)}</h2><p class="pick-sub">${escapeHtml(subLine(row))} · ${escapeHtml(formatTip(row.game.match.start_time))}</p></div>
        <button type="button" class="ghost mini-action" data-espb-close>Close</button>
      </div>
      <div class="market-pills" role="group" aria-label="Stat">${pills}</div>
      <div class="espb-line-row">
        <label class="field espb-line"><span class="field-label">Line</span>
          <span class="espb-stepper"><button type="button" class="ghost" data-espb-step="-1" aria-label="Lower the line">−</button><input data-espb-line inputmode="decimal" value="${escapeHtml(typed !== null ? state.line : lineText(row.line))}" aria-label="${escapeHtml(label)} line"><button type="button" class="ghost" data-espb-step="1" aria-label="Raise the line">+</button></span>
        </label>
        <div class="espb-chances">
          <span class="pick-side" data-side="over"${chances.over > chances.under ? ' data-lead' : ''}><span class="pick-side-name">Over ${escapeHtml(lineText(row.line))}</span><span class="pick-pct">${percent(chances.over)}</span></span>
          ${chances.push > 0.005 ? `<span class="pick-side"><span class="pick-side-name">Push</span><span class="pick-pct">${percent(chances.push)}</span></span>` : ''}
          <span class="pick-side" data-side="under"${chances.under > chances.over ? ' data-lead' : ''}><span class="pick-side-name">Under ${escapeHtml(lineText(row.line))}</span><span class="pick-pct">${percent(chances.under)}</span></span>
          <span class="pick-side"><span class="pick-side-name">Projection</span><span class="pick-pct">${whole(row.mean)}</span></span>
        </div>
      </div>
      ${final}
      <figure class="chart projection-chart">
        <figcaption><span>${escapeHtml(label)}, ${escapeHtml(SCOPE_WORD[row.scope])}, in 10,000 simulations</span><span class="legend-pair"><i class="key under"></i>Under<i class="key push"></i>Push<i class="key over"></i>Over</span></figcaption>
        ${propBarsSvg(pmfValues(row.pmf, 10_000), row.line, `${label} in simulations for ${row.player.name}`)}
      </figure>
      <h3 class="espb-sub">Recent ${row.game.title === 'CS2' ? 'series' : 'games'}</h3>
      ${recentHtml(row, state.bar)}
    </section>`;
}

function gameStrip(games: readonly EsportsGame[], state: EsportsBoardState): string {
  const all = `<button type="button" class="game-chip" data-espb-game="" aria-pressed="${state.game === null ? 'true' : 'false'}"><span class="game-row-head"><span class="abbr">All matches</span></span><span class="tip">${games.length} on the board</span></button>`;
  const chips = games
    .map((game) => {
      const [a, b] = game.match.teams.map((name) => teamSide(name).abbreviation);
      const when = game.match.status === 'finished' ? 'Final' : game.match.status === 'live' ? 'Live' : formatTip(game.match.start_time);
      return `<button type="button" class="game-chip" data-espb-game="${escapeHtml(game.key)}" aria-pressed="${state.game === game.key ? 'true' : 'false'}" title="${escapeHtml(`${game.match.teams[0]} vs ${game.match.teams[1]}`)}"><span class="game-row-head"><span class="abbr">${escapeHtml(`${a} vs ${b}`)}</span></span><span class="tip">${escapeHtml(`${TITLE_SHORT[game.title]} · ${when}`)}</span></button>`;
    })
    .join('');
  return `<nav class="game-strip" aria-label="Matches">${all}${chips}</nav>`;
}

function sortBar(sort: EsportsSort): string {
  const button = (value: EsportsSort, label: string) => `<button type="button" class="mini-tab" data-espb-sort="${value}" aria-pressed="${sort === value ? 'true' : 'false'}">${label}</button>`;
  return `<div class="mini-tabs board-sort" role="group" aria-label="Order the board">${button('projection', 'Projection')}${button('over', 'Highest over')}${button('under', 'Highest under')}</div>`;
}

function pickedRow(doc: EsportsDocument, state: EsportsBoardState): Row | null {
  if (!state.player) return null;
  const cut = state.player.lastIndexOf('|');
  const game = findEsportsGame(doc, state.player.slice(0, cut));
  const player = game?.match.players.find((item) => item.name === state.player!.slice(cut + 1));
  if (!game || !player) return null;
  return rowOf(doc, game, player, state.stat, state);
}

export function renderEsportsBoard(doc: EsportsDocument, state: EsportsBoardState): string {
  const intro = `<header class="projection-intro"><div class="projection-titles"><h2>Projections</h2></div></header>`;
  const games = boardGames(doc, state.title);
  const chips = titleChips(doc, state.title, 'data-espb-title');
  if (!games.length) return `<div class="projection-page esp-props">${intro}${chips}<p class="state">No match on the board has projections yet.</p></div>`;
  const stats = statsFor(games);
  const stat = stats.includes(state.stat) ? state.stat : stats[0]!;
  const current = { ...state, stat };
  const pills = stats.map((item) => `<button type="button" class="market-pill" data-espb-stat="${item}" aria-pressed="${item === stat ? 'true' : 'false'}"><span class="pill-name">${STAT_LABEL[item]}</span></button>`).join('');
  const picked = pickedRow(doc, current);
  const rows = boardRows(doc, games, current);
  const shown = rows.slice(0, SHOWN_CARDS);
  if (picked && !shown.some((row) => row.key === picked.key) && rows.some((row) => row.key === picked.key)) shown.push(picked);
  const scope = state.game ? games.find((game) => game.key === state.game) : null;
  const title = `${STAT_LABEL[stat]} · ${scope ? `${scope.match.teams[0]} vs ${scope.match.teams[1]}` : 'every match'}`;
  const note = rows.length > shown.length ? `Top ${shown.length} of ${rows.length}.` : '';
  const board = `<section class="team-box projection-board"><div class="board-head"><h2>${escapeHtml(title)}</h2></div>
      <div class="board-tools">${sortBar(state.sort)}</div>
      ${note ? `<p class="board-grade-note">${escapeHtml(note)}</p>` : ''}
      ${rows.length ? `<ul class="pick-grid">${shown.map((row) => cardHtml(row, row.key === state.player)).join('')}</ul>` : '<p class="prop-note">No player matches.</p>'}
    </section>`;
  return `<div class="projection-page esp-props">
      ${intro}
      ${chips}
      ${gameStrip(games, state)}
      <div class="projection-controls">
        <div class="market-pills" role="group" aria-label="Stat">${pills}</div>
        <label class="field projection-search"><span class="field-label">Find a player</span><input data-espb-search type="search" value="${escapeHtml(state.query)}" placeholder="Search a player or team" autocomplete="off"></label>
      </div>
      <div class="projection-layout is-wide"><div class="projection-main">
        ${picked ? detailHtml(doc, picked, state) : ''}
        ${board}
      </div></div>
    </div>`;
}

/** Applies a click inside the esports projections tab. Null when the click was not for the tab. */
export function esportsBoardClick(target: Element, state: EsportsBoardState, doc: EsportsDocument | null): EsportsBoardState | null {
  const title = target.closest<HTMLElement>('[data-espb-title]');
  if (title) {
    const value = title.dataset.espbTitle;
    return { ...state, title: isTitleName(value) ? value : null, game: null, player: null, line: '', bar: null };
  }
  const stat = target.closest<HTMLElement>('[data-espb-stat]');
  if (stat) {
    const value = stat.dataset.espbStat as EsportsStat | undefined;
    if (!value || !(value in STAT_LABEL)) return state;
    return { ...state, stat: value, line: '', bar: null };
  }
  const game = target.closest<HTMLElement>('[data-espb-game]');
  if (game) return { ...state, game: game.dataset.espbGame || null };
  const sort = target.closest<HTMLElement>('[data-espb-sort]');
  if (sort) {
    const value = sort.dataset.espbSort;
    return value === 'projection' || value === 'over' || value === 'under' ? { ...state, sort: value } : state;
  }
  const player = target.closest<HTMLElement>('[data-espb-player]');
  if (player) {
    const key = player.dataset.espbPlayer ?? null;
    return key === state.player ? { ...state, player: null, line: '', bar: null } : { ...state, player: key, line: '', bar: null };
  }
  if (target.closest('[data-espb-close]')) return { ...state, player: null, line: '', bar: null };
  const step = target.closest<HTMLElement>('[data-espb-step]');
  if (step && doc) {
    const row = pickedRow(doc, state);
    if (!row) return state;
    return { ...state, line: lineText(Math.max(0.5, row.line + Number(step.dataset.espbStep ?? 0))) };
  }
  const bar = target.closest<HTMLElement>('[data-history-bar]');
  if (bar && target.closest('.espb-detail')) return { ...state, bar: Number(bar.dataset.historyBar) };
  return null;
}

/** The board state that opens a player picked in a box score. */
export function openEsportsPlayer(doc: EsportsDocument, key: string, state: EsportsBoardState): EsportsBoardState {
  const cut = key.lastIndexOf('|');
  const game = findEsportsGame(doc, key.slice(0, cut));
  if (!game) return state;
  const player = game.match.players.find((item) => item.name === key.slice(cut + 1));
  const stat = player?.props.find((prop) => prop.projection)?.stat ?? TITLE_STATS[game.title][0]!;
  return { ...state, title: game.title, game: game.key, player: key, stat, line: '', bar: null, query: '' };
}
