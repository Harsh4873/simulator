import { escapeHtml } from './escape.ts';

export interface GameRowSide {
  /** The team's logo markup, or an empty string where a feed carries none. */
  logo: string;
  name: string;
  /** The record, with the conference for a college team. */
  detail?: string | null;
  rank?: number | null;
  score?: number | null;
}

export interface GameRow {
  /** Classes, data attributes and style for the row. */
  attributes: string;
  away: GameRowSide;
  home: GameRowSide;
  /** False for a match listed as one side against the other, with no home team. */
  venue?: boolean;
  time: string;
  /** Shown when a pointer rests on the time. */
  timeNote?: string;
  state: 'pre' | 'live' | 'post';
  /** What to call a game that has started. One still to start shows only its time. */
  stateText?: string;
  pick?: boolean;
  /** Short facts worth a line: a neutral site, a short-handed team, a result without a score. */
  notes?: readonly (string | null | undefined | false)[];
  actions?: string;
  /** Anything that sits under the teams. */
  extra?: string;
}

/** "7:15 PM" in Central time. The zone is named once, over the list. */
export function rowClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(date);
}

function sideHtml(side: GameRowSide, role: string, won: boolean): string {
  const rank = side.rank ? `<span class="cbb-rank">${side.rank}</span> ` : '';
  const detail = side.detail ? `<span class="game-detail" data-record>${escapeHtml(side.detail)}</span>` : '';
  const score = typeof side.score === 'number' ? `<span class="game-score">${side.score}</span>` : '';
  return `<span class="game-side"${won ? ' data-won' : ''}>${side.logo}<span class="game-name">${role ? `<span class="side-role">${role}</span> ` : ''}${rank}<span class="name">${escapeHtml(side.name)}</span>${detail}</span>${score}</span>`;
}

/** One game in a sport's list: the visitors over the home team, their scores, and the time or the state beside them. */
export function gameRow(row: GameRow): string {
  const { away, home } = row;
  const scored = row.state !== 'pre' && typeof away.score === 'number' && typeof home.score === 'number';
  const awayWon = row.state === 'post' && scored && away.score! > home.score!;
  const homeWon = row.state === 'post' && scored && home.score! > away.score!;
  const shown = (side: GameRowSide) => (scored ? side : { ...side, score: null });
  const roles = row.venue === false ? ['', ''] : ['Away', 'Home'];
  const notes = (row.notes ?? []).filter((note): note is string => Boolean(note));
  const state = row.state === 'pre' ? '' : `<span class="game-state" data-state="${row.state}">${escapeHtml(row.stateText ?? (row.state === 'live' ? 'Live' : 'Final'))}</span> `;
  return `<article ${row.attributes}>
    <h2 class="game-teams">${sideHtml(shown(away), roles[0]!, awayWon)}<span class="sr-only"> ${row.venue === false ? 'against' : 'at'} </span>${sideHtml(shown(home), roles[1]!, homeWon)}</h2>
    <div class="game-side-info"><p class="game-when"${row.timeNote ? ` title="${escapeHtml(row.timeNote)}"` : ''}>${state}<span class="game-time">${escapeHtml(row.time)}</span></p>${row.pick ? '<p class="pick-badge">Pick posted</p>' : ''}${row.actions ? `<div class="card-actions">${row.actions}</div>` : ''}</div>
    ${notes.length ? `<p class="game-notes">${notes.map(escapeHtml).join('. ')}</p>` : ''}
    ${row.extra ?? ''}
  </article>`;
}
