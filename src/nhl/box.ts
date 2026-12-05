import { histogramSvg } from '../charts.ts';
import { formatTip } from '../date.ts';
import { nhlHeadshotUrl, paletteStyle } from '../display.ts';
import type { FeedSide } from '../feed.ts';
import { avatarMarkup, escapeHtml, viewToggles } from '../slate.ts';
import type { NhlFeedGame, NhlFeedPlayer } from './feed.ts';
import { biasFor, nhlSeed, readCalibration, simulateGame, type NhlCalibration, type NhlStat, type PlanGoalie, type PlanSkater, type PlayerProjection, type SimulatedGame, type TeamPlan } from './projection.ts';

/**
 * The NHL box score the Simulate button opens. It plays the game's published plan 10,000 times on the page with the
 * seed the build used, so the numbers match the card, and lays the result out the way the NFL and NBA box scores do.
 */

export const NHL_BOX_DRAWS = 10_000;

export interface NhlBoxResult {
  result: SimulatedGame;
  calibration: NhlCalibration;
}

/** Plays a game from its published plan, or null when the file carries no plan. */
export function playNhlGame(game: NhlFeedGame): NhlBoxResult | null {
  const plan = game.sim?.plan;
  if (!plan) return null;
  const calibration = readCalibration(plan.calibration);
  return { result: simulateGame(plan.home, plan.away, plan.neutral, NHL_BOX_DRAWS, nhlSeed(game.id), calibration, plan.assists_per_goal), calibration };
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

function logoMarkup(side: FeedSide): string {
  const url = side.logo_url;
  const mono = `<span class="mono"${url ? ' hidden' : ''}>${escapeHtml(side.abbreviation)}</span>`;
  const image = url ? `<img referrerpolicy="no-referrer" alt="${escapeHtml(side.name)}" src="${escapeHtml(url)}" width="56" height="56">` : '';
  return `<span class="logo">${image}${mono}</span>`;
}

const percent = (share: number) => (share * 100).toFixed(share > 0 && share < 0.01 ? 1 : 0);

function shareOf(values: ArrayLike<number>, test: (value: number) => boolean): number {
  let count = 0;
  for (let index = 0; index < values.length; index += 1) if (test(values[index]!)) count += 1;
  return count / Math.max(1, values.length);
}

function scoreboard(game: NhlFeedGame, box: NhlBoxResult): string {
  const { result } = box;
  const projection = result.projection;
  const home = projection.home_win;
  const away = 1 - home;
  const margins = result.raw.margins;
  const regulation = projection.regulation;
  const label = `Away wins ${percent(away)}%. Home wins ${percent(home)}%.`;
  return `<div class="scoreboard">
    <div class="team-head away">${logoMarkup(game.away)}<div class="head-id"><span class="side-role">Away</span><p class="abbr away">${escapeHtml(game.away.abbreviation)}</p></div></div>
    <div class="bar-slot">
      <div class="winbar" role="img" aria-label="${label}">
        <span class="seg seg-away" style="flex-grow: ${away}"></span>
        <span class="seg seg-home" style="flex-grow: ${home}"></span>
      </div>
    </div>
    <div class="team-head home">${logoMarkup(game.home)}<div class="head-id"><span class="side-role">Home</span><p class="abbr home">${escapeHtml(game.home.abbreviation)}</p></div></div>
    <p class="club-name away">${escapeHtml(game.away.name)}</p>
    <p class="club-name home">${escapeHtml(game.home.name)}</p>
    <p class="score away">${projection.away_goals.mean.toFixed(1)}</p>
    <p class="score home">${projection.home_goals.mean.toFixed(1)}</p>
    <p class="interval away">${projection.away_shots.mean.toFixed(1)} shots</p>
    <p class="interval home">${projection.home_shots.mean.toFixed(1)} shots</p>
    <p class="interval-caption">Expected shots on goal</p>
    <p class="percentile-caption">Expected goals from ${projection.draws.toLocaleString('en-US')} games</p>
    <p class="margin-caption">After 60 minutes: ${escapeHtml(game.away.abbreviation)} ahead ${percent(regulation.away)}%, tied ${percent(regulation.tie)}%, ${escapeHtml(game.home.abbreviation)} ahead ${percent(regulation.home)}%. Home by 2+ ${percent(shareOf(margins, (value) => value >= 2))}%. Away by 2+ ${percent(shareOf(margins, (value) => value <= -2))}%.</p>
    <p class="win-pct win-away">${percent(away)}%</p>
    <p class="tie-line">OT or shootout ${percent(regulation.tie)}%</p>
    <p class="win-pct win-home">${percent(home)}%</p>
    <p class="win-caption">Win chance, overtime and shootout included</p>
  </div>`;
}

type SkaterKey = 'goals' | 'assists' | 'points' | 'shots' | 'blocks';

/** A skater's or goalie's draws for one stat, with the card's mean-bias scale applied. Sits are zeros. */
function scaledValues(result: SimulatedGame, calibration: NhlCalibration, id: string, position: 'C' | 'W' | 'D' | 'G', stat: NhlStat): { values: Float64Array; active: Uint8Array } | null {
  const row = result.raw.tally.get(id);
  if (!row) return null;
  const scale = biasFor(calibration, position, stat);
  const values = new Float64Array(row.active.length);
  for (let draw = 0; draw < values.length; draw += 1) {
    const raw = stat === 'points' ? row.goals[draw]! + row.assists[draw]! : row[stat as Exclude<NhlStat, 'points'>][draw]!;
    values[draw] = raw * scale;
  }
  return { values, active: row.active };
}

export interface NhlBoxLine {
  /** Average over every draw, games he sits included, so a team's rows add up the way a box score does. */
  mean: number;
  /** His 10th and 90th percentile in the games he plays, with the card's range scale. */
  p10: number;
  p90: number;
}

const lineMemo = new WeakMap<NhlBoxResult, Map<string, NhlBoxLine>>();

/** A row is read several times while the box score is laid out, so each player's stat is summarized once. */
export function nhlBoxLine(box: NhlBoxResult, id: string, position: 'C' | 'W' | 'D' | 'G', stat: NhlStat): NhlBoxLine {
  let memo = lineMemo.get(box);
  if (!memo) lineMemo.set(box, (memo = new Map()));
  const key = `${id}:${stat}`;
  const known = memo.get(key);
  if (known) return known;
  const line = summarizeLine(box, id, position, stat);
  memo.set(key, line);
  return line;
}

function summarizeLine(box: NhlBoxResult, id: string, position: 'C' | 'W' | 'D' | 'G', stat: NhlStat): NhlBoxLine {
  const found = scaledValues(box.result, box.calibration, id, position, stat);
  if (!found) return { mean: 0, p10: 0, p90: 0 };
  let sum = 0;
  const played: number[] = [];
  for (let draw = 0; draw < found.values.length; draw += 1) {
    sum += found.values[draw]!;
    if (found.active[draw]) played.push(found.values[draw]!);
  }
  const sorted = sortedOf(played);
  const p50 = quantile(sorted, 0.5);
  const spread = box.calibration.spread[stat] ?? 1;
  return {
    mean: found.values.length ? sum / found.values.length : 0,
    p10: Math.max(0, Math.round(p50 - (p50 - quantile(sorted, 0.1)) * spread)),
    p90: Math.round(p50 + (quantile(sorted, 0.9) - p50) * spread),
  };
}

function projectionOf(box: NhlBoxResult, id: string): PlayerProjection | undefined {
  return box.result.projection.players.find((player) => player.id === id);
}

function statusMark(status: string | null, play: number, word: string): string {
  if (!status && play >= 0.995) return '';
  return ` <span class="chip">${escapeHtml([status, `${word} ${Math.round(play * 100)}%`].filter(Boolean).join(' · '))}</span>`;
}

const SKATER_COLUMNS: { key: SkaterKey; label: string; title: string }[] = [
  { key: 'goals', label: 'G', title: 'Goals' },
  { key: 'assists', label: 'A', title: 'Assists' },
  { key: 'points', label: 'PTS', title: 'Points' },
  { key: 'shots', label: 'SOG', title: 'Shots on goal' },
  { key: 'blocks', label: 'BLK', title: 'Blocked shots' },
];

const ACTUAL: Record<SkaterKey | 'saves' | 'goals_against', keyof NonNullable<NhlFeedPlayer['actual']>> = {
  goals: 'goals',
  assists: 'assists',
  points: 'points',
  shots: 'shots',
  blocks: 'blocks',
  saves: 'saves',
  goals_against: 'goals_against',
};

function playedMark(actual: NhlFeedPlayer['actual'] | undefined, key: SkaterKey | 'saves' | 'goals_against'): string {
  const value = actual?.[ACTUAL[key]];
  return typeof value === 'number' ? `<span class="pct" data-actual>Played ${value}</span>` : '';
}

/** Under goals, assists and points: the calibrated chance of at least one. */
function skaterCell(box: NhlBoxResult, skater: PlanSkater, key: SkaterKey, label: string, actual: NhlFeedPlayer['actual'] | undefined): string {
  const line = nhlBoxLine(box, skater.id, skater.position, key);
  const projected = projectionOf(box, skater.id);
  const chance = key === 'goals' ? projected?.goal : key === 'assists' ? projected?.assist : key === 'points' ? projected?.point : undefined;
  const sub = chance !== undefined ? `${percent(chance)}% 1+` : '';
  return `<td data-col="${key}" data-label="${label}"><span class="stat">${line.mean.toFixed(key === 'shots' ? 1 : 2)}</span>${sub ? `<span class="pct">${sub}</span>` : ''}${playedMark(actual, key)}</td>`;
}

function skaterTable(plan: TeamPlan, box: NhlBoxResult, actual: Map<string, NhlFeedPlayer>): string {
  const rows = plan.skaters
    .map((skater) => ({ skater, points: nhlBoxLine(box, skater.id, skater.position, 'points').mean }))
    .filter((row) => (projectionOf(box, row.skater.id)?.play ?? 0) > 0)
    .sort((a, b) => b.points - a.points || a.skater.name.localeCompare(b.skater.name));
  if (!rows.length) return '';
  const head = SKATER_COLUMNS.map((column) => `<th title="${escapeHtml(column.title)}">${column.label}</th>`).join('');
  const body = rows
    .map(({ skater }) => {
      const cells = SKATER_COLUMNS.map((column) => skaterCell(box, skater, column.key, column.label, actual.get(skater.id)?.actual)).join('');
      return `<tr><th scope="row"><span class="who-cell">${avatarMarkup(skater.name, skater.id, nhlHeadshotUrl(skater.id))}<button type="button" class="player-btn" data-nhl-athlete="${escapeHtml(skater.id)}">${escapeHtml(skater.name)}</button><span class="side-role">${escapeHtml(skater.position)}</span>${statusMark(skater.status, projectionOf(box, skater.id)?.play ?? skater.play, 'dresses')}</span></th>${cells}</tr>`;
    })
    .join('');
  const totals = SKATER_COLUMNS.map((column) => {
    const sum = rows.reduce((total, row) => total + nhlBoxLine(box, row.skater.id, row.skater.position, column.key).mean, 0);
    return `<td data-col="${column.key}" data-label="${column.label}">${sum.toFixed(1)}</td>`;
  }).join('');
  return `<h3 class="stat-group-label">Skaters</h3><div class="table-scroll"><table><thead><tr><th>Player</th>${head}</tr></thead><tbody>${body}<tr data-footer><th scope="row">Expected</th>${totals}</tr></tbody></table></div>`;
}

function goalieTable(plan: TeamPlan, box: NhlBoxResult, actual: Map<string, NhlFeedPlayer>): string {
  const rows = plan.goalies.filter((goalie) => (projectionOf(box, goalie.id)?.play ?? 0) >= 0.05);
  if (!rows.length) return '';
  const body = rows
    .map((goalie: PlanGoalie) => {
      const starts = projectionOf(box, goalie.id)?.play ?? goalie.start;
      const cell = (key: 'saves' | 'goals_against', label: string) => {
        const line = nhlBoxLine(box, goalie.id, 'G', key);
        // A goalie's line is read in the games he starts: a backup's average over every draw says little.
        const shown = starts > 0 ? line.mean / starts : 0;
        return `<td data-col="${key}" data-label="${label}"><span class="stat">${shown.toFixed(1)}</span>${playedMark(actual.get(goalie.id)?.actual, key)}</td>`;
      };
      return `<tr><th scope="row"><span class="who-cell">${avatarMarkup(goalie.name, goalie.id, nhlHeadshotUrl(goalie.id))}<button type="button" class="player-btn" data-nhl-athlete="${escapeHtml(goalie.id)}">${escapeHtml(goalie.name)}</button><span class="side-role">G</span>${statusMark(goalie.status, starts, 'starts')}</span></th><td data-col="start" data-label="Start">${percent(starts)}%</td>${cell('saves', 'SV')}${cell('goals_against', 'GA')}</tr>`;
    })
    .join('');
  return `<h3 class="stat-group-label">Goalies</h3><div class="table-scroll"><table><thead><tr><th>Player</th><th title="Chance he starts">START</th><th title="Saves in the games he starts">SV</th><th title="Goals allowed in the games he starts">GA</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function teamBox(side: 'away' | 'home', game: NhlFeedGame, plan: TeamPlan, box: NhlBoxResult, actual: Map<string, NhlFeedPlayer>): string {
  const team = side === 'away' ? game.away : game.home;
  return `<section class="team-box" data-side="${side}">
    <h2>${side === 'away' ? 'Away' : 'Home'} · ${escapeHtml(team.name)}</h2>
    ${skaterTable(plan, box, actual)}
    ${goalieTable(plan, box, actual)}
  </section>`;
}

function keyTiles(game: NhlFeedGame, box: NhlBoxResult): string {
  const projection = box.result.projection;
  const home = projection.home_win;
  const favorite = home >= 0.5 ? game.home : game.away;
  const leader = projection.margin.mean >= 0 ? game.home : game.away;
  const tile = (label: string, value: string, sub: string) => `<div class="tile"><p class="tile-label">${label}</p><p class="tile-value">${value}</p><p class="tile-sub">${sub}</p></div>`;
  const plan = game.sim!.plan!;
  const top = [...plan.away.skaters, ...plan.home.skaters]
    .map((skater) => ({ skater, points: nhlBoxLine(box, skater.id, skater.position, 'points').mean }))
    .sort((a, b) => b.points - a.points)[0];
  const topChance = top ? projectionOf(box, top.skater.id)?.point : undefined;
  return `<div class="tiles" aria-label="Key numbers">
    ${tile('Win chance', `${escapeHtml(favorite.abbreviation)} ${percent(Math.max(home, 1 - home))}%`, `share of ${projection.draws.toLocaleString('en-US')} games, calibrated`)}
    ${tile('Projected margin', `${escapeHtml(leader.abbreviation)} by ${Math.abs(projection.margin.mean).toFixed(1)}`, `goes past regulation ${percent(projection.regulation.tie)}%`)}
    ${tile('Projected goals', projection.combined.mean.toFixed(1), `both teams, overtime included`)}
    ${top && topChance !== undefined ? tile('Likeliest point', `${percent(topChance)}%`, `${escapeHtml(top.skater.name)} records a point`) : ''}
  </div>`;
}

function chartsPanel(game: NhlFeedGame, result: SimulatedGame): string {
  const away = escapeHtml(game.away.abbreviation);
  const home = escapeHtml(game.home.abbreviation);
  return `<div class="charts" data-block="nhl-box-charts">
    <figure class="chart"><figcaption><span>Home margin</span><span class="legend-pair"><i class="key away"></i>${away} wins<i class="key home"></i>${home} wins</span></figcaption>${histogramSvg(result.raw.margins, { label: `${home} margin (home minus away)`, binWidth: 1, split: 0, format: (value) => (value > 0 ? `+${value.toFixed(0)}` : value.toFixed(0)) })}</figure>
    <figure class="chart"><figcaption><span>Total goals</span><span class="legend-pair">shaded: middle 80%</span></figcaption>${histogramSvg(result.raw.combined, { label: 'Total goals', binWidth: 1 })}</figure>
  </div>`;
}

/** The game's final-score totals or home margins, a shootout win counted as a goal, as a posted line reads them. */
export function nhlGameLineValues(box: NhlBoxResult, kind: 'total' | 'margin'): Float64Array {
  return kind === 'total' ? box.result.raw.combined : box.result.raw.margins;
}

function linesPanel(box: NhlBoxResult): string {
  const describe = (kind: 'total' | 'margin') => {
    const values = sortedOf(nhlGameLineValues(box, kind));
    let sum = 0;
    for (const value of values) sum += value;
    const mean = values.length ? sum / values.length : 0;
    const name = kind === 'total' ? 'Total goals' : 'Home margin';
    return `<p>${name}: mean ${mean.toFixed(2)}; median ${quantile(values, 0.5).toFixed(0)}.</p><label>${kind} line <input type="number" step="0.5" data-game-line="${kind}"></label><p data-line-result="${kind}" role="status">Enter a line.</p>`;
  };
  return `<section class="dist-panel" data-block="nhl-box-lines" aria-label="Game distributions"><h3>Check a line</h3><p>Includes overtime, and a shootout win counts as one goal. Margin = home goals minus away goals. For a home puck line of −1.5, enter 1.5.</p>${describe('total')}${describe('margin')}</section>`;
}

function statusLine(game: NhlFeedGame): string {
  if (game.status === 'final' && game.away.score !== null && game.home.score !== null) return `Final${game.ended ? `/${game.ended}` : ''}: ${game.away.abbreviation} ${game.away.score}, ${game.home.abbreviation} ${game.home.score}`;
  if (game.status === 'in_progress') return 'In progress';
  return 'Scheduled';
}

export function renderNhlBox(game: NhlFeedGame, box: NhlBoxResult, now: Date = new Date()): string {
  const plan = game.sim?.plan;
  if (!plan) return '<p class="state" role="alert">This game has no simulation plan.</p>';
  const draws = box.result.projection.draws;
  const actual = new Map((game.sim?.players ?? []).map((player) => [player.id, player]));
  const toggles = [
    { id: 'nhl-box-score', label: 'Score' },
    { id: 'nhl-box-charts', label: 'Charts' },
    { id: 'nhl-box-lines', label: 'Line check' },
    { id: 'nhl-box-players', label: 'Box scores' },
    { id: 'nhl-box-notes', label: 'Notes' },
  ];
  const where = game.neutral_site ? `Neutral site${game.venue ? ` · ${game.venue}` : ''}` : game.venue ?? `At ${game.home.name}`;
  const accent = (side: FeedSide) => ({ color: side.color ?? undefined, alternate_color: side.alternate_color ?? undefined });
  return `<div class="box-view" data-nhl-event="${escapeHtml(game.id)}" style="${paletteStyle(accent(game.away), accent(game.home))}">
      <div class="toolbar">
        <button type="button" data-nhl-back>Back to games</button>
        <div class="toolbar-title"><h2>${escapeHtml(game.away.abbreviation)} @ ${escapeHtml(game.home.abbreviation)}</h2><p class="toolbar-sub">${escapeHtml(`Away ${game.away.name}${game.away.record ? ` (${game.away.record})` : ''} · Home ${game.home.name}${game.home.record ? ` (${game.home.record})` : ''} · ${where} · ${formatTip(game.start_time)}`)}</p></div>
      </div>
      ${viewToggles(toggles)}
      <div data-block="nhl-box-score">
      <section class="hero"><p class="where">${escapeHtml(where)}</p>${scoreboard(game, box)}</section>
      <p class="status-row"><span class="tip">${escapeHtml(formatTip(game.start_time))}</span><span class="status">${escapeHtml(statusLine(game))}</span></p>
      ${keyTiles(game, box)}
      </div>
      ${chartsPanel(game, box.result)}
      ${linesPanel(box)}
      <div data-block="nhl-box-players">
      ${teamBox('away', game, plan.away, box, actual)}
      ${teamBox('home', game, plan.home, box, actual)}
      </div>
      <div data-block="nhl-box-notes">
      <p class="note">Skater rows average all ${draws.toLocaleString('en-US')} games, counting the games he sits, so a team's rows add up. Under goals, assists and points is his chance of at least one. Goalie saves and goals allowed are read in the games he starts.</p>
      <p class="note">Generated ${escapeHtml(formatTip(now.toISOString()))}. No market line is used.</p>
      </div>
    </div>`;
}
