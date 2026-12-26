import { bookLine, pct, whole } from '../format.ts';
import { pointSummary, renderScoreboard } from '../scoreboard.ts';
import { histogramSvg } from '../charts.ts';
import { formatTip } from '../date.ts';
import { cbbHeadshotUrl, paletteStyle } from '../display.ts';
import { boxHeader, keyTile, lineCheck, marginText } from '../box-page.ts';
import { avatarMarkup, escapeHtml } from '../slate.ts';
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
  const { projection, raw } = box.result;
  const margins = box.margins;
  const team = (side: CbbSlateSide, scores: Float64Array, mean: number) => {
    const sorted = sortedOf(scores);
    return {
      abbreviation: side.abbreviation, heading: rankedAbbr(side), name: side.record ? `${side.name} (${side.record})` : side.name, logo: logoMarkup(side), scores,
      ...pointSummary(mean, quantile(sorted, 0.05), quantile(sorted, 0.95)),
    };
  };
  return renderScoreboard({
    away: team(card.away, raw.awayPoints, projection.away_points.mean),
    home: team(card.home, raw.homePoints, projection.home_points.mean),
    homeWin: projection.home_win,
    middle: `Overtime ${pct(projection.overtime)}`,
    caption: 'The point ranges cover the middle 90% of the simulated games.',
    margin: marginText(card.away.abbreviation, card.home.abbreviation, projection.margin.mean, 10, shareOf(margins, (value) => value <= -10), shareOf(margins, (value) => value >= 10)),
  });
}

export interface CbbBoxLine {
  /** Average over every draw, games he sits included, so a team's rows add up the way a box score does. */
  mean: number;
  /** Share of draws he played. */
  play: number;
}

const lineMemo = new WeakMap<CbbBoxResult, Map<string, CbbBoxLine>>();

