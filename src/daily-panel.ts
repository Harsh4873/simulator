import type { DailyCategory, DailyPanelPick, DailyPanelState, DailyRecordLine } from './daily-ledger.ts';
import type { DailyGrade } from './daily-price.ts';
import { formatTip } from './date.ts';
import { escapeHtml } from './slate.ts';

const percent = (value: number) => (value * 100).toFixed(1) + '%';

function timeTag(iso: string): string {
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(formatTip(iso))}</time>`;
}

const GRADE_LABEL: Readonly<Record<DailyGrade, string>> = {
  BET: 'Qualified bet', LEAN: 'Model lean', EDGE: 'Unproven edge', THIN: 'Thin edge', TOP: 'Top prop · no edge',
};

function gradeLabel(pick: DailyPanelPick): string {
  if (pick.grade !== 'TOP' || pick.category === 'prop') return GRADE_LABEL[pick.grade];
  return pick.category === 'nhl_spread' ? 'Top puck line · no edge' : 'Top spread · no edge';
}

const CATEGORY_LABEL: Readonly<Record<DailyCategory, string>> = {
  prop: 'Player prop', spread: 'Game spread', nfl_spread: 'NFL spread', nhl_spread: 'NHL puck line', cbb_spread: 'College basketball spread',
};
/** What a game does at its start: an NBA game tips, an NFL game kicks off. */
const START_WORDS: Readonly<Record<DailyCategory, { open: string; started: string }>> = {
  prop: { open: 'Tips', started: 'Tipped' },
  spread: { open: 'Tips', started: 'Tipped' },
  nfl_spread: { open: 'Kicks off', started: 'Kicked off' },
  nhl_spread: { open: 'Starts', started: 'Started' },
  cbb_spread: { open: 'Tips', started: 'Tipped' },
};

/** NBA Games carries the team bets (game spreads), NBA Projections the player props, and NFL its team bets. */
const PANEL: Readonly<Record<DailyCategory, { title: string; first: string; intro: string; none: string; waiting: string }>> = {
  spread: {
    title: 'NBA team bets of the day',
    first: 'The record starts with the first posted team bet.',
    intro: 'Each pick is the strongest game spread left on the slate, read from the same 10,000 simulations as the box scores at the best tracked price. When none clears the edge bar, the closest one is still posted and labelled thin edge or no edge. It is posted once, at the line and price shown, and stays up until its game tips; then the next game’s best spread is posted. Every posted pick counts in the record. Player props are on Projections.',
    none: 'No team bets were posted today.',
    waiting: 'Today’s team bets and their record are awaiting publication.',
  },
  prop: {
    title: 'NBA player prop bets of the day',
    first: 'The record starts with the first posted player prop.',
    intro: 'Each pick is the strongest player prop left on the slate, read from the same 10,000 simulations as the box scores at the best tracked price from −250 to +200. When none clears the edge bar, the prop the simulation favors most over the market is still posted and labelled thin edge or no edge. Two picks are up at a time, from different games. Each is posted once, at the line and price shown, and stays up until its game tips; then the best prop from the games still to play takes its place. Every posted pick counts in the record. Team bets are on Games.',
    none: 'No player props were posted today.',
    waiting: 'Today’s player props and their record are awaiting publication.',
  },
  nfl_spread: {
    title: 'NFL team bets of the day',
    first: 'The record starts with the first posted NFL team bet.',
    intro: 'Each pick is the strongest point spread left on the day’s NFL games, read from the same 10,000 simulations as the box scores at the current scoreboard price. When none clears the edge bar, the closest one is still posted and labelled thin edge or no edge. It is posted once, at the line and price shown, and stays up until its game kicks off; then the next game’s best spread is posted. Every posted pick counts in the record. NFL player props are not posted.',
    none: 'No NFL team bets were posted today.',
    waiting: 'Today’s NFL team bets and their record are awaiting publication.',
  },
  nhl_spread: {
    title: 'NHL team bets of the day',
    first: 'The record starts with the first posted NHL team bet.',
    intro: 'Each pick is the strongest puck line left on the day’s NHL games, read from the same simulations as the projections at the current scoreboard price. When none clears the edge bar, the closest one is still posted and labelled thin edge or no edge. It stays up until its game starts; then the next game’s best puck line is posted. Every posted pick counts in the record. NHL player props are not posted: no prop price is tracked.',
    none: 'No NHL team bets were posted today.',
    waiting: 'Today’s NHL team bets and their record are awaiting publication.',
  },
  cbb_spread: {
    title: 'College basketball team bets of the day',
    first: 'The record starts with the first posted college basketball team bet.',
    intro: 'Each pick is the strongest point spread left on the day’s major-conference games, read from the same simulations as the projections at the current scoreboard price. When none clears the edge bar, the closest one is still posted and labelled thin edge or no edge. It stays up until its game tips; then the next game’s best spread is posted. Every posted pick counts in the record. College player props are not posted: no prop price is tracked.',
    none: 'No college basketball team bets were posted today.',
    waiting: 'Today’s college basketball team bets and their record are awaiting publication.',
  },
};

const RECORD_LABEL: Readonly<Record<DailyCategory, string>> = {
  prop: 'player prop', spread: 'team bet', nfl_spread: 'NFL team bet', nhl_spread: 'NHL team bet', cbb_spread: 'college basketball team bet',
};

export function formatUnits(value: number): string {
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(2)}u`;
}

