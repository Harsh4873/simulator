import { propBarsSvg } from '../charts.ts';
import { cbbHeadshotUrl, paletteStyle } from '../display.ts';
import { formatFairPrice, parseBookPrice } from '../props.ts';
import { fnv1a, mulberry32 } from '../rng.ts';
import { escapeHtml, viewToggles } from '../slate.ts';
import type { CbbBoxResult } from './box.ts';
import { PLAYER_STATS, type PlanPlayer, type PlayerStat } from './model.ts';
import type { CbbCard, CbbSlateSide } from './slate.ts';

/**
 * The college basketball player sheet, the same one the NBA, NFL and NHL box scores open: who he is, his expected line
 * in the simulated games, and a prop checker that reads a line against those games. Every number comes from the draws
 * the box score just played, with the card's calibration applied the way the card applies it.
 */

export type CbbMarket = PlayerStat;
export type CbbPanelTab = 'forecast' | 'props';

export interface CbbPropForm {
  market: CbbMarket;
  side: 'over' | 'under';
  line: string;
  odds: string;
}

const MARKETS: Record<CbbMarket, { label: string; short: string }> = {
  pts: { label: 'Points', short: 'PTS' },
  reb: { label: 'Rebounds', short: 'REB' },
  ast: { label: 'Assists', short: 'AST' },
  tpm: { label: 'Threes made', short: '3PM' },
  pra: { label: 'Points, rebounds and assists', short: 'PRA' },
  min: { label: 'Minutes', short: 'MIN' },
};

export const CBB_MARKETS: readonly CbbMarket[] = ['pts', 'reb', 'ast', 'tpm', 'pra', 'min'];

export function isCbbMarket(value: string): value is CbbMarket {
  return Object.prototype.hasOwnProperty.call(MARKETS, value);
}

export interface CbbPanelPlayer {
  player: PlanPlayer;
  side: 'away' | 'home';
}