/** A player's expected line for one stat. Each is summarized once per box score. */
export function cbbBoxLine(box: CbbBoxResult, id: string, stat: PlayerStat): CbbBoxLine {
  let memo = lineMemo.get(box);
  if (!memo) lineMemo.set(box, (memo = new Map()));
  const key = `${id}:${stat}`;
  const known = memo.get(key);
  if (known) return known;
  const series = box.result.raw.players.get(id)?.[PLAYER_STATS.indexOf(stat)];
  let line: CbbBoxLine = { mean: 0, play: 0 };
  if (series?.length) {
    let sum = 0;
    let played = 0;
    for (const value of series) {
      if (Number.isNaN(value)) continue;
      sum += value;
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
  return typeof value === 'number' ? `<span class="pct" data-actual>had ${Math.round(value)}</span>` : '';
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
  const title = `<h2>${escapeHtml(team.name)}</h2>`;
  if (!rows.length) return `<section class="team-box" data-side="${side}">${title}<p class="state">No player lines: too few box scores this season.</p></section>`;
  const head = COLUMNS.map((column) => `<th title="${escapeHtml(column.title)}">${column.label}</th>`).join('');
  const body = rows
    .map(({ player, minutes }) => {
      const did = actual.get(player.id)?.actual;
      const cells = COLUMNS.map((column) => {
        const line = cbbBoxLine(box, player.id, column.key);
        return `<td data-col="${column.key}" data-label="${column.label}"><span class="stat">${whole(line.mean)}</span>${playedMark(did, column.key)}</td>`;
      }).join('');
      return `<tr><th scope="row"><span class="who-cell">${avatarMarkup(player.name, player.id, cbbHeadshotUrl(player.id))}<button type="button" class="player-btn" data-cbb-athlete="${escapeHtml(player.id)}">${escapeHtml(player.name)}</button><span class="side-role">${escapeHtml(player.position)}</span>${statusMark(minutes.play, did)}</span></th>${cells}</tr>`;
    })
    .join('');
  const totals = COLUMNS.map((column) => {
    const sum = rows.reduce((total, row) => total + cbbBoxLine(box, row.player.id, column.key).mean, 0);
    return `<td data-col="${column.key}" data-label="${column.label}">${column.key === 'min' ? Math.round(sum) : whole(sum)}</td>`;
  }).join('');
  return `<section class="team-box" data-side="${side}">
    ${title}
    <div class="table-scroll"><table><thead><tr><th>Player</th>${head}</tr></thead><tbody>${body}<tr data-footer><th scope="row">Expected</th>${totals}</tr></tbody></table></div>
  </section>`;
}

function keyTiles(card: CbbCard, box: CbbBoxResult): string {
  const projection = box.result.projection;
  const leader = projection.margin.mean >= 0 ? card.home : card.away;
  const plan = card.sim!.plan!;
  const top = [...sidePlayers(card, plan.away, 'away'), ...sidePlayers(card, plan.home, 'home')]
    .map((player) => ({ player, points: cbbBoxLine(box, player.id, 'pts').mean }))
    .sort((a, b) => b.points - a.points || a.player.name.localeCompare(b.player.name))[0];
  return `<div class="tiles" aria-label="Key numbers">
    ${keyTile('Projected margin', `${escapeHtml(leader.abbreviation)} by ${bookLine(Math.abs(projection.margin.mean))}`)}
    ${keyTile('Projected total', bookLine(projection.combined.mean))}
    ${top ? keyTile('Top scorer', `${escapeHtml(top.player.name)}, ${whole(top.points)}`) : ''}
  </div>`;
}

function chartsPanel(card: CbbCard, box: CbbBoxResult): string {
  const away = escapeHtml(card.away.abbreviation);
  const home = escapeHtml(card.home.abbreviation);
  return `<div class="charts" data-block="cbb-box-charts">
    <figure class="chart"><figcaption><span>Home margin</span><span class="legend-pair"><i class="key away"></i>${away} wins<i class="key home"></i>${home} wins</span></figcaption>${histogramSvg(box.margins, { label: `${home} margin (home minus away)`, binWidth: 2, split: 0, format: (value) => (value > 0 ? `+${whole(value)}` : whole(value)) })}</figure>
    <figure class="chart"><figcaption><span>Total points</span><span class="legend-pair">Shaded: the middle 80% of games</span></figcaption>${histogramSvg(box.combined, { label: 'Total points', binWidth: 4 })}</figure>
  </div>`;
}

/** The game's final-score totals or home margins, draw by draw, for the line check. */
export function cbbGameLineValues(box: CbbBoxResult, kind: 'total' | 'margin'): Float64Array {
  return kind === 'total' ? box.combined : box.margins;
}

function linesPanel(card: CbbCard, box: CbbBoxResult): string {
  return lineCheck('cbb-box-lines', 'points', card.home.abbreviation, box.result.projection.combined.mean, box.result.projection.margin.mean);
}

function statusLine(card: CbbCard): string | null {
  if (card.status === 'final' && card.away.score !== null && card.home.score !== null) return `final ${card.away.abbreviation} ${card.away.score}, ${card.home.abbreviation} ${card.home.score}`;
  return card.status === 'in_progress' ? 'in progress' : null;
}

function whereOf(card: CbbCard): string {
  if (card.neutral_site) return card.venue ? `${card.venue} (neutral site)` : 'Neutral site';
  return card.venue ?? `At ${card.home.short_name}`;
}

export function renderCbbBox(card: CbbCard, box: CbbBoxResult): string {
  const plan = card.sim?.plan;
  if (!plan) return '<p class="state" role="alert">This game has no simulation plan.</p>';
  const actual = new Map((card.sim?.players ?? []).map((player) => [player.id, player]));
  const where = whereOf(card);
  const accent = (side: CbbSlateSide) => ({ color: side.color ?? undefined, alternate_color: side.alternate_color ?? undefined });
  return `<div class="box-view" data-cbb-event="${escapeHtml(card.id)}" style="${paletteStyle(accent(card.away), accent(card.home))}">
      ${boxHeader({ back: 'data-cbb-back', title: `${card.away.name} at ${card.home.name}`, sub: [where, formatTip(card.start_time)], status: statusLine(card) })}
      <div data-block="cbb-box-score">
      <section class="hero">${scoreboard(card, box)}</section>
      ${keyTiles(card, box)}
      </div>
      <div data-block="cbb-box-players">
      ${teamBox('away', card, plan.away, box, actual)}
      ${teamBox('home', card, plan.home, box, actual)}
      </div>
      ${chartsPanel(card, box)}
      ${linesPanel(card, box)}
    </div>`;
}
