import { propBarsSvg } from '../charts.ts';
import { nhlHeadshotUrl, paletteStyle } from '../display.ts';
import type { FeedSide } from '../feed.ts';
import { lineHistogramSvg } from '../nfl/panel.ts';
import { formatFairPrice, parseBookPrice } from '../props.ts';
import { escapeHtml, viewToggles } from '../slate.ts';
import type { NhlBoxResult } from './box.ts';
import type { NhlFeedGame } from './feed.ts';
import { biasFor, type NhlStat, type PlanGoalie, type PlanSkater } from './projection.ts';

/**
 * The NHL player sheet, the same one the NFL and NBA box scores open: who he is, his expected line in the 10,000 games,
 * and a prop checker that reads a line against those games. Every number comes from the draws the box score just
 * played, with the card's calibration applied the way the card applies it.
 */

export type NhlMarket = 'shots' | 'points' | 'goals' | 'assists' | 'blocks' | 'saves' | 'goals_against';
export type NhlPanelTab = 'forecast' | 'props';

export interface NhlPropForm {
  market: NhlMarket;
  side: 'over' | 'under';
  line: string;
  odds: string;
}

export type NhlPanelPlayer = { kind: 'skater'; player: PlanSkater } | { kind: 'goalie'; player: PlanGoalie };

const MARKETS: Record<NhlMarket, { label: string; short: string; bin: number | null }> = {
  shots: { label: 'Shots on goal', short: 'SOG', bin: null },
  points: { label: 'Points', short: 'PTS', bin: null },
  goals: { label: 'Goals', short: 'G', bin: null },
  assists: { label: 'Assists', short: 'A', bin: null },
  blocks: { label: 'Blocked shots', short: 'BLK', bin: null },
  saves: { label: 'Saves', short: 'SV', bin: 2 },
  goals_against: { label: 'Goals allowed', short: 'GA', bin: null },
};

const SKATER_MARKETS: NhlMarket[] = ['shots', 'points', 'goals', 'assists', 'blocks'];
const GOALIE_MARKETS: NhlMarket[] = ['saves', 'goals_against'];
/** Counts whose chance of one or more the card calibrates, so the 0.5 line reads the card's number. */
const CHANCE: Partial<Record<NhlMarket, 'goal' | 'assist' | 'point'>> = { goals: 'goal', assists: 'assist', points: 'point' };

export function isNhlMarket(value: string): value is NhlMarket {
  return Object.prototype.hasOwnProperty.call(MARKETS, value);
}

export function nhlMarketsFor(found: NhlPanelPlayer): NhlMarket[] {
  return found.kind === 'goalie' ? GOALIE_MARKETS : SKATER_MARKETS;
}

export function findNhlPlayer(game: NhlFeedGame, id: string): (NhlPanelPlayer & { side: 'away' | 'home' }) | null {
  const plan = game.sim?.plan;
  if (!plan) return null;
  for (const side of ['away', 'home'] as const) {
    const skater = plan[side].skaters.find((player) => player.id === id);
    if (skater) return { kind: 'skater', player: skater, side };
    const goalie = plan[side].goalies.find((player) => player.id === id);
    if (goalie) return { kind: 'goalie', player: goalie, side };
  }
  return null;
}

function quantile(sorted: ArrayLike<number>, q: number): number {
  if (!sorted.length) return 0;
  const position = (sorted.length - 1) * q;
  const lo = Math.floor(position);
  const hi = Math.ceil(position);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (position - lo);
}

const positionOf = (found: NhlPanelPlayer) => (found.kind === 'goalie' ? 'G' : found.player.position);

/**
 * His values in the draws he plays (a goalie: the draws he starts). Shots, blocks, saves and goals allowed take the
 * card's mean-bias scale and range scale around the median, kept whole, as the card's ranges do. Goals, assists and
 * points stay as drawn: their chances are calibrated at one or more instead.
 */
export function nhlMarketValues(box: NhlBoxResult, found: NhlPanelPlayer, market: NhlMarket): number[] {
  const row = box.result.raw.tally.get(found.player.id);
  if (!row) return [];
  const out: number[] = [];
  const read = (draw: number) => (market === 'points' ? row.goals[draw]! + row.assists[draw]! : row[market][draw]!);
  if (CHANCE[market]) {
    for (let draw = 0; draw < row.active.length; draw += 1) if (row.active[draw]) out.push(read(draw));
    return out;
  }
  const scale = biasFor(box.calibration, positionOf(found), market as NhlStat);
  const spread = box.calibration.spread[market as NhlStat] ?? 1;
  for (let draw = 0; draw < row.active.length; draw += 1) if (row.active[draw]) out.push(read(draw) * scale);
  if (scale === 1 && spread === 1) return out;
  const median = quantile(Float64Array.from(out).sort(), 0.5);
  return out.map((value) => Math.max(0, Math.round(median + (value - median) * spread)));
}

