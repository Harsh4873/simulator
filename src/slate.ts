import { InsufficientRosterError } from './roster-capacity.ts';
import type {RefreshHealth} from './generation.ts';
import { freshnessIssue, STALE_CARD, validateGame } from './validate-card.ts';
import { chicagoDate, shiftChicagoDate } from './date.ts';
import { playerHeadshotUrl, teamLogoUrl } from './display.ts';
import { escapeHtml } from './escape.ts';
import { gameRow, rowClock } from './game-row.ts';
import type { RateCard, Slate, SlateGame, TeamSide } from './types.ts';

export { escapeHtml };

export function statusLabel(
  game: Pick<SlateGame, 'completed' | 'status_state' | 'start_time'>,
  now: Date,
  capturedAt?: string | null,
): string {
  if (game.completed === true || game.status_state === 'post') return 'final';
  if (game.status_state === 'in') return 'in progress';
  const tip = Date.parse(game.start_time);
  if (!Number.isNaN(tip) && now.getTime() < tip) return 'not started';
  if (game.status_state === 'pre') {
    const captured = capturedAt ? ` captured ${capturedAt}` : '';
    return `pregame card${captured}; status may be stale`;
  }
  return 'unknown';
}

export function shortHandedText(team?: string): string {
  return `${team || 'One team'} has fewer than five players available, so this game can’t be simulated`;
}

function sideLabel(side: TeamSide): string {
  const name = side.name.trim();
  if (name) return name;
  return side.abbreviation.trim();
}

function sideAbbr(side: TeamSide): string {
  const abbreviation = side.abbreviation.trim();
  if (abbreviation) return abbreviation;
  return side.name.trim();
}

/** Home arena as words. A missing neutral flag is a home site. Venue ids are never shown. */
export function placeLine(game: Pick<SlateGame, 'neutral_site' | 'home'>): string {
  if (game.neutral_site === true) return 'Neutral site';
  const name = game.home.name.trim() || game.home.abbreviation.trim() || 'Home team';
  return `At ${name}`;
}

/** The team, then "at" the opponent for the visitors and "vs" for everyone else. */
export function playerSideLine(
  game: Pick<SlateGame, 'neutral_site' | 'home'>,
  side: 'away' | 'home',
  team: string,
  opponent: string,
): string {
  if (game.neutral_site === true) return `${team} vs ${opponent}, neutral site`;
  return side === 'away' ? `${team} at ${opponent}` : `${team} vs ${opponent}`;
}

export function teamLogoMarkup(side: TeamSide): string {
  const url = teamLogoUrl(side);
  const mono = `<span class="mono"${url ? ' hidden' : ''}>${escapeHtml(sideAbbr(side))}</span>`;
  const image = url
    ? `<img referrerpolicy="no-referrer" alt="${escapeHtml(sideLabel(side))}" src="${escapeHtml(url)}" width="56" height="56">`
    : '';
  return `<span class="logo">${image}${mono}</span>`;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

export function avatarMarkup(name: string, athleteId: string, headshot?: string | null): string {
  const url = playerHeadshotUrl({ athlete_id: athleteId, headshot_url: headshot ?? null });
  const image = url ? `<img referrerpolicy="no-referrer" loading="lazy" alt="" src="${escapeHtml(url)}" width="36" height="36">` : '';
  return `<span class="avatar" aria-hidden="true">${image}<span class="mono"${url ? ' hidden' : ''}>${escapeHtml(initials(name))}</span></span>`;
}

const STATE_WORD: Record<'upcoming' | 'live' | 'final', { state: 'pre' | 'live' | 'post'; text: string }> = {
  upcoming: { state: 'pre', text: '' },
  live: { state: 'live', text: 'Live' },
  final: { state: 'post', text: 'Final' },
};

/** Where a game stands for the status filter: still to tip, under way, or over. */
export function gameStatus(game: SlateGame, now: Date): 'upcoming' | 'live' | 'final' {
  if (game.completed === true || game.status_state === 'post') return 'final';
  const tip = Date.parse(game.start_time);
  if (game.status_state === 'in' || (Number.isFinite(tip) && tip <= now.getTime())) return 'live';
  return 'upcoming';
}

export type SlateFilter = 'all' | 'upcoming' | 'live' | 'final';

export interface SlateOptions {
  filter?: SlateFilter;
  /** Games with a pick posted today. */
  pickEvents?: ReadonlySet<string>;
}

function tipClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(date);
}

function renderCard(game: SlateGame, card: RateCard, now: Date, edits: number, picked = false): string {
  const rate = card.games.find((item) => item.event_id === game.event_id);
  let ready = false;
  let unavailable = 'The forecast isn’t ready yet';
  try { if(rate){validateGame(rate);ready=true;} } catch (error) {
    ready=false;
    if (error instanceof InsufficientRosterError) {
      const short = [game.away, game.home].find((team) => team.team_id === error.teamId);
      unavailable = shortHandedText(short ? sideLabel(short) : undefined);
    } else if (error instanceof Error) unavailable = error.message;
  }
  const status = gameStatus(game, now);
  const word = STATE_WORD[status];
  const id = escapeHtml(game.event_id);
  const side = (team: TeamSide) => ({ logo: teamLogoMarkup(team), name: sideLabel(team) });
  const lineups = rate && rate.players.length ? `<button type="button" class="ghost" data-lineup="${id}">Lineups</button>` : '';
  return gameRow({
    attributes: `class="game-card" data-status="${status}"`,
    away: side(game.away),
    home: side(game.home),
    time: rowClock(game.start_time),
    // A forecast frozen before tip is the normal case, so it says nothing; the time stays on hover.
    timeNote: rate?.frozen_at ? `Forecast locked ${tipClock(rate.frozen_at)}` : undefined,
    state: word.state,
    stateText: word.text,
    pick: picked,
    notes: [
      ready ? null : unavailable,
      game.neutral_site === true ? placeLine(game) : null,
      game.season_type && game.season_type !== 'regular' ? game.season_type : null,
      game.spread_caption,
      rate?.thin_rotation ? 'Short-handed, so open minutes use a typical player' : null,
      !rate?.frozen_at && rate?.rebuilt ? 'Forecast made after tip-off' : null,
      edits ? `${edits} lineup change${edits === 1 ? '' : 's'}` : null,
    ],
    actions: `${ready ? `<button type="button" data-event="${id}">Simulate</button>` : ''}${lineups}`,
    extra: `<p class="card-forecast" data-card-forecast="${id}"></p>`,
  });
}