function tally(line: DailyRecordLine): string {
  return `${line.wins}–${line.losses}${line.pushes ? `–${line.pushes}` : ''}`;
}

function monthDay(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
}

function recordHtml(line: DailyRecordLine | null, category: DailyCategory): string {
  if (!line || !line.picks) return `<p class="daily-record">${PANEL[category].first}</p>`;
  const extra = [
    `${line.picks} posted`,
    line.pushes ? `${line.pushes} push${line.pushes === 1 ? '' : 'es'}` : '',
    line.voids ? `${line.voids} void` : '',
    line.pending ? `${line.pending} pending` : '',
    line.from ? `since ${escapeHtml(monthDay(line.from))}` : '',
  ].filter(Boolean).join(' · ');
  return `<div class="daily-record" aria-label="Record of every posted ${RECORD_LABEL[category]}">
    <p class="daily-record-main"><span class="daily-record-label">Record</span> <strong data-record-tally>${tally(line)}</strong> <span class="daily-record-units" data-units="${line.units > 0 ? 'up' : line.units < 0 ? 'down' : 'flat'}">${formatUnits(line.units)}</span></p>
    <p class="daily-record-sub">${extra}</p>
  </div>`;
}

function statusText(pick: DailyPanelPick): string {
  const result = pick.result;
  if (pick.state === 'open') return 'Open';
  if (pick.state === 'live') return 'In progress';
  if (pick.state === 'awaiting' || !result) return 'Awaiting final';
  if (result.outcome === 'win') return `Won ${formatUnits(result.units)}`;
  if (result.outcome === 'loss') return `Lost ${formatUnits(result.units)}`;
  if (result.outcome === 'push') return 'Push';
  return result.reason === 'dnp' ? 'Void · did not play' : 'Void · no result';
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

function priceText(pick: DailyPanelPick): string {
  return `<strong>${pick.odds > 0 ? '+' + pick.odds : String(pick.odds)}</strong> at ${escapeHtml(pick.book)}`;
}

/**
 * A pick shows what to bet, where, when, and the model's chance against the break-even. The projection, estimated
 * return, the reasoning and the timestamps sit behind Details, so the panel reads at a glance.
 */
function pickCard(pick: DailyPanelPick): string {
  const head = `<header><span class="sr-only">${CATEGORY_LABEL[pick.category]}</span><span class="daily-grade" data-grade="${pick.grade}">${gradeLabel(pick)}</span><span class="daily-status" data-state="${pick.state}">${escapeHtml(statusText(pick))}</span></header>`;
  if (pick.state !== 'open') {
    return `<article class="daily-offer daily-offer-compact" data-grade="${pick.grade}" data-state="${pick.state}">
    ${head}
    <p class="daily-selection">${escapeHtml(pick.title)}</p>
    <p class="daily-price">${priceText(pick)}</p>
    <p class="daily-match">${escapeHtml(pick.matchup)} · ${START_WORDS[pick.category].started} ${timeTag(pick.tip)}</p>
    ${resultDetail(pick)}
  </article>`;
  }
  return `<article class="daily-offer" data-grade="${pick.grade}" data-state="open">
    ${head}
    <p class="daily-selection">${escapeHtml(pick.title)}</p>
    <p class="daily-price">${priceText(pick)}</p>
    <p class="daily-match">${escapeHtml(pick.matchup)} · ${START_WORDS[pick.category].open} ${timeTag(pick.tip)}</p>
    <dl class="daily-metrics">
      <div><dt>Win chance</dt><dd>${percent(pick.modelProbability)}</dd></div>
      <div><dt>Break-even</dt><dd>${percent(pick.breakEven)}</dd></div>
    </dl>
    <details class="daily-more"><summary>Details</summary>
      <p class="daily-projection">${escapeHtml(pick.projectionLabel)}</p>
      <p class="daily-return">Est. net return ${pick.expectedReturn < 0 ? '−' : '+'}${percent(Math.abs(pick.expectedReturn))}</p>
      ${pick.evidence ? `<p class="daily-evidence">${escapeHtml(pick.evidence)}</p>` : ''}
      <p class="daily-stamp">Posted ${timeTag(pick.posted_at)} · price checked ${timeTag(pick.pricedAt)}</p>
    </details>
  </article>`;
}

/** Wins and losses of the given picks, and their units, for the collapsed Yesterday line. */
function dayTally(picks: readonly DailyPanelPick[]): string {
  let wins = 0, losses = 0, pushes = 0, units = 0;
  for (const pick of picks) {
    const result = pick.result;
    if (!result) continue;
    if (result.outcome === 'win') wins++;
    else if (result.outcome === 'loss') losses++;
    else if (result.outcome === 'push') pushes++;
    units += result.units ?? 0;
  }
  if (!wins && !losses && !pushes) return `${picks.length} posted`;
  return `${wins}–${losses}${pushes ? `–${pushes}` : ''} · ${formatUnits(units)}`;
}

export function renderDailyPanel(state: DailyPanelState): string {
  const panel = PANEL[state.category];
  if (state.status === 'unavailable') {
    return `<section class="daily-picks" data-category="${state.category}" aria-labelledby="daily-picks-title">
    <h2 id="daily-picks-title">${panel.title}</h2><p class="daily-intro">${panel.waiting}</p>
  </section>`;
  }
  const shown = [...state.today, ...state.yesterday];
  const unproven = (shown.some((pick) => pick.grade === 'EDGE')
    ? ' An unproven edge clears the price, noise and data checks, but leans like it have not beaten the posted price in live grading.'
    : '') + (shown.some((pick) => pick.grade === 'THIN' || pick.grade === 'TOP')
    ? state.category === 'prop'
      ? ' A thin edge or top prop is posted only because nothing cleared the edge bar. Calibrated against settled results, the model’s prop chances sit close to the sportsbook’s, so at the posted price these are close to a coin flip with the vig against you.'
      : ' A thin edge or top spread is posted only because nothing cleared the edge bar. At the posted price it is close to a coin flip with the vig against you.'
    : '');
  const notes = state.notes.map((note) => `<p class="daily-empty">${escapeHtml(note)}</p>`).join('');
  const today = state.today.length ? `<div class="daily-offers">${state.today.map(pickCard).join('')}</div>` : '';
  const todayEmpty = !state.today.length && !state.notes.length ? `<p class="daily-empty">${panel.none}</p>` : '';
  // Yesterday's picks and the explanations fold away; today's picks and the record stay in view.
  const yesterday = state.yesterday.length
    ? `<details class="daily-past"><summary><h3 class="daily-day">Yesterday</h3><span class="daily-past-tally">${escapeHtml(dayTally(state.yesterday))}</span></summary><div class="daily-offers">${state.yesterday.map(pickCard).join('')}</div></details>`
    : '';
  return `<section class="daily-picks" data-category="${state.category}" aria-labelledby="daily-picks-title">
    <header class="daily-head"><h2 id="daily-picks-title">${panel.title}</h2>${recordHtml(state.record, state.category)}</header>
    <h3 class="daily-day">Today</h3>${today}${notes}${todayEmpty}
    ${yesterday}
    <details class="daily-about"><summary>How these picks work</summary>
      <p class="daily-intro">${panel.intro}</p>
      ${shown.length ? `<p class="daily-note">No pick is a sure thing: a lean can lose, and leans have limited validation.${unproven} Win chance and break-even exclude pushes and voids; estimated net return includes them. The record grades each pick at its posted line and price, one unit each.</p>` : ''}
    </details>
  </section>`;
}
