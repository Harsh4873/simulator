import { formatTip } from '../date.ts';
import { pct, whole } from '../format.ts';
import { escapeHtml } from '../slate.ts';
import { LEAGUE_LABEL, searchEntries, type BoxRow, type OpenTarget, type PlayerAppearance, type SearchEntry, type SearchGame, type SearchPlayer, type SearchTeam, type StatCell } from './index.ts';

export interface SearchState {
  query: string;
  /** Key of the opened entry. */
  open: string | null;
}

export function initialSearchState(): SearchState {
  return { query: '', open: null };
}

/** Player lines and team projections print as whole numbers. */
export function projText(value: number | null): string {
  return value === null ? '–' : whole(value);
}

export function actualText(value: number | null): string {
  return value === null ? '–' : whole(value);
}

const percent = pct;

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
}

function avatar(url: string | null, name: string, fallback: string | null = null): string {
  const image = url ?? fallback;
  const mono = `<span class="mono"${image ? ' hidden' : ''}>${escapeHtml(initials(name))}</span>`;
  const img = image ? `<img referrerpolicy="no-referrer" alt="" src="${escapeHtml(image)}" loading="lazy">` : '';
  return `<span class="avatar">${img}${mono}</span>`;
}

function subline(entry: SearchEntry): string {
  const parts = [LEAGUE_LABEL[entry.league]];
  if (entry.group) parts.push(entry.group);
  if (entry.kind === 'team') {
    parts.push('Team');
    if (entry.record) parts.push(entry.record);
  } else {
    parts.push(entry.team);
    if (entry.position) parts.push(entry.position);
  }
  return parts.map(escapeHtml).join(' · ');
}

function hitMarkup(entry: SearchEntry, open: string | null): string {
  const picture = entry.kind === 'team' ? avatar(entry.logo, entry.name) : avatar(entry.headshot, entry.name, entry.logo);
  return `<li><button type="button" class="search-hit" data-search-hit="${escapeHtml(entry.key)}" aria-pressed="${entry.key === open ? 'true' : 'false'}">${picture}<span class="search-hit-copy"><span class="search-hit-name">${escapeHtml(entry.name)}</span><span class="search-hit-sub">${subline(entry)}</span></span><span class="search-league" data-league="${entry.league}">${LEAGUE_LABEL[entry.league]}</span></button></li>`;
}

function matchup(game: SearchGame): string {
  const joiner = game.home === true ? 'vs' : game.home === false ? '@' : 'vs';
  return `${escapeHtml(game.team)} ${joiner} ${escapeHtml(game.opp)}`;
}

function result(game: SearchGame): string {
  if (game.status === 'final') {
    if (game.teamScore === null || game.oppScore === null) return '<span class="chip" data-state="post">Final</span>';
    const mark = game.teamScore > game.oppScore ? 'W' : game.teamScore < game.oppScore ? 'L' : 'T';
    return `<span class="chip" data-state="post">Final</span><span class="search-score" data-result="${mark}">${mark} ${game.teamScore}–${game.oppScore}</span>`;
  }
  if (game.status === 'in_progress') return '<span class="chip" data-state="live">Live</span>';
  return `<span class="chip" data-state="pre">${escapeHtml(formatTip(game.start))}</span>`;
}

function projectionLine(game: SearchGame): string {
  const parts: string[] = [];
  if (game.league === 'nhl') {
    const team = escapeHtml(game.team);
    const opp = escapeHtml(game.opp);
    if (game.win !== null) {
      const win = Math.round(game.win * 100);
      parts.push(`<span><em>Win chances</em> ${team} ${win}% · ${opp} ${100 - win}%</span>`);
    }
    // The search index has scoring means, not individual simulated finals.
    if (game.projTeam !== null && game.projOpp !== null && (game.win === null || whole(game.projTeam) !== whole(game.projOpp))) {
      parts.push(`<span><em>Rounded avg goals</em> ${team} ${whole(game.projTeam)} · ${opp} ${whole(game.projOpp)}</span>`);
    }
  } else {
    if (game.win !== null) parts.push(`<span><em>Win</em> ${percent(game.win)}</span>`);
    if (game.projTeam !== null && game.projOpp !== null) parts.push(`<span><em>Avg points</em> ${escapeHtml(game.team)} ${projText(game.projTeam)} · ${escapeHtml(game.opp)} ${projText(game.projOpp)}</span>`);
  }
  return parts.length ? `<p class="search-proj">${parts.join('')}</p>` : '';
}