/** Share of the draws he dresses, or for a goalie, starts. */
export function nhlPlayShare(box: NhlBoxResult, found: NhlPanelPlayer): number {
  const active = box.result.raw.tally.get(found.player.id)?.active;
  if (!active?.length) return 0;
  let played = 0;
  for (const value of active) played += value ? 1 : 0;
  return played / active.length;
}

function calibratedChance(box: NhlBoxResult, found: NhlPanelPlayer, market: NhlMarket): number | null {
  const key = CHANCE[market];
  if (!key) return null;
  const projected = box.result.projection.players.find((player) => player.id === found.player.id);
  return projected ? projected[key] : null;
}

function meanOf(values: readonly number[]): number {
  if (!values.length) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** The nearest half point to his simulated median, so a default line never pushes. */
export function defaultNhlLine(values: readonly number[]): string {
  if (!values.length) return '';
  const median = quantile(Float64Array.from(values).sort(), 0.5);
  return String(Math.max(0.5, Math.floor(median) + 0.5));
}

export function defaultNhlForm(box: NhlBoxResult, found: NhlPanelPlayer, market: NhlMarket = nhlMarketsFor(found)[0]!): NhlPropForm {
  return { market, side: 'over', line: defaultNhlLine(nhlMarketValues(box, found, market)), odds: '' };
}

function percent(share: number): string {
  const tenths = Math.round(share * 1000) / 10;
  return `${Number.isInteger(tenths) ? tenths.toFixed(0) : tenths.toFixed(1)}%`;
}

export interface NhlChances {
  over: number | null;
  under: number | null;
  pushes: number;
  decided: number;
}

/** Over and under among the draws he plays, pushes left out. A 0.5 line on goals, assists or points reads the card's calibrated chance. */
export function nhlChances(box: NhlBoxResult, found: NhlPanelPlayer, values: readonly number[], market: NhlMarket, line: number): NhlChances {
  const calibrated = line === 0.5 ? calibratedChance(box, found, market) : null;
  if (calibrated !== null) return { over: calibrated, under: 1 - calibrated, pushes: 0, decided: values.length };
  let over = 0;
  let under = 0;
  let pushes = 0;
  for (const value of values) {
    if (value > line) over += 1;
    else if (value < line) under += 1;
    else pushes += 1;
  }
  const decided = over + under;
  return { over: decided ? over / decided : null, under: decided ? under / decided : null, pushes, decided };
}

function validLine(raw: string): number | null {
  if (raw.trim() === '') return null;
  const line = Number(raw);
  if (!Number.isFinite(line) || line < 0 || !Number.isInteger(line * 2)) return null;
  return line;
}

function distributionSvg(values: readonly number[], market: NhlMarket, line: number | null, label: string): string {
  if (!values.length) return '';
  const bin = MARKETS[market].bin;
  if (bin === null) return propBarsSvg(values, line, label);
  return lineHistogramSvg(values, line, bin, label);
}

function teamLine(game: NhlFeedGame, side: 'away' | 'home'): string {
  const team = side === 'away' ? game.away : game.home;
  const opponent = side === 'away' ? game.home : game.away;
  if (game.neutral_site) return `${side === 'away' ? 'Away' : 'Home'} · ${team.name} vs ${opponent.name} · neutral site`;
  return side === 'away' ? `Away · ${team.name} at ${opponent.name}` : `Home · ${team.name} vs ${opponent.name}`;
}

function photo(name: string, id: string): string {
  const url = nhlHeadshotUrl(id);
  const letter = escapeHtml(Array.from(name.trim())[0]?.toUpperCase() ?? '?');
  if (!url) return `<div class="photo"><span class="mono">${letter}</span></div>`;
  return `<div class="photo"><img referrerpolicy="no-referrer" class="headshot" alt="${escapeHtml(name)}" src="${escapeHtml(url)}" width="64" height="64"><span class="mono" hidden>${letter}</span></div>`;
}

function who(game: NhlFeedGame, found: NhlPanelPlayer, side: 'away' | 'home', share: number): string {
  const word = found.kind === 'goalie' ? 'Starts' : 'Dresses for';
  const chips = [
    `<span class="chip">${escapeHtml(positionOf(found))}</span>`,
    found.player.status ? `<span class="chip chip-warn">${escapeHtml(found.player.status)}</span>` : '',
    share < 0.995 ? `<span class="chip">${word} ${escapeHtml(percent(share))} of games</span>` : '',
  ].join('');
  return `<div class="who">
    ${photo(found.player.name, found.player.id)}
    <div class="who-copy">
      <h2 class="who-name">${escapeHtml(found.player.name)}</h2>
      <p class="who-team">${escapeHtml(teamLine(game, side))}</p>
      <p class="who-pos">${chips}</p>
    </div>
  </div>`;
}

function tile(box: NhlBoxResult, found: NhlPanelPlayer, market: NhlMarket, values: readonly number[], tone: '' | 'hero' | 'lead'): string {
  const cls = tone ? `stat-tile stat-${tone}` : 'stat-tile';
  const chance = calibratedChance(box, found, market);
  const sub = chance !== null ? `${MARKETS[market].label}, 1+ in ${percent(chance)}` : MARKETS[market].label;
  return `<div class="${cls}"><dt>${escapeHtml(MARKETS[market].short)}</dt><dd>${values.length ? escapeHtml(meanOf(values).toFixed(market === 'saves' ? 1 : 2)) : '—'}</dd><span class="stat-name">${escapeHtml(sub)}</span></div>`;
}

function forecast(box: NhlBoxResult, found: NhlPanelPlayer, share: number): string {
  const markets = nhlMarketsFor(found);
  const values = new Map(markets.map((market) => [market, nhlMarketValues(box, found, market)]));
  const tiles = markets.map((market, index) => tile(box, found, market, values.get(market)!, index === 0 ? 'hero' : index < 3 ? 'lead' : '')).join('');
  const charts = markets
    .slice(0, 2)
    .map((market) => {
      const list = values.get(market)!;
      if (!list.length) return '';
      return `<figure class="chart projection-chart"><figcaption><span>${escapeHtml(MARKETS[market].label)}</span><span class="legend-pair">${MARKETS[market].bin === null ? 'one bar per count' : 'shaded: middle 80%'}</span></figcaption>${distributionSvg(list, market, null, `${MARKETS[market].label} in the simulated games he plays`)}</figure>`;
    })
    .join('');
  const width = Math.max(0, Math.min(100, share * 100)).toFixed(1);
  const meter = found.kind === 'goalie' ? 'Share of games started' : 'Share of games dressed';
  return `<section class="panel-section" data-block="nhl-panel-line">
      <h3>Expected line</h3>
      <p class="panel-lede">Averages in the games he ${found.kind === 'goalie' ? 'starts' : 'plays'}.</p>
      <dl class="line line-hero">${tiles}</dl>
      <div class="play-meter"><p class="play-meter-label"><span>${meter}</span><span class="play-meter-value">${escapeHtml(percent(share))}</span></p><span class="play-track" aria-hidden="true"><span class="play-fill" style="width:${width}%"></span></span></div>
    </section>
    ${charts ? `<section class="panel-section" data-block="nhl-panel-charts"><h3>Distribution</h3><p class="panel-lede">How his ${escapeHtml(MARKETS[markets[0]!].label.toLowerCase())} spread across the games he plays.</p><div class="charts">${charts}</div></section>` : ''}
    <section class="panel-section" data-block="nhl-panel-why">
      <h3>Role</h3>
      ${whyList(found)}
    </section>`;
}

function whyList(found: NhlPanelPlayer): string {
  const rows: [string, string][] = [];
  if (found.kind === 'goalie') {
    rows.push(['Chance he starts', percent(found.player.start)]);
    rows.push(['Save rate used', `.${Math.round(found.player.savePct * 1000)}`]);
  } else {
    const skater = found.player;
    rows.push(['Ice time per game', `${skater.toi.toFixed(1)} min`]);
    rows.push(['Share of team shots', percent(skater.shotShare)]);
    rows.push(['Shooting percentage used', percent(skater.shPct)]);
    rows.push(['Share of team assists', percent(skater.assistShare)]);
    rows.push(['Blocks per game', skater.blocks.toFixed(1)]);
  }
  rows.push(['Injury status', found.player.status ?? 'none listed']);
  return `<ul class="rates">${rows.map(([label, value]) => `<li class="rate-row">${escapeHtml(`${label}: ${value}`)}</li>`).join('')}</ul>`;
}

function marketPills(markets: readonly NhlMarket[], form: NhlPropForm): string {
  const buttons = markets
    .map((market) => `<button type="button" class="market-pill" data-nhl-market="${market}" aria-pressed="${form.market === market ? 'true' : 'false'}"><span class="pill-name">${escapeHtml(MARKETS[market].short)}</span></button>`)
    .join('');
  return `<div class="market-pills" role="group" aria-label="Stat">${buttons}</div>`;
}

export function nhlPropFormMarkup(form: NhlPropForm): string {
  return `<form class="prop-form" data-nhl-prop-form>
    <fieldset class="side-toggle">
      <legend class="field-label">Side</legend>
      <div class="side-options">
        <label class="side-opt"><input type="radio" name="nhl-prop-side" value="over" data-nhl-prop-side${form.side === 'over' ? ' checked' : ''}><span>Over</span></label>
        <label class="side-opt"><input type="radio" name="nhl-prop-side" value="under" data-nhl-prop-side${form.side === 'under' ? ' checked' : ''}><span>Under</span></label>
      </div>
    </fieldset>
    <label class="field"><span class="field-label">Line</span><span class="field-hint">Whole or half point.</span><input data-nhl-prop-line inputmode="decimal" value="${escapeHtml(form.line)}"></label>
    <div class="line-step-row">
      <button type="button" class="ghost" data-nhl-nudge="-0.5">−0.5</button>
      <button type="button" class="ghost" data-nhl-nudge="0.5">+0.5</button>
      <button type="button" class="ghost" data-nhl-nudge="median">Simulated median</button>
    </div>
    <label class="field"><span class="field-label">Price, optional</span><span class="field-hint">American -110, multiplier 1.91x, or percent 52.4%.</span><input data-nhl-prop-odds inputmode="decimal" placeholder="-110" value="${escapeHtml(form.odds)}"></label>
  </form>`;
}

/** The chances at the line, the games drawn against it, and the price when one is entered. */
export function renderNhlPropResults(box: NhlBoxResult, found: NhlPanelPlayer, form: NhlPropForm): string {
  const values = nhlMarketValues(box, found, form.market);
  if (!values.length) return `<div class="prop-prompt"><p class="prop-note">He does not ${found.kind === 'goalie' ? 'start' : 'play'} in the simulated games.</p></div>`;
  const line = validLine(form.line);
  if (line === null) return '<div class="prop-prompt"><p class="prop-prompt-title">Add a line</p><p class="prop-note">Enter a whole or half-point line.</p></div>';
  const chances = nhlChances(box, found, values, form.market, line);
  const label = MARKETS[form.market].label;
  const tiles = `<dl class="line line-pair projection-chances">
      <div class="stat-tile${form.side === 'over' ? ' stat-lead' : ''}"><dt>${escapeHtml(`Over ${line}`)}</dt><dd>${chances.over === null ? '—' : escapeHtml(percent(chances.over))}</dd><span class="stat-name">Model chance</span></div>
      <div class="stat-tile${form.side === 'under' ? ' stat-lead' : ''}"><dt>${escapeHtml(`Under ${line}`)}</dt><dd>${chances.under === null ? '—' : escapeHtml(percent(chances.under))}</dd><span class="stat-name">Model chance</span></div>
    </dl>`;
  const chart = `<figure class="chart projection-chart"><figcaption><span>${escapeHtml(label)} in 10,000 simulated games</span><span class="legend-pair"><i class="key under"></i>Under<i class="key push"></i>Push<i class="key over"></i>Over</span></figcaption>${distributionSvg(values, form.market, line, `${label} in the simulated games he plays, against ${line}`)}</figure>`;
  const sits = 1 - nhlPlayShare(box, found);
  const calibrated = line === 0.5 && CHANCE[form.market] !== undefined;
  const sitWord = found.kind === 'goalie' ? 'does not start' : 'sits';
  const note = `<p class="prop-note">${calibrated ? 'Calibrated on earlier games.' : `${chances.pushes.toLocaleString('en-US')} pushes.`}${sits > 0.0005 ? ` He ${sitWord} in ${escapeHtml(percent(sits))} of games; those games stay out of the chance.` : ''}</p>`;
  return `<div class="prop-results" data-nhl-prop-chances>${tiles}${chart}${priceCompare(form, chances)}${note}</div>`;
}

function priceCompare(form: NhlPropForm, chances: NhlChances): string {
  if (form.odds.trim() === '') return '<p class="prop-note">Add a price to compare it with the model chance. The price is not used in the simulation.</p>';
  const price = parseBookPrice(form.odds, 'american');
  const model = form.side === 'over' ? chances.over : chances.under;
  if (!price) return '<p class="prop-note" role="status">That price is not valid. American odds are -100 or lower, or +100 or higher.</p>';
  if (model === null) return '';
  const edge = model - price.breakEven;
  const fair = formatFairPrice(model, price.style) ?? '—';
  const tone = edge > 0 ? 'edge-up' : edge < 0 ? 'edge-down' : '';
  return `<p class="stat-group-label">Model against the price</p>
    <div class="prop-compare" role="img" aria-label="Model ${escapeHtml(percent(model))} versus break-even ${escapeHtml(percent(price.breakEven))}">
      <div class="prop-row"><span>Model</span><span class="prop-track"><span class="prop-fill model" style="width:${(model * 100).toFixed(1)}%"></span></span><span class="prop-pct">${escapeHtml(percent(model))}</span></div>
      <div class="prop-row"><span>Price</span><span class="prop-track"><span class="prop-fill book" style="width:${(price.breakEven * 100).toFixed(1)}%"></span></span><span class="prop-pct">${escapeHtml(percent(price.breakEven))}</span></div>
    </div>
    <dl class="verdict-stats">
      <div><dt>Model chance</dt><dd>${escapeHtml(percent(model))}</dd></div>
      <div><dt>Break-even</dt><dd>${escapeHtml(percent(price.breakEven))}</dd></div>
      <div><dt>Gap</dt><dd class="${tone}">${edge >= 0 ? '+' : '−'}${Math.abs(edge * 100).toFixed(1)} pp</dd></div>
    </dl>
    <p class="prop-note">Fair price ${escapeHtml(fair)}. NHL props have no graded record here yet, so this is the simulation alone, not a recommendation.</p>`;
}

export function renderNhlPlayerPanel(game: NhlFeedGame, box: NhlBoxResult, playerId: string, tab: NhlPanelTab, form: NhlPropForm): string {
  const found = findNhlPlayer(game, playerId);
  if (!found) return '<div class="panel-fallback"><button type="button" data-close>Close</button><p>This player is not in the data.</p></div>';
  const share = nhlPlayShare(box, found);
  const accent = (team: FeedSide) => ({ color: team.color ?? undefined, alternate_color: team.alternate_color ?? undefined });
  const markets = nhlMarketsFor(found);
  const shownForm = markets.includes(form.market) ? form : defaultNhlForm(box, found);
  return `<div class="panel-sheet" data-side="${found.side}" data-nhl-panel="${escapeHtml(found.player.id)}" style="${paletteStyle(accent(game.away), accent(game.home))}">
    <div class="panel-head">
      <div class="panel-top"><button type="button" data-close>Close</button></div>
      ${who(game, found, found.side, share)}
      <div class="panel-tabs" role="tablist">
        <button type="button" role="tab" id="forecast-tab" aria-controls="forecast-panel" tabindex="${tab === 'forecast' ? 0 : -1}" data-panel-tab="forecast" aria-selected="${tab === 'forecast' ? 'true' : 'false'}">Player Forecast</button>
        <button type="button" role="tab" id="props-tab" aria-controls="props-panel" tabindex="${tab === 'props' ? 0 : -1}" data-panel-tab="props" aria-selected="${tab === 'props' ? 'true' : 'false'}">Prop Analyzer</button>
      </div>
    </div>
    <div class="panel-scroll">
      <div role="tabpanel" id="forecast-panel" aria-labelledby="forecast-tab" data-panel-view="forecast"${tab === 'props' ? ' hidden' : ''}>
        ${viewToggles([
          { id: 'nhl-panel-line', label: 'Line' },
          { id: 'nhl-panel-charts', label: 'Charts' },
          { id: 'nhl-panel-why', label: 'Role' },
        ])}
        ${forecast(box, found, share)}
      </div>
      <div role="tabpanel" id="props-panel" aria-labelledby="props-tab" data-panel-view="props"${tab === 'forecast' ? ' hidden' : ''}>
        <section class="panel-section">
          <h3>Check a line</h3>
          <p class="panel-lede">Pick a stat, set a line, and see how often he clears it in the 10,000 games.</p>
          ${marketPills(markets, shownForm)}
          ${nhlPropFormMarkup(shownForm)}
          <div data-nhl-prop-results aria-live="polite">${renderNhlPropResults(box, found, shownForm)}</div>
        </section>
      </div>
    </div>
  </div>`;
}