/** A player the box score lists: in the plan, and on the card's published list. */
export function findCbbPlayer(card: CbbCard, id: string): CbbPanelPlayer | null {
  const plan = card.sim?.plan;
  if (!plan || !card.sim?.players.some((player) => player.id === id)) return null;
  for (const side of ['away', 'home'] as const) {
    const player = plan[side].players.find((row) => row.id === id);
    if (player) return { player, side };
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

/**
 * His values in the draws he plays, with the card's mean scale. A scaled count is rounded up or down at random in
 * proportion, from a seed of his own, so the values stay whole and keep the scaled mean. The card's range scales are
 * fitted on whole-number stats against 10th-to-90th bands and are left out here.
 */
export function cbbMarketValues(box: CbbBoxResult, found: CbbPanelPlayer, market: CbbMarket): number[] {
  const series = box.result.raw.players.get(found.player.id)?.[PLAYER_STATS.indexOf(market)];
  if (!series) return [];
  const scale = box.calibration.bias[market] ?? 1;
  const out: number[] = [];
  if (scale === 1) {
    for (const value of series) if (!Number.isNaN(value)) out.push(value);
    return out;
  }
  const rng = mulberry32(fnv1a(`cbb-scale:${found.player.id}:${market}`));
  for (const value of series) {
    if (Number.isNaN(value)) continue;
    const scaled = value * scale;
    const whole = Math.floor(scaled);
    out.push(whole + (rng() < scaled - whole ? 1 : 0));
  }
  return out;
}

/** Share of the draws he plays. */
export function cbbPlayShare(box: CbbBoxResult, found: CbbPanelPlayer): number {
  const minutes = box.result.raw.players.get(found.player.id)?.[0];
  if (!minutes?.length) return 0;
  let played = 0;
  for (const value of minutes) played += Number.isNaN(value) ? 0 : 1;
  return played / minutes.length;
}

function meanOf(values: readonly number[]): number {
  if (!values.length) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** The nearest half point to his simulated median, so a default line never pushes. */
export function defaultCbbLine(values: readonly number[]): string {
  if (!values.length) return '';
  const median = quantile(Float64Array.from(values).sort(), 0.5);
  return String(Math.max(0.5, Math.floor(median) + 0.5));
}

export function defaultCbbForm(box: CbbBoxResult, found: CbbPanelPlayer, market: CbbMarket = 'pts'): CbbPropForm {
  return { market, side: 'over', line: defaultCbbLine(cbbMarketValues(box, found, market)), odds: '' };
}

function percent(share: number): string {
  const tenths = Math.round(share * 1000) / 10;
  return `${Number.isInteger(tenths) ? tenths.toFixed(0) : tenths.toFixed(1)}%`;
}

export interface CbbChances {
  over: number | null;
  under: number | null;
  pushes: number;
  decided: number;
}

/** Over and under among the draws he plays, pushes left out. */
export function cbbChances(values: readonly number[], line: number): CbbChances {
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

function teamLine(card: CbbCard, side: 'away' | 'home'): string {
  const team = side === 'away' ? card.away : card.home;
  const opponent = side === 'away' ? card.home : card.away;
  if (card.neutral_site) return `${side === 'away' ? 'Away' : 'Home'} · ${team.name} vs ${opponent.name} · neutral site`;
  return side === 'away' ? `Away · ${team.name} at ${opponent.name}` : `Home · ${team.name} vs ${opponent.name}`;
}

function photo(name: string, id: string): string {
  const url = cbbHeadshotUrl(id);
  const letter = escapeHtml(Array.from(name.trim())[0]?.toUpperCase() ?? '?');
  if (!url) return `<div class="photo"><span class="mono">${letter}</span></div>`;
  return `<div class="photo"><img referrerpolicy="no-referrer" class="headshot" alt="${escapeHtml(name)}" src="${escapeHtml(url)}" width="64" height="64"><span class="mono" hidden>${letter}</span></div>`;
}

function who(card: CbbCard, found: CbbPanelPlayer, share: number): string {
  const chips = [`<span class="chip">${escapeHtml(found.player.position)}</span>`, share < 0.9 ? `<span class="chip">Plays in ${escapeHtml(percent(share))} of games</span>` : ''].join('');
  return `<div class="who">
    ${photo(found.player.name, found.player.id)}
    <div class="who-copy">
      <h2 class="who-name">${escapeHtml(found.player.name)}</h2>
      <p class="who-team">${escapeHtml(teamLine(card, found.side))}</p>
      <p class="who-pos">${chips}</p>
    </div>
  </div>`;
}

function tile(market: CbbMarket, values: readonly number[], tone: '' | 'hero' | 'lead'): string {
  const cls = tone ? `stat-tile stat-${tone}` : 'stat-tile';
  return `<div class="${cls}"><dt>${escapeHtml(MARKETS[market].short)}</dt><dd>${values.length ? escapeHtml(meanOf(values).toFixed(1)) : '—'}</dd><span class="stat-name">${escapeHtml(MARKETS[market].label)}</span></div>`;
}

function forecast(box: CbbBoxResult, found: CbbPanelPlayer, share: number): string {
  const values = new Map(CBB_MARKETS.map((market) => [market, cbbMarketValues(box, found, market)]));
  const tiles = CBB_MARKETS.map((market, index) => tile(market, values.get(market)!, index === 0 ? 'hero' : index < 3 ? 'lead' : '')).join('');
  const charts = (['pts', 'pra'] as const)
    .map((market) => {
      const list = values.get(market)!;
      if (!list.length) return '';
      return `<figure class="chart projection-chart"><figcaption><span>${escapeHtml(MARKETS[market].label)}</span><span class="legend-pair">one bar per count</span></figcaption>${propBarsSvg(list, null, `${MARKETS[market].label} in the simulated games he plays`)}</figure>`;
    })
    .join('');
  const width = Math.max(0, Math.min(100, share * 100)).toFixed(1);
  return `<section class="panel-section" data-block="cbb-panel-line">
      <h3>Expected line</h3>
      <dl class="line line-hero">${tiles}</dl>
      <div class="play-meter"><p class="play-meter-label"><span>Share of games played</span><span class="play-meter-value">${escapeHtml(percent(share))}</span></p><span class="play-track" aria-hidden="true"><span class="play-fill" style="width:${width}%"></span></span></div>
    </section>
    ${charts ? `<section class="panel-section" data-block="cbb-panel-charts"><h3>Distribution</h3><div class="charts">${charts}</div></section>` : ''}
    <section class="panel-section" data-block="cbb-panel-why">
      <h3>Role</h3>
      ${roleList(found)}
    </section>`;
}

function roleList(found: CbbPanelPlayer): string {
  const player = found.player;
  const per40 = (rate: number) => (rate * 40).toFixed(1);
  const rows: [string, string][] = [
    ['Minutes when he plays', `${player.min.toFixed(1)} (± ${player.min_sd.toFixed(1)})`],
    ['Chance he plays', percent(player.play)],
    ['Points per 40 minutes', per40(player.rates.pts)],
    ['Rebounds per 40 minutes', per40(player.rates.reb)],
    ['Assists per 40 minutes', per40(player.rates.ast)],
    ['Threes per 40 minutes', per40(player.rates.tpm)],
  ];
  return `<ul class="rates">${rows.map(([label, value]) => `<li class="rate-row">${escapeHtml(`${label}: ${value}`)}</li>`).join('')}</ul>`;
}

function marketPills(form: CbbPropForm): string {
  const buttons = CBB_MARKETS.map(
    (market) => `<button type="button" class="market-pill" data-cbb-market="${market}" aria-pressed="${form.market === market ? 'true' : 'false'}"><span class="pill-name">${escapeHtml(MARKETS[market].short)}</span></button>`,
  ).join('');
  return `<div class="market-pills" role="group" aria-label="Stat">${buttons}</div>`;
}

export function cbbPropFormMarkup(form: CbbPropForm): string {
  return `<form class="prop-form" data-cbb-prop-form>
    <fieldset class="side-toggle">
      <legend class="field-label">Side</legend>
      <div class="side-options">
        <label class="side-opt"><input type="radio" name="cbb-prop-side" value="over" data-cbb-prop-side${form.side === 'over' ? ' checked' : ''}><span>Over</span></label>
        <label class="side-opt"><input type="radio" name="cbb-prop-side" value="under" data-cbb-prop-side${form.side === 'under' ? ' checked' : ''}><span>Under</span></label>
      </div>
    </fieldset>
    <label class="field"><span class="field-label">Line</span><span class="field-hint">Whole or half point.</span><input data-cbb-prop-line inputmode="decimal" value="${escapeHtml(form.line)}"></label>
    <div class="line-step-row">
      <button type="button" class="ghost" data-cbb-nudge="-0.5">−0.5</button>
      <button type="button" class="ghost" data-cbb-nudge="0.5">+0.5</button>
      <button type="button" class="ghost" data-cbb-nudge="median">Simulated median</button>
    </div>
    <label class="field"><span class="field-label">Price, optional</span><span class="field-hint">American -110, multiplier 1.91x, or percent 52.4%.</span><input data-cbb-prop-odds inputmode="decimal" placeholder="-110" value="${escapeHtml(form.odds)}"></label>
  </form>`;
}

/** The chances at the line, the games drawn against it, and the price when one is entered. */
export function renderCbbPropResults(box: CbbBoxResult, found: CbbPanelPlayer, form: CbbPropForm): string {
  const values = cbbMarketValues(box, found, form.market);
  if (!values.length) return '<div class="prop-prompt"><p class="prop-note">He does not play in the simulated games.</p></div>';
  const line = validLine(form.line);
  if (line === null) return '<div class="prop-prompt"><p class="prop-prompt-title">Add a line</p><p class="prop-note">Enter a whole or half-point line.</p></div>';
  const chances = cbbChances(values, line);
  const label = MARKETS[form.market].label;
  const tiles = `<dl class="line line-pair projection-chances">
      <div class="stat-tile${form.side === 'over' ? ' stat-lead' : ''}"><dt>${escapeHtml(`Over ${line}`)}</dt><dd>${chances.over === null ? '—' : escapeHtml(percent(chances.over))}</dd><span class="stat-name">Model chance</span></div>
      <div class="stat-tile${form.side === 'under' ? ' stat-lead' : ''}"><dt>${escapeHtml(`Under ${line}`)}</dt><dd>${chances.under === null ? '—' : escapeHtml(percent(chances.under))}</dd><span class="stat-name">Model chance</span></div>
    </dl>`;
  const chart = `<figure class="chart projection-chart"><figcaption><span>${escapeHtml(label)} in ${box.result.projection.draws.toLocaleString('en-US')} simulated games</span><span class="legend-pair"><i class="key under"></i>Under<i class="key push"></i>Push<i class="key over"></i>Over</span></figcaption>${propBarsSvg(values, line, `${label} in the simulated games he plays, against ${line}`)}</figure>`;
  const sits = 1 - cbbPlayShare(box, found);
  const note = `<p class="prop-note">${chances.pushes.toLocaleString('en-US')} pushes.${sits > 0.0005 ? ` He sits in ${escapeHtml(percent(sits))} of games; those games stay out of the chance.` : ''}</p>`;
  return `<div class="prop-results" data-cbb-prop-chances>${tiles}${chart}${priceCompare(form, chances)}${note}</div>`;
}

function priceCompare(form: CbbPropForm, chances: CbbChances): string {
  if (form.odds.trim() === '') return '<p class="prop-note">Add a price to compare.</p>';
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
    <p class="prop-note">Fair price ${escapeHtml(fair)}.</p>`;
}

export function renderCbbPlayerPanel(card: CbbCard, box: CbbBoxResult, playerId: string, tab: CbbPanelTab, form: CbbPropForm): string {
  const found = findCbbPlayer(card, playerId);
  if (!found) return '<div class="panel-fallback"><button type="button" data-close>Close</button><p>This player is not in the data.</p></div>';
  const share = cbbPlayShare(box, found);
  const accent = (team: CbbSlateSide) => ({ color: team.color ?? undefined, alternate_color: team.alternate_color ?? undefined });
  return `<div class="panel-sheet" data-side="${found.side}" data-cbb-panel="${escapeHtml(found.player.id)}" style="${paletteStyle(accent(card.away), accent(card.home))}">
    <div class="panel-head">
      <div class="panel-top"><button type="button" data-close>Close</button></div>
      ${who(card, found, share)}
      <div class="panel-tabs" role="tablist">
        <button type="button" role="tab" id="forecast-tab" aria-controls="forecast-panel" tabindex="${tab === 'forecast' ? 0 : -1}" data-panel-tab="forecast" aria-selected="${tab === 'forecast' ? 'true' : 'false'}">Player Forecast</button>
        <button type="button" role="tab" id="props-tab" aria-controls="props-panel" tabindex="${tab === 'props' ? 0 : -1}" data-panel-tab="props" aria-selected="${tab === 'props' ? 'true' : 'false'}">Prop Analyzer</button>
      </div>
    </div>
    <div class="panel-scroll">
      <div role="tabpanel" id="forecast-panel" aria-labelledby="forecast-tab" data-panel-view="forecast"${tab === 'props' ? ' hidden' : ''}>
        ${viewToggles([
          { id: 'cbb-panel-line', label: 'Line' },
          { id: 'cbb-panel-charts', label: 'Charts' },
          { id: 'cbb-panel-why', label: 'Role' },
        ])}
        ${forecast(box, found, share)}
      </div>
      <div role="tabpanel" id="props-panel" aria-labelledby="props-tab" data-panel-view="props"${tab === 'forecast' ? ' hidden' : ''}>
        <section class="panel-section">
          <h3>Check a line</h3>
          ${marketPills(form)}
          ${cbbPropFormMarkup(form)}
          <div data-cbb-prop-results aria-live="polite">${renderCbbPropResults(box, found, form)}</div>
        </section>
      </div>
    </div>
  </div>`;
}