function dayTitle(gameDate: string, today: string): string {
  if (gameDate === today) return 'Today';
  if (gameDate === shiftChicagoDate(today, -1)) return 'Yesterday';
  return gameDate;
}

function slateSummary(slate: Slate, card: RateCard, now: Date): string {
  const today = chicagoDate(now);
  const todayGames = slate.games.filter((game) => game.date === today);
  const older = slate.games.length - todayGames.length;
  const upcoming = todayGames.filter((g) => g.status_state === 'pre' && Date.parse(g.start_time) > now.getTime());
  const first = upcoming.map((g) => g.start_time).sort()[0];
  const parts: string[] = [];
  if (todayGames.length) parts.push(`${todayGames.length} today`);
  if (older) parts.push(`${older} from yesterday`);
  if (first) parts.push(`next tip ${tipClock(first)}`);
  else if (todayGames.length) parts.push('all started');
  const built = card.generated_at ? `Updated ${tipClock(card.generated_at)}` : '';
  return `<div class="slate-head"><p class="slate-meta">${escapeHtml(parts.join(', '))}</p><p class="status captured" title="${escapeHtml(card.generated_at ?? '')}">${escapeHtml(built)}</p></div>`;
}

const FILTERS: readonly { id: SlateFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'upcoming', label: 'Upcoming' }, { id: 'live', label: 'Live' }, { id: 'final', label: 'Final' },
];

function filterBar(games: readonly SlateGame[], now: Date, filter: SlateFilter): string {
  const counts: Record<SlateFilter, number> = { all: games.length, upcoming: 0, live: 0, final: 0 };
  for (const game of games) counts[gameStatus(game, now)] += 1;
  const chips = FILTERS.filter((item) => item.id === 'all' || counts[item.id] > 0 || item.id === filter)
    .map((item) => `<button type="button" class="filter-chip" data-slate-filter="${item.id}" aria-pressed="${item.id === filter}">${item.label}<small>${counts[item.id]}</small></button>`)
    .join('');
  return `<div class="slate-filter" role="group" aria-label="Show games">${chips}</div>`;
}

/** "Dec 23, 9:04 PM CST", or nothing when the time is missing. */
function stampText(value: string | null): string {
  const time = Date.parse(value ?? '');
  if (!Number.isFinite(time)) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(time);
}

export function renderSlate(slate: Slate, card: RateCard, now: Date, health:RefreshHealth|null=null, edits: Readonly<Record<string, number>> = {}, options: SlateOptions = {}): string {
  if (slate.generated_at === null) {
    return '<p class="state">Today’s games aren’t up yet.</p>';
  }
  const issue = freshnessIssue(slate,card,now,health);
  if (issue) {
    const from = issue === STALE_CARD ? stampText(card.generated_at) : '';
    const text = from
      ? `The player numbers are from ${escapeHtml(from)}, which is too old to simulate with. New ones load every two hours, and every 30 minutes close to tip-off.`
      : 'The player numbers for these games didn’t load correctly.';
    return `<p class="state" role="alert">${text} <button data-retry>Check again</button></p>`;
  }
  if (slate.games.length === 0) {
    return `<p class="state">No NBA games on ${escapeHtml(slate.date ?? '')}.</p>`;
  }
  const today = chicagoDate(now);
  const byDate = new Map<string, SlateGame[]>();
  for (const game of slate.games) {
    const list = byDate.get(game.date) ?? [];
    list.push(game);
    byDate.set(game.date, list);
  }
  // Earlier days fold away under one line once today has games; today's games stay in view.
  const hasToday = byDate.has(today);
  const sections = [...byDate.keys()].sort((a, b) => b.localeCompare(a)).map((day) => {
    const games = byDate.get(day) ?? [];
    const cards = games.map((game) => renderCard(game, card, now, edits[game.event_id] ?? 0, options.pickEvents?.has(game.event_id) ?? false)).join('');
    const title = `<h2 class="slate-title">${escapeHtml(dayTitle(day, today))}</h2>`;
    if (hasToday && day !== today) {
      const finals = games.filter((game) => game.completed === true || game.status_state === 'post').length;
      const count = finals === games.length ? `${finals} final${finals === 1 ? '' : 's'}` : `${games.length} game${games.length === 1 ? '' : 's'}`;
      return `<details class="slate-day slate-past"><summary>${title}<span class="slate-past-count">${count}</span></summary><div class="slate">${cards}</div></details>`;
    }
    return `<section class="slate-day">${title}<div class="slate">${cards}</div></section>`;
  }).join('');
  return `${slateSummary(slate, card, now)}${filterBar(slate.games, now, options.filter ?? 'all')}${sections}`;
}
