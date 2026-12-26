import { pct, signedLine, units, whole } from './format.ts';
import type { DailyCategory, DailyPanelPick, DailyPanelState, DailyRecordLine } from './daily-ledger.ts';
import type { DailyGrade } from './daily-price.ts';
import { formatTip } from './date.ts';
import { escapeHtml } from './slate.ts';
import { SPREAD_BREAK_EVEN, SURE_CHANCE, type SpreadTestLine, type SpreadTestSummary } from './spread-test.ts';

const percent = (value: number) => pct(value);

function timeTag(iso: string): string {
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(formatTip(iso))}</time>`;
}

const GRADE_LABEL: Readonly<Record<DailyGrade, string>> = {
  BET: 'Bet', LEAN: 'Lean', EDGE: 'Untested edge', THIN: 'Small edge', TOP: 'Best prop, no edge',
};

function gradeLabel(pick: DailyPanelPick): string {
  if (pick.grade !== 'TOP' || pick.category === 'prop' || pick.category === 'nhl_prop') return GRADE_LABEL[pick.grade];
  return pick.category === 'nhl_spread' ? 'Best puck line, no edge' : 'Best spread, no edge';
}

const CATEGORY_LABEL: Readonly<Record<DailyCategory, string>> = {
  prop: 'NBA prop', spread: 'NBA spread', nfl_spread: 'NFL spread', nhl_spread: 'NHL puck line', cbb_spread: 'College spread',
  nhl_prop: 'NHL prop',
};

export function categoryLabel(category: DailyCategory): string {
  return CATEGORY_LABEL[category];
}
/** What a game does at its start: an NBA game tips, an NFL game kicks off. */
const START_WORDS: Readonly<Record<DailyCategory, { open: string; started: string }>> = {
  prop: { open: 'Tips', started: 'Tipped' },
  spread: { open: 'Tips', started: 'Tipped' },
  nfl_spread: { open: 'Kicks off', started: 'Kicked off' },
  nhl_spread: { open: 'Starts', started: 'Started' },
  cbb_spread: { open: 'Tips', started: 'Tipped' },
  nhl_prop: { open: 'Starts', started: 'Started' },
};

const PANEL: Readonly<Record<DailyCategory, { title: string; first: string; none: string; waiting: string }>> = {
  spread: { title: 'NBA game picks', first: 'No record yet.', none: 'No game picks today.', waiting: 'Today’s game picks aren’t out yet.' },
  prop: { title: 'NBA prop picks', first: 'No record yet.', none: 'No prop picks today.', waiting: 'Today’s prop picks aren’t out yet.' },
  nfl_spread: { title: 'NFL picks', first: 'No record yet.', none: 'No NFL picks today.', waiting: 'Today’s NFL picks aren’t out yet.' },
  nhl_spread: { title: 'NHL game picks', first: 'No record yet.', none: 'No NHL picks today.', waiting: 'Today’s NHL picks aren’t out yet.' },
  cbb_spread: { title: 'College picks', first: 'No record yet.', none: 'No college picks today.', waiting: 'Today’s college picks aren’t out yet.' },
  nhl_prop: { title: 'NHL prop picks', first: 'No record yet.', none: 'No NHL prop picks today.', waiting: 'Today’s NHL prop picks aren’t out yet.' },
};

const RECORD_LABEL: Readonly<Record<DailyCategory, string>> = {
  prop: 'player prop', spread: 'team bet', nfl_spread: 'NFL team bet', nhl_spread: 'NHL team bet', cbb_spread: 'college basketball team bet', nhl_prop: 'NHL player prop',
};

/** Posted labels may carry long decimals from older cards: a projection reads whole, a model spread reads like a book line. */
export function projectionText(label: string): string {
  return label
    .replace(/^(Model projection )(-?\d+(?:\.\d+)?)/, (_, head: string, value: string) => `${head}${whole(Number(value))}`)
    .replace(/^(Model spread \S+ )([+−-]?\d+(?:\.\d+)?)$/, (_, head: string, value: string) => `${head}${signedLine(Number(value.replace('−', '-')), '-')}`)
    .replace(/(\d+\.\d+)%/g, (_, value: string) => pct(Number(value) / 100));
}

export function formatUnits(value: number): string {
  return units(value);
}

export function tally(line: DailyRecordLine): string {
  return `${line.wins}–${line.losses}${line.pushes ? `–${line.pushes}` : ''}`;
}

export function monthDay(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
}

function recordHtml(line: DailyRecordLine | null, category: DailyCategory): string {
  if (!line || !line.picks) return `<p class="daily-record">${PANEL[category].first}</p>`;
  const extra = [
    line.from ? `since ${escapeHtml(monthDay(line.from))}` : '',
    line.voids ? `${line.voids} void` : '',
    line.pending ? `${line.pending} still open` : '',
  ].filter(Boolean).join(', ');
  return `<p class="daily-record" aria-label="Record of every posted ${RECORD_LABEL[category]}"><strong data-record-tally>${tally(line)}</strong>, <span class="daily-record-units" data-units="${line.units > 0 ? 'up' : line.units < 0 ? 'down' : 'flat'}">${formatUnits(line.units)}</span> <span class="daily-record-sub">${extra}</span></p>`;
}

/** How the simulation does on every NBA game's spread, which says more than the few picks that were posted. */
export function spreadTestText(test: SpreadTestSummary): string {
  const line = ({ wins, losses, pushes }: SpreadTestLine) => `${wins}–${losses}${pushes ? `–${pushes}` : ''}`;
  const tenth = (value: number) => `${(100 * value).toFixed(1)}%`;
  const share = ({ wins, losses }: SpreadTestLine) => tenth(wins / Math.max(1, wins + losses));
  const sure = test.sure && test.sure.games >= 20 ? ` When it’s at least ${pct(SURE_CHANCE)} sure: ${line(test.sure)} (${share(test.sure)}).` : '';
  return `The simulation’s side of every NBA game since ${monthDay(test.all.from)}, picked or not: ${line(test.all)} (${share(test.all)}).${sure} At -110 you need ${tenth(SPREAD_BREAK_EVEN)}.`;
}

function statusText(pick: DailyPanelPick): string {
  const result = pick.result;
  if (pick.state === 'open') return 'Open';
  if (pick.state === 'live') return 'Live';
  if (pick.state === 'awaiting' || !result) return 'Waiting on final';
  if (result.outcome === 'win') return `Won ${formatUnits(result.units)}`;
  if (result.outcome === 'loss') return `Lost ${formatUnits(result.units)}`;
  if (result.outcome === 'push') return 'Push';
  return result.reason === 'dnp' ? 'Void, did not play' : 'Void, no result';
}

function resultDetail(pick: DailyPanelPick): string {
  const actual = pick.result?.actual;
  if (actual === undefined) return '';
  const settle = pick.settle;
  if (settle.kind === 'spread') {
    const margin = actual === 0 ? 'Final: tied' : `Final: ${escapeHtml(actual > 0 ? settle.home : settle.away)} by ${Math.abs(actual)}`;
    return `<p class="daily-result">${margin}</p>`;
  }
  const value = settle.market === 'dd' || settle.market === 'td' ? (actual >= 1 ? 'yes' : 'no') : String(actual);
  return `<p class="daily-result">Final: ${escapeHtml(value)}</p>`;
}

/** The feeds spell some books two ways. */
function bookLabel(book: string): string {
  return /^draft ?kings$/i.test(book.trim()) ? 'DraftKings' : book;
}

function priceText(pick: DailyPanelPick): string {
  return `<strong>${pick.odds > 0 ? '+' + pick.odds : String(pick.odds)}</strong>${pick.state === 'open' ? `<span>${escapeHtml(bookLabel(pick.book))}</span>` : ''}`;
}

/** What the model's chance is a chance of, in the words of the bet. */
function chanceWord(category: DailyCategory): string {
  return category === 'prop' || category === 'nhl_prop' ? 'hit' : 'cover';
}

/**
 * A pick shows what to bet, where, when, and the model's chance against the break-even. The projection, estimated
 * return, the reasoning and the timestamps sit behind Details, so the panel reads at a glance.
 */
export function copyText(pick: DailyPanelPick): string {
  return `${pick.title} ${pick.odds > 0 ? '+' + pick.odds : String(pick.odds)} at ${bookLabel(pick.book)} (${pick.matchup})`;
}

export function renderPickCard(pick: DailyPanelPick, options: { league?: boolean } = {}): string {
  const league = options.league ? `<span class="daily-league">${CATEGORY_LABEL[pick.category]}</span>, ` : '';
  const open = pick.state === 'open';
  const words = START_WORDS[pick.category];
  const grade = `<span class="daily-grade" data-grade="${pick.grade}">${gradeLabel(pick)}</span>`;
  const body = open
    ? `<p class="daily-chance">${percent(pick.modelProbability)} to ${chanceWord(pick.category)}. The price needs ${percent(pick.breakEven)}.</p>
      <details class="daily-more"><summary>Details</summary>
        <p class="daily-projection">${escapeHtml(projectionText(pick.projectionLabel))}</p>
        <p class="daily-return">Expected return ${pick.expectedReturn < 0 ? '−' : '+'}${percent(Math.abs(pick.expectedReturn))}</p>
        <p>${grade}</p>
        <p class="daily-stamp">Posted ${timeTag(pick.posted_at)}, price from ${timeTag(pick.pricedAt)}</p>
        <button type="button" class="copy-pick" data-copy-pick="${escapeHtml(copyText(pick))}">Copy pick</button>
      </details>`
    : resultDetail(pick);
  return `<article class="daily-offer${open ? '' : ' daily-offer-compact'}" data-grade="${pick.grade}" data-state="${pick.state}">
    <div class="daily-copy">
      <p class="daily-selection">${escapeHtml(pick.title)}</p>
      <p class="daily-match">${league}${escapeHtml(pick.matchup)}, <span class="sr-only">${open ? words.open : words.started} </span>${timeTag(pick.tip)}</p>
      ${body}
    </div>
    <div class="daily-side"><p class="daily-price">${priceText(pick)}</p><span class="daily-status${open ? ' sr-only' : ''}" data-state="${pick.state}" data-outcome="${pick.result?.outcome ?? ''}">${escapeHtml(statusText(pick))}</span></div>
  </article>`;
}

/** Wins and losses of the given picks, and their units, for the collapsed Yesterday line. */
export function dayTally(picks: readonly DailyPanelPick[]): string {
  let wins = 0, losses = 0, pushes = 0, units = 0;
  for (const pick of picks) {
    const result = pick.result;
    if (!result) continue;
    if (result.outcome === 'win') wins++;
    else if (result.outcome === 'loss') losses++;
    else if (result.outcome === 'push') pushes++;
    units += result.units ?? 0;
  }
  if (!wins && !losses && !pushes) return `${picks.length} pick${picks.length === 1 ? '' : 's'}`;
  return `${wins}–${losses}${pushes ? `–${pushes}` : ''}, ${formatUnits(units)}`;
}

export function renderDailyPanel(state: DailyPanelState): string {
  const panel = PANEL[state.category];
  if (state.status === 'unavailable') {
    return `<section class="daily-picks" data-category="${state.category}" aria-labelledby="daily-picks-title-${state.category}">
    <h2 id="daily-picks-title-${state.category}">${panel.title}</h2><p class="daily-intro">${panel.waiting}</p>
  </section>`;
  }
  const notes = state.notes.map((note) => `<p class="daily-empty">${escapeHtml(note)}</p>`).join('');
  const today = state.today.length ? `<div class="daily-offers">${state.today.map((pick) => renderPickCard(pick)).join('')}</div>` : '';
  const todayEmpty = !state.today.length && !state.notes.length ? `<p class="daily-empty">${panel.none}</p>` : '';
  // Yesterday's picks and the explanations fold away; today's picks and the record stay in view.
  const yesterday = state.yesterday.length
    ? `<details class="daily-past"><summary><h3 class="daily-day">Yesterday</h3><span class="daily-past-tally">${escapeHtml(dayTally(state.yesterday))}</span></summary><div class="daily-offers">${state.yesterday.map((pick) => renderPickCard(pick)).join('')}</div></details>`
    : '';
  return `<section class="daily-picks" data-category="${state.category}" aria-labelledby="daily-picks-title-${state.category}">
    <header class="daily-head"><h2 id="daily-picks-title-${state.category}">${panel.title}</h2>${recordHtml(state.record, state.category)}</header>
    ${today}${notes}${todayEmpty}
    ${state.test ? `<p class="daily-test">${escapeHtml(spreadTestText(state.test))}</p>` : ''}
    ${yesterday}
  </section>`;
}
