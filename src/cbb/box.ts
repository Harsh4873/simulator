import { histogramSvg } from '../charts.ts';
import { formatTip } from '../date.ts';
import { cbbHeadshotUrl, paletteStyle } from '../display.ts';
import { avatarMarkup, escapeHtml, viewToggles } from '../slate.ts';
import { cbbSeed, playCbbPlan, readCbbCalibration, PLAYER_STATS, type Calibration, type PlanPlayer, type PlayerStat, type SimulatedGame, type TeamPlan } from './model.ts';
import type { CbbCard, CbbPlayerCard, CbbSlateSide } from './slate.ts';

/**
 * The college basketball box score the Simulate button opens. It plays the game's published plan on the page with the
 * seed and draw count the build used, so its numbers are the card's, and lays the result out like the NBA box score.
 */

export interface CbbBoxResult {
  result: SimulatedGame;
  calibration: Calibration;
  /** Home minus away and both teams' points, draw by draw. */
  margins: Float64Array;
  combined: Float64Array;
}

/** Plays a game from its published plan, or null when the file carries no plan. */
export function playCbbGame(card: CbbCard): CbbBoxResult | null {
  const sim = card.sim;
  const plan = sim?.plan;
  if (!sim || !plan) return null;
  const result = playCbbPlan(plan, sim.draws, cbbSeed(card.id));
  const { homePoints, awayPoints } = result.raw;
  return {
    result,
    calibration: readCbbCalibration(plan.calibration),
    margins: homePoints.map((points, draw) => points - awayPoints[draw]!),
    combined: homePoints.map((points, draw) => points + awayPoints[draw]!),
  };
}

function quantile(sorted: ArrayLike<number>, q: number): number {
  if (!sorted.length) return 0;
  const position = (sorted.length - 1) * q;
  const lo = Math.floor(position);
  const hi = Math.ceil(position);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (position - lo);
}

function sortedOf(values: ArrayLike<number>): Float64Array {
  return Float64Array.from(values).sort();
}

