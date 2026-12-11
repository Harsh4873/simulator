import type {RefreshHealth} from './generation.ts';
import { freshnessIssue, validateGame } from './validate-card.ts';
import { chicagoDate, shiftChicagoDate } from './date.ts';
import { paletteStyle, playerHeadshotUrl, teamLogoUrl } from './display.ts';
import type { RateCard, Slate, SlateGame, TeamSide } from './types.ts';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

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

/** Away or Home, the team, then at the opponent only for the away side of a home site. */
export function playerSideLine(
  game: Pick<SlateGame, 'neutral_site' | 'home'>,
  side: 'away' | 'home',
  team: string,
  opponent: string,
): string {
  const role = side === 'away' ? 'Away' : 'Home';
  if (game.neutral_site === true) return `${role} · ${team} · ${placeLine(game)} vs ${opponent}`;
  if (side === 'away') return `${role} · ${team} at ${opponent}`;
  return `${role} · ${team} vs ${opponent}`;
}

export function viewToggles(blocks: readonly { id: string; label: string }[]): string {
  if (!blocks.length) return '';
  const buttons = blocks
    .map(
      (block) =>
        `<button type="button" data-block-toggle="${escapeHtml(block.id)}" aria-pressed="true">${escapeHtml(block.label)}</button>`,
    )
    .join('');
  return `<div class="view-toggles" role="group" aria-label="Show or hide sections">${buttons}</div>`;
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

function matchupSide(side: TeamSide, role: 'Away' | 'Home'): string {
  return `<span class="side">${teamLogoMarkup(side)}<span class="side-copy"><span class="side-role">${role}</span><span class="abbr">${escapeHtml(sideAbbr(side))}</span><span class="name">${escapeHtml(sideLabel(side))}</span></span></span>`;
}

function stateChip(game: SlateGame, now: Date): string {
  const tip = Date.parse(game.start_time);
  if (game.completed === true || game.status_state === 'post') return '<span class="chip" data-state="post">Final</span>';
  if (game.status_state === 'in') return '<span class="chip" data-state="live">Live</span>';
  if (Number.isFinite(tip) && tip <= now.getTime()) return '<span class="chip" data-state="live">Tipped</span>';
  return '<span class="chip" data-state="pre">Upcoming</span>';
}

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
  let unavailable = 'Shooting rates are not ready';
  try { if(rate){validateGame(rate);ready=true;} } catch (error) { ready=false; if(error instanceof Error)unavailable=error.message; }
  const season = game.season_type && game.season_type !== 'regular' ? `<p class="tag">${escapeHtml(game.season_type)}</p>` : '';
  const spread = game.spread_caption ? `<p class="spread">${escapeHtml(game.spread_caption)}</p>` : '';
  const thin = rate?.thin_rotation ? '<p class="tag" title="Open minutes use a typical player\'s production.">Short-handed</p>' : '';
  const label = ready ? 'Simulate' : escapeHtml(unavailable);
  // A forecast frozen before tip is the normal case, so it says nothing; the time stays on hover.
  const locked = rate?.frozen_at ? ` title="Forecast locked ${escapeHtml(tipClock(rate.frozen_at))}"` : '';
  const forecast = !rate?.frozen_at && rate?.rebuilt ? '<p class="tag">Rebuilt after tip</p>' : '';
  const edited = edits ? `<p class="chip chip-edit">${edits} lineup change${edits === 1 ? '' : 's'}</p>` : '';
  const lineups = rate && rate.players.length ? `<button type="button" class="ghost" data-lineup="${escapeHtml(game.event_id)}">Lineups</button>` : '';
  const badge = picked ? '<span class="pick-badge">Pick</span>' : '';
  return `<article class="game-card" data-status="${gameStatus(game, now)}" style="${paletteStyle(game.away, game.home)}">
    <div class="card-top"><span class="chip chip-time"${locked}>${escapeHtml(tipClock(game.start_time))}</span>${stateChip(game, now)}${badge}</div>
    <h2 class="matchup">${matchupSide(game.away, 'Away')}<span class="at">@</span>${matchupSide(game.home, 'Home')}</h2>
    ${game.neutral_site === true ? `<p class="where">${escapeHtml(placeLine(game))}</p>` : ''}
    ${season}
    ${spread}
    ${thin}
    ${forecast}
    ${edited}
    <p class="card-forecast" data-card-forecast="${escapeHtml(game.event_id)}"></p>
    <div class="card-actions"><button type="button" data-event="${escapeHtml(game.event_id)}"${ready ? '' : ' disabled'}>${label}</button>${lineups}</div>
  </article>`;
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
  return `<div class="slate-head"><p class="slate-meta">${escapeHtml(parts.join(' · '))}</p><p class="status captured" title="${escapeHtml(card.generated_at ?? '')}">${escapeHtml(built)}</p></div>`;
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

export function renderSlate(slate: Slate, card: RateCard, now: Date, health:RefreshHealth|null=null, edits: Readonly<Record<string, number>> = {}, options: SlateOptions = {}): string {
  if (slate.generated_at === null) {
    return '<p class="state">Today\'s slate has not been built yet.</p>';
  }
  const issue = freshnessIssue(slate,card,now,health);
  if(issue) return `<p class="state" role="alert">${escapeHtml(issue)}. Captured ${escapeHtml(card.generated_at ?? 'unknown')}. <button data-retry>Retry</button></p>`;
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
