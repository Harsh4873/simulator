/** One page with every league's picks of the day and the record behind them. */
import { chicagoDate, shiftChicagoDate } from './date.ts';
import { pickState, STOPPED_NOTE, type DailyCategory, type DailyFile, type DailyPanelPick, type DailyRecordLine } from './daily-ledger.ts';
import { categoryLabel, dayTally, formatUnits, monthDay, renderPickCard, spreadTestText, tally } from './daily-panel.ts';
import { escapeHtml } from './slate.ts';

export type PicksLeague = 'all' | 'nba' | 'cbb' | 'nfl' | 'nhl';

const LEAGUE_OF: Readonly<Record<DailyCategory, Exclude<PicksLeague, 'all'>>> = {
  prop: 'nba', spread: 'nba', cbb_spread: 'cbb', nfl_spread: 'nfl', nhl_spread: 'nhl', nhl_prop: 'nhl',
};

const LEAGUES: readonly { id: PicksLeague; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'nba', label: 'NBA' }, { id: 'cbb', label: 'College' }, { id: 'nfl', label: 'NFL' }, { id: 'nhl', label: 'NHL' },
];

/** The order the record tiles read in. */
const RECORD_ORDER: readonly DailyCategory[] = ['spread', 'prop', 'cbb_spread', 'nfl_spread', 'nhl_spread', 'nhl_prop'];

export function leagueOf(category: DailyCategory): Exclude<PicksLeague, 'all'> {
  return LEAGUE_OF[category];
}

export function isPicksLeague(value: unknown): value is PicksLeague {
  return LEAGUES.some((item) => item.id === value);
}

function withState(file: DailyFile, now: Date): DailyPanelPick[] {
  return file.picks.map((pick) => ({ ...pick, state: pickState(pick, now) }));
}

/** Picks still to start today, across every league. */
export function openPickCount(file: DailyFile | null, now: Date): number {
  if (!file) return 0;
  const today = chicagoDate(now);
  return file.picks.filter((pick) => pick.date === today && pickState(pick, now) === 'open').length;
}

/** Event ids with a pick posted today, for the badge on a game card. */
export function pickedEvents(file: DailyFile | null, now: Date): Set<string> {
  const today = chicagoDate(now);
  return new Set((file?.picks ?? []).filter((pick) => pick.date === today).map((pick) => pick.eventId));
}

function recordTile(label: string, line: DailyRecordLine, main = false): string {
  const units = line.units > 0 ? 'up' : line.units < 0 ? 'down' : 'flat';
  const since = line.from ? ` title="Since ${escapeHtml(monthDay(line.from))}"` : '';
  return `<div class="picks-record"${main ? ' data-main="true"' : ''}${since}><dt>${escapeHtml(label)}</dt><dd><strong>${tally(line)}</strong><span data-units="${units}">${formatUnits(line.units)}</span></dd></div>`;
}

function records(file: DailyFile, league: PicksLeague): string {
  const tiles = RECORD_ORDER
    .filter((category) => (league === 'all' || LEAGUE_OF[category] === league) && file.record[category].picks > 0)
    .map((category) => recordTile(categoryLabel(category), file.record[category]));
  const all = league === 'all' && file.record.all.picks > 0 ? [recordTile('All picks', file.record.all, true)] : [];
  const list = [...all, ...tiles];
  return list.length ? `<dl class="picks-records" aria-label="Record">${list.join('')}</dl>` : '';
}

/** Open and live picks first by start time, then the settled ones. */
function order(picks: DailyPanelPick[]): DailyPanelPick[] {
  const rank = (pick: DailyPanelPick) => (pick.state === 'open' ? 0 : pick.state === 'live' ? 1 : 2);
  return [...picks].sort((a, b) => rank(a) - rank(b) || a.tip.localeCompare(b.tip) || a.posted_at.localeCompare(b.posted_at));
}

function cards(picks: readonly DailyPanelPick[]): string {
  return `<div class="daily-offers">${picks.map((pick) => renderPickCard(pick, { league: true })).join('')}</div>`;
}

export function renderPicksPage(file: DailyFile | null, now: Date, league: PicksLeague, loading = false): string {
  const today = chicagoDate(now);
  const posted = file?.picks.filter((pick) => pick.date === today) ?? [];
  // Only a bet or a lean has a live record of beating its price. The other grades are posted to be followed.
  const unproven = posted.length > 0 && !posted.some((pick) => pick.grade === 'BET' || pick.grade === 'LEAN');
  const intro = `<header class="picks-intro"><h2>Picks</h2><p>The simulator’s side of today’s games, and how all of its picks have done.${unproven ? ' They’re here to be tracked. None has a record good enough to bet on yet.' : ''}</p></header>`;
  if (!file) {
    const text = loading ? 'Loading picks…' : 'The picks didn’t load. Try again in a minute.';
    return `<section class="picks-view">${intro}<p class="picks-empty" role="status">${text}</p></section>`;
  }
  const yesterday = shiftChicagoDate(today, -1);
  const all = withState(file, now);
  const mine = all.filter((pick) => league === 'all' || LEAGUE_OF[pick.category] === league);
  const todays = order(mine.filter((pick) => pick.date === today));
  const yesterdays = order(mine.filter((pick) => pick.date === yesterday));
  const count = (id: PicksLeague) => all.filter((pick) => pick.date === today && (id === 'all' || LEAGUE_OF[pick.category] === id)).length;
  const chips = LEAGUES.map((item) => `<button type="button" class="filter-chip" data-picks-league="${item.id}" aria-pressed="${item.id === league}">${item.label}<small>${count(item.id)}</small></button>`).join('');
  const open = todays.filter((pick) => pick.state === 'open');
  const done = todays.filter((pick) => pick.state !== 'open');
  const name = LEAGUES.find((item) => item.id === league)?.label ?? '';
  const none = league === 'all' ? 'No picks posted yet today.' : league === 'nhl' ? STOPPED_NOTE.nhl_spread! : `No ${name} picks posted yet today.`;
  const test = file.spread_test && (league === 'all' || league === 'nba') ? `<p class="daily-test">${escapeHtml(spreadTestText(file.spread_test))}</p>` : '';
  const todayHtml = todays.length
    ? `${open.length ? `<h3 class="daily-day">Still to play</h3>${cards(open)}` : ''}${done.length ? `<h3 class="daily-day">Started or finished</h3>${cards(done)}` : ''}`
    : `<h3 class="daily-day">Today</h3><p class="picks-empty">${none}</p>`;
  const past = yesterdays.length
    ? `<details class="daily-past"><summary><h3 class="daily-day">Yesterday</h3><span class="daily-past-tally">${escapeHtml(dayTally(yesterdays))}</span></summary>${cards(yesterdays)}</details>`
    : '';
  return `<section class="picks-view">
    ${intro}
    ${records(file, league)}
    ${test}
    <div class="picks-filter" role="group" aria-label="League">${chips}</div>
    <div>${todayHtml}</div>
    ${past}
  </section>`;
}