const percent = (share: number) => (share * 100).toFixed(share > 0 && share < 0.01 ? 1 : 0);
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)}`;

function shareOf(values: ArrayLike<number>, test: (value: number) => boolean): number {
  let count = 0;
  for (let index = 0; index < values.length; index += 1) if (test(values[index]!)) count += 1;
  return count / Math.max(1, values.length);
}

function logoMarkup(side: CbbSlateSide): string {
  const url = side.logo_url;
  const mono = `<span class="mono"${url ? ' hidden' : ''}>${escapeHtml(side.abbreviation)}</span>`;
  const image = url ? `<img referrerpolicy="no-referrer" alt="${escapeHtml(side.name)}" src="${escapeHtml(url)}" width="56" height="56">` : '';
  return `<span class="logo">${image}${mono}</span>`;
}

const rankedAbbr = (side: CbbSlateSide) => `${side.rank ? `${side.rank} ` : ''}${side.abbreviation}`;

function scoreboard(card: CbbCard, box: CbbBoxResult): string {
  const projection = box.result.projection;
  const home = projection.home_win;
  const away = 1 - home;
  const awayPoints = sortedOf(box.result.raw.awayPoints);
  const homePoints = sortedOf(box.result.raw.homePoints);
  const margins = box.margins;
  const label = `Away wins ${percent(away)}%. Home wins ${percent(home)}%.`;
  return `<div class="scoreboard">
    <div class="team-head away">${logoMarkup(card.away)}<div class="head-id"><span class="side-role">Away</span><p class="abbr away">${escapeHtml(rankedAbbr(card.away))}</p></div></div>
    <div class="bar-slot">
      <div class="winbar" role="img" aria-label="${label}">
        <span class="seg seg-away" style="flex-grow: ${away}"></span>
        <span class="seg seg-home" style="flex-grow: ${home}"></span>
      </div>
    </div>
    <div class="team-head home">${logoMarkup(card.home)}<div class="head-id"><span class="side-role">Home</span><p class="abbr home">${escapeHtml(rankedAbbr(card.home))}</p></div></div>
    <p class="club-name away">${escapeHtml(card.away.name)}</p>
    <p class="club-name home">${escapeHtml(card.home.name)}</p>
    <p class="score away">${Math.round(projection.away_points.mean)}</p>
    <p class="score home">${Math.round(projection.home_points.mean)}</p>
    <p class="interval away">${Math.round(quantile(awayPoints, 0.05))}–${Math.round(quantile(awayPoints, 0.95))}</p>
    <p class="interval home">${Math.round(quantile(homePoints, 0.05))}–${Math.round(quantile(homePoints, 0.95))}</p>
    <p class="interval-caption">5th to 95th percentile</p>
    <p class="percentile-caption">Expected points from ${projection.draws.toLocaleString('en-US')} games</p>
    <p class="margin-caption">Mean margin ${signed(projection.margin.mean)} home. Median margin ${signed(projection.margin.p50)}. Home by 10+ ${percent(shareOf(margins, (value) => value >= 10))}%. Home by 20+ ${percent(shareOf(margins, (value) => value >= 20))}%. Away by 10+ ${percent(shareOf(margins, (value) => value <= -10))}%. Away by 20+ ${percent(shareOf(margins, (value) => value <= -20))}%.</p>
    <p class="win-pct win-away">${percent(away)}%</p>
    <p class="tie-line">Overtime ${percent(projection.overtime)}%</p>
    <p class="win-pct win-home">${percent(home)}%</p>
    <p class="win-caption">Win chance, calibrated on earlier games</p>
  </div>`;
}

export interface CbbBoxLine {
  /** Average over every draw, games he sits included, so a team's rows add up the way a box score does. */
  mean: number;
  /** Share of draws he played. */
  play: number;
}

const lineMemo = new WeakMap<CbbBoxResult, Map<string, CbbBoxLine>>();

/** A player's expected line for one stat, with the card's mean scale. Each is summarized once per box score. */
export function cbbBoxLine(box: CbbBoxResult, id: string, stat: PlayerStat): CbbBoxLine {
  let memo = lineMemo.get(box);
  if (!memo) lineMemo.set(box, (memo = new Map()));
  const key = `${id}:${stat}`;
  const known = memo.get(key);
  if (known) return known;
  const series = box.result.raw.players.get(id)?.[PLAYER_STATS.indexOf(stat)];
  let line: CbbBoxLine = { mean: 0, play: 0 };
  if (series?.length) {
    const scale = box.calibration.bias[stat] ?? 1;
    let sum = 0;
    let played = 0;
    for (const value of series) {
      if (Number.isNaN(value)) continue;
      sum += value * scale;
      played += 1;
    }
    line = { mean: sum / series.length, play: played / series.length };
  }
  memo.set(key, line);
  return line;
}

const COLUMNS: { key: PlayerStat; label: string; title: string }[] = [
  { key: 'min', label: 'MIN', title: 'Minutes' },
  { key: 'pts', label: 'PTS', title: 'Points' },
  { key: 'reb', label: 'REB', title: 'Rebounds' },
  { key: 'ast', label: 'AST', title: 'Assists' },
  { key: 'tpm', label: '3PM', title: 'Threes made' },
  { key: 'pra', label: 'PRA', title: 'Points, rebounds and assists' },
];

function playedMark(actual: CbbPlayerCard['actual'] | undefined, key: PlayerStat): string {
  const value = actual?.[key];
  return typeof value === 'number' ? `<span class="pct" data-actual>Played ${Math.round(value)}</span>` : '';
}

/** Regulars play in about 98% of draws; only a real doubt about playing gets a chip. */
const DOUBT_BELOW = 0.9;

function statusMark(play: number, actual: CbbPlayerCard['actual'] | undefined): string {
  if (actual === null) return ' <span class="chip">Did not play</span>';
  if (play >= DOUBT_BELOW) return '';
  return ` <span class="chip">${escapeHtml(`plays ${Math.round(play * 100)}%`)}</span>`;
}

/** Players the box score lists for one side: those the card published, so a side seen in too few box scores shows none. */
function sidePlayers(card: CbbCard, plan: TeamPlan, side: 'away' | 'home'): PlanPlayer[] {
  const published = new Set((card.sim?.players ?? []).filter((player) => player.side === side).map((player) => player.id));
  return plan.players.filter((player) => published.has(player.id));
}

function teamBox(side: 'away' | 'home', card: CbbCard, plan: TeamPlan, box: CbbBoxResult, actual: Map<string, CbbPlayerCard>): string {
  const team = side === 'away' ? card.away : card.home;
  const rows = sidePlayers(card, plan, side)
    .map((player) => ({ player, minutes: cbbBoxLine(box, player.id, 'min') }))
    .filter((row) => row.minutes.play > 0)
    .sort((a, b) => b.minutes.mean - a.minutes.mean || a.player.name.localeCompare(b.player.name));
  const title = `<h2>${side === 'away' ? 'Away' : 'Home'} · ${escapeHtml(team.name)}</h2>`;
  if (!rows.length) return `<section class="team-box" data-side="${side}">${title}<p class="state">No player lines: too few box scores this season.</p></section>`;
  const head = COLUMNS.map((column) => `<th title="${escapeHtml(column.title)}">${column.label}</th>`).join('');
  const body = rows
    .map(({ player, minutes }) => {
      const did = actual.get(player.id)?.actual;
      const cells = COLUMNS.map((column) => {
        const line = cbbBoxLine(box, player.id, column.key);
        return `<td data-col="${column.key}" data-label="${column.label}"><span class="stat">${line.mean.toFixed(1)}</span>${playedMark(did, column.key)}</td>`;
      }).join('');
      return `<tr><th scope="row"><span class="who-cell">${avatarMarkup(player.name, player.id, cbbHeadshotUrl(player.id))}<button type="button" class="player-btn" data-cbb-athlete="${escapeHtml(player.id)}">${escapeHtml(player.name)}</button><span class="side-role">${escapeHtml(player.position)}</span>${statusMark(minutes.play, did)}</span></th>${cells}</tr>`;
    })
    .join('');
  const totals = COLUMNS.map((column) => {
    const sum = rows.reduce((total, row) => total + cbbBoxLine(box, row.player.id, column.key).mean, 0);
    return `<td data-col="${column.key}" data-label="${column.label}">${column.key === 'min' ? Math.round(sum) : sum.toFixed(1)}</td>`;
  }).join('');
  return `<section class="team-box" data-side="${side}">
    ${title}
    <div class="table-scroll"><table><thead><tr><th>Player</th>${head}</tr></thead><tbody>${body}<tr data-footer><th scope="row">Expected</th>${totals}</tr></tbody></table></div>
  </section>`;
}

function keyTiles(card: CbbCard, box: CbbBoxResult): string {
  const projection = box.result.projection;
  const home = projection.home_win;
  const favorite = home >= 0.5 ? card.home : card.away;
  const leader = projection.margin.mean >= 0 ? card.home : card.away;
  const tile = (label: string, value: string, sub: string) => `<div class="tile"><p class="tile-label">${label}</p><p class="tile-value">${value}</p><p class="tile-sub">${sub}</p></div>`;
  const plan = card.sim!.plan!;
  const top = [...sidePlayers(card, plan.away, 'away'), ...sidePlayers(card, plan.home, 'home')]
    .map((player) => ({ player, points: cbbBoxLine(box, player.id, 'pts').mean }))
    .sort((a, b) => b.points - a.points || a.player.name.localeCompare(b.player.name))[0];
  return `<div class="tiles" aria-label="Key numbers">
    ${tile('Win chance', `${escapeHtml(favorite.abbreviation)} ${percent(Math.max(home, 1 - home))}%`, `share of ${projection.draws.toLocaleString('en-US')} games, calibrated`)}
    ${tile('Projected margin', `${escapeHtml(leader.abbreviation)} by ${Math.abs(projection.margin.mean).toFixed(1)}`, `median home margin ${signed(projection.margin.p50)}`)}
    ${tile('Projected total', projection.combined.mean.toFixed(1), `mean of ${projection.draws.toLocaleString('en-US')} games`)}
    ${top ? tile('Top scorer', top.points.toFixed(1), escapeHtml(top.player.name)) : ''}
  </div>`;
}

function chartsPanel(card: CbbCard, box: CbbBoxResult): string {
  const away = escapeHtml(card.away.abbreviation);
  const home = escapeHtml(card.home.abbreviation);
  return `<div class="charts" data-block="cbb-box-charts">
    <figure class="chart"><figcaption><span>Home margin</span><span class="legend-pair"><i class="key away"></i>${away} wins<i class="key home"></i>${home} wins</span></figcaption>${histogramSvg(box.margins, { label: `${home} margin (home minus away)`, binWidth: 2, split: 0, format: (value) => (value > 0 ? `+${value.toFixed(0)}` : value.toFixed(0)) })}</figure>
    <figure class="chart"><figcaption><span>Total points</span><span class="legend-pair">shaded: middle 80%</span></figcaption>${histogramSvg(box.combined, { label: 'Total points', binWidth: 4 })}</figure>
  </div>`;
}

/** The game's final-score totals or home margins, draw by draw, for the line check. */
export function cbbGameLineValues(box: CbbBoxResult, kind: 'total' | 'margin'): Float64Array {
  return kind === 'total' ? box.combined : box.margins;
}

function linesPanel(box: CbbBoxResult): string {
  const describe = (kind: 'total' | 'margin') => {
    const values = sortedOf(cbbGameLineValues(box, kind));
    let sum = 0;
    for (const value of values) sum += value;
    const mean = values.length ? sum / values.length : 0;
    const name = kind === 'total' ? 'Total points' : 'Home margin';
    return `<p>${name}: mean ${mean.toFixed(1)}; median ${quantile(values, 0.5).toFixed(0)}.</p><label>${kind} line <input type="number" step="0.5" data-game-line="${kind}"></label><p data-line-result="${kind}" role="status">Enter a line.</p>`;
  };
  return `<section class="dist-panel" data-block="cbb-box-lines" aria-label="Game distributions"><h3>Check a line</h3><p>Margin is home minus away.</p>${describe('total')}${describe('margin')}</section>`;
}

function statusLine(card: CbbCard): string {
  if (card.status === 'final' && card.away.score !== null && card.home.score !== null) return `Final: ${card.away.abbreviation} ${card.away.score}, ${card.home.abbreviation} ${card.home.score}`;
  if (card.status === 'in_progress') return 'In progress';
  return 'Scheduled';
}

function whereOf(card: CbbCard): string {
  if (card.neutral_site) return card.venue ? `${card.venue} · neutral site` : 'Neutral site';
  return card.venue ?? `At ${card.home.short_name}`;
}

export function renderCbbBox(card: CbbCard, box: CbbBoxResult): string {
  const plan = card.sim?.plan;
  if (!plan) return '<p class="state" role="alert">This game has no simulation plan.</p>';
  const actual = new Map((card.sim?.players ?? []).map((player) => [player.id, player]));
  const toggles = [
    { id: 'cbb-box-score', label: 'Score' },
    { id: 'cbb-box-charts', label: 'Charts' },
    { id: 'cbb-box-lines', label: 'Line check' },
    { id: 'cbb-box-players', label: 'Box scores' },
  ];
  const where = whereOf(card);
  const accent = (side: CbbSlateSide) => ({ color: side.color ?? undefined, alternate_color: side.alternate_color ?? undefined });
  const recordOf = (side: CbbSlateSide) => (side.record ? ` (${side.record})` : '');
  return `<div class="box-view" data-cbb-event="${escapeHtml(card.id)}" style="${paletteStyle(accent(card.away), accent(card.home))}">
      <div class="toolbar">
        <button type="button" data-cbb-back>Back to games</button>
        <div class="toolbar-title"><h2>${escapeHtml(card.away.abbreviation)} @ ${escapeHtml(card.home.abbreviation)}</h2><p class="toolbar-sub">${escapeHtml(`Away ${card.away.name}${recordOf(card.away)} · Home ${card.home.name}${recordOf(card.home)} · ${where} · ${formatTip(card.start_time)}`)}</p></div>
      </div>
      ${viewToggles(toggles)}
      <div data-block="cbb-box-score">
      <section class="hero"><p class="where">${escapeHtml(where)}</p>${scoreboard(card, box)}</section>
      <p class="status-row"><span class="tip">${escapeHtml(formatTip(card.start_time))}</span><span class="status">${escapeHtml(statusLine(card))}</span></p>
      ${keyTiles(card, box)}
      </div>
      ${chartsPanel(card, box)}
      ${linesPanel(box)}
      <div data-block="cbb-box-players">
      ${teamBox('away', card, plan.away, box, actual)}
      ${teamBox('home', card, plan.home, box, actual)}
      </div>
    </div>`;
}