function gameHead(game: SearchGame): string {
  const where = game.competition ? `<span class="search-comp">${escapeHtml(game.competition)}</span>` : '';
  return `<div class="search-game-head"><h3>${matchup(game)}</h3><div class="search-game-state">${result(game)}</div>${where}</div>${projectionLine(game)}`;
}

function openLabel(target: OpenTarget): string {
  if (target.kind === 'sport') return `Open ${LEAGUE_LABEL[target.league]}`;
  return 'Open player sheet';
}

function openButton(target: OpenTarget | null, key: string, index: number): string {
  if (!target) return '';
  return `<button type="button" class="search-open" data-search-open="${escapeHtml(key)}" data-search-index="${index}">${escapeHtml(openLabel(target))}</button>`;
}

function statTable(all: readonly StatCell[], withActual: boolean): string {
  const stats = all.filter((cell) => cell.proj !== null || (withActual && cell.actual !== null));
  if (!stats.length) return '';
  const head = stats.map((cell) => `<th scope="col">${escapeHtml(cell.label)}</th>`).join('');
  const proj = stats.map((cell) => `<td>${projText(cell.proj)}</td>`).join('');
  const hasProj = stats.some((cell) => cell.proj !== null);
  const actual = stats.map((cell) => `<td>${actualText(cell.actual)}</td>`).join('');
  const rows = [hasProj ? `<tr><th scope="row">Sim</th>${proj}</tr>` : '', withActual ? `<tr data-actual><th scope="row">Final</th>${actual}</tr>` : ''].join('');
  if (!rows) return '';
  return `<div class="search-table-wrap"><table class="search-table"><thead><tr><th scope="col"></th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function appearanceMarkup(player: SearchPlayer, appearance: PlayerAppearance, index: number): string {
  const played = appearance.stats.some((cell) => cell.actual !== null);
  const chips: string[] = [];
  if (appearance.status) chips.push(`<span class="chip chip-out"><em>${escapeHtml(appearance.status)}</em></span>`);
  if (appearance.play !== null && appearance.play < 0.9 && appearance.game.status !== 'final') chips.push(`<span class="chip">Plays ${percent(appearance.play)}</span>`);
  if (appearance.game.status === 'final' && !played) chips.push('<span class="chip">Did not play</span>');
  return `<section class="search-game">${gameHead(appearance.game)}${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}${statTable(appearance.stats, played)}${openButton(appearance.open, player.key, index)}</section>`;
}

function lastMarkup(player: SearchPlayer): string {
  const last = player.last;
  if (!last) return '';
  if (player.appearances.some((item) => item.game.status === 'final' && item.stats.some((cell) => cell.actual !== null))) return '';
  const day = new Date(`${last.date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `<section class="search-game"><div class="search-game-head"><h3>Last game</h3><div class="search-game-state"><span class="chip" data-state="post">${escapeHtml(day)} ${last.home ? 'vs' : '@'} ${escapeHtml(last.opp)}</span></div></div>${statTable(last.stats, true).replace('>Final<', '>Line<')}</section>`;
}

function playerDetail(player: SearchPlayer): string {
  const head = `<div class="search-detail-head">${avatar(player.headshot, player.name, player.logo)}<div><h2>${escapeHtml(player.name)}</h2><p>${subline(player)} · ${escapeHtml(player.teamName)}</p></div></div>`;
  const games = player.appearances.map((appearance, index) => appearanceMarkup(player, appearance, index)).join('');
  return `${head}${games}${lastMarkup(player)}`;
}

function boxTable(rows: readonly BoxRow[], final: boolean): string {
  if (!rows.length) return '';
  const groups = new Map<string, BoxRow[]>();
  for (const row of rows) {
    const signature = row.stats.map((cell) => cell.label).join('|');
    const list = groups.get(signature) ?? [];
    list.push(row);
    groups.set(signature, list);
  }
  return [...groups.values()]
    .map((list) => {
      const value = (cell: StatCell) => (final ? cell.actual : cell.proj);
      const shown = list[0]!.stats.map((_, index) => index).filter((index) => list.some((row) => value(row.stats[index]!) !== null));
      if (!shown.length) return '';
      const head = shown.map((index) => `<th scope="col">${escapeHtml(list[0]!.stats[index]!.label)}</th>`).join('');
      const body = list
        .map((row) => {
          const cells = shown.map((index) => row.stats[index]!).map((cell) => `<td>${final ? actualText(cell.actual) : projText(cell.proj)}</td>`).join('');
          const position = row.position ? ` <span class="search-pos">${escapeHtml(row.position)}</span>` : '';
          return `<tr><th scope="row">${escapeHtml(row.name)}${position}</th>${cells}</tr>`;
        })
        .join('');
      return `<div class="search-table-wrap"><table class="search-table search-box"><thead><tr><th scope="col">${final ? 'Box score' : 'Sim'}</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
    })
    .join('');
}

function teamDetail(team: SearchTeam): string {
  const head = `<div class="search-detail-head">${avatar(team.logo, team.name)}<div><h2>${escapeHtml(team.name)}</h2><p>${subline(team)}</p></div></div>`;
  const games = team.games
    .map((game) => {
      const final = game.status === 'final' && game.box.some((row) => row.stats.some((cell) => cell.actual !== null));
      return `<section class="search-game">${gameHead(game)}${boxTable(game.box, final)}</section>`;
    })
    .join('');
  return `${head}${games}${openButton(team.open, team.key, -1)}`;
}

export function renderSearchResults(entries: readonly SearchEntry[], state: SearchState): string {
  const hits = state.query.trim().length >= 2 ? searchEntries(entries, state.query) : [];
  const opened = state.open ? (entries.find((entry) => entry.key === state.open) ?? null) : null;
  const list = state.query.trim().length < 2 ? '' : hits.length ? `<ul class="search-hits">${hits.map((entry) => hitMarkup(entry, state.open)).join('')}</ul>` : '<p class="state">No matches.</p>';
  const detail = opened ? `<div class="search-detail">${opened.kind === 'team' ? teamDetail(opened) : playerDetail(opened)}<button type="button" class="search-back" data-search-back>Back to results</button></div>` : '';
  return `<div class="search-results" data-has-detail="${opened ? 'true' : 'false'}">${list}${detail}</div>`;
}

export function renderSearch(entries: readonly SearchEntry[], state: SearchState, loading: boolean): string {
  const field = `<div class="search-bar"><label class="sr-only" for="search-input">Search players and teams</label><input id="search-input" type="search" data-search-input placeholder="Player or team" autocomplete="off" spellcheck="false" value="${escapeHtml(state.query)}"></div>`;
  const body = loading ? '<p class="state" role="status">Loading…</p>' : renderSearchResults(entries, state);
  return `<div class="search-view">${field}<div data-search-results>${body}</div></div>`;
}

/** The open target for a clicked "open" button: an appearance's, or the team's when index is -1. */
export function openTargetFor(entries: readonly SearchEntry[], key: string, index: number): OpenTarget | null {
  const entry = entries.find((item) => item.key === key);
  if (!entry) return null;
  if (entry.kind === 'team') return entry.open;
  return entry.appearances[index]?.open ?? null;
}
