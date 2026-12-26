import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { dailyFile, emptyDay, type PostedDailyPick } from '../src/daily-ledger.ts';
import { openPickCount, pickedEvents, renderPicksPage } from '../src/picks-page.ts';
import { readFileSync } from 'node:fs';
import { renderSlate } from '../src/slate.ts';
import type { RateCard, Slate } from '../src/types.ts';

const spread: PostedDailyPick = {
  category: 'spread', date: '2026-11-25', posted_at: '2026-11-25T06:05:00Z',
  eventId: '401909318', title: 'Chicago Bulls +3.5', matchup: 'CHI at CHA', projectionLabel: 'Model spread CHI +1.0',
  tip: '2026-11-26T00:00:00Z', pricedAt: '2026-11-25T06:05:00Z', book: 'Book & Co', odds: -115,
  modelProbability: 0.627, breakEven: 115 / 215, expectedReturn: 0.172, grade: 'EDGE',
  settle: { kind: 'spread', side: 'away', home_spread: -3.5, home: 'CHA', away: 'CHI' },
};
const nhl: PostedDailyPick = {
  ...spread, category: 'nhl_spread', eventId: '501', title: 'Boston Bruins -1.5', matchup: 'TOR at BOS', tip: '2026-11-26T01:00:00Z',
  settle: { kind: 'spread', side: 'home', home_spread: -1.5, home: 'BOS', away: 'TOR' },
};
const won: PostedDailyPick = {
  ...spread, date: '2026-11-24', eventId: '9', tip: '2026-11-25T00:00:00Z',
  result: { outcome: 'win', actual: 2, units: 0.8696, settled_at: '2026-11-25T04:00:00Z' },
};

const morning = new Date('2026-11-25T18:00:00Z');
const day = { ...emptyDay('2026-11-25'), picks: [spread, nhl] };
const past = { ...emptyDay('2026-11-24'), picks: [won] };
const file = dailyFile(new Map([[day.date, day], [past.date, past]]), [past.date, day.date], morning);

test('the Picks page shows every league with its record, filters by league, and folds yesterday away', () => {
  const { document } = parseHTML(renderPicksPage(file, morning, 'all'));
  assert.equal(document.querySelector('h2')?.textContent, 'Picks');
  assert.equal(document.querySelectorAll('article.daily-offer').length, 3);
  assert.deepEqual([...document.querySelectorAll('.daily-league')].map((el) => el.textContent), ['NBA spread', 'NHL puck line', 'NBA spread']);
  assert.equal(document.querySelector('.picks-record[data-main="true"] dt')?.textContent, 'All picks');
  assert.equal(document.querySelector('.picks-record[data-main="true"] strong')?.textContent, '1–0');
  assert.equal(document.querySelector('button[data-picks-league="all"]')?.getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('button[data-picks-league="nhl"] small')?.textContent, '1');
  assert.equal(document.querySelector('details.daily-past')?.hasAttribute('open'), false);
  assert.ok(document.querySelector('button[data-copy-pick="Chicago Bulls +3.5 -115 at Book & Co (CHI at CHA)"]'));

  const hockey = parseHTML(renderPicksPage(file, morning, 'nhl')).document;
  assert.deepEqual([...hockey.querySelectorAll('.daily-selection')].map((el) => el.textContent), ['Boston Bruins -1.5']);
  const football = parseHTML(renderPicksPage(file, morning, 'nfl')).document;
  assert.equal(football.querySelector('.picks-empty')?.textContent, 'No NFL picks posted yet today.');
  assert.match(renderPicksPage(null, morning, 'all', true), /Loading picks/);
});

test('the Picks page says when nothing posted today has earned a bet', () => {
  const intro = (picks: PostedDailyPick[]) => {
    const file = dailyFile(new Map([[day.date, { ...day, picks }], [past.date, past]]), [past.date, day.date], morning);
    return parseHTML(renderPicksPage(file, morning, 'all')).document.querySelector('.picks-intro p')?.textContent ?? '';
  };
  assert.match(intro([spread, nhl]), /None has a record good enough to bet on yet\.$/);
  assert.doesNotMatch(intro([spread, { ...nhl, grade: 'LEAN' }]), /good enough/);
  assert.doesNotMatch(intro([]), /good enough/);
});

test('the Picks tab counts the open picks, and game cards know which games have one', () => {
  assert.equal(openPickCount(file, morning), 2);
  assert.equal(openPickCount(file, new Date('2026-11-26T00:30:00Z')), 1);
  assert.equal(openPickCount(null, morning), 0);
  assert.deepEqual([...pickedEvents(file, morning)].sort(), ['401909318', '501']);
});

test('the NBA games list has a status filter and marks games with a pick', () => {
  const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
  const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
  const now = new Date(card.generated_at!);
  const picked = slate.games[0].event_id;
  const html = renderSlate(slate, card, now, null, {}, { filter: 'upcoming', pickEvents: new Set([picked]) });
  const { document } = parseHTML(`<div id="slate">${html}</div>`);
  const cards = [...document.querySelectorAll('.game-card')];
  assert.equal(cards.length, slate.games.length);
  assert.ok(cards.every((el) => ['upcoming', 'live', 'final'].includes(el.getAttribute('data-status') ?? '')));
  assert.equal(document.querySelector('button[data-slate-filter="upcoming"]')?.getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('button[data-slate-filter="all"] small')?.textContent, String(slate.games.length));
  assert.equal(document.querySelectorAll('.pick-badge').length, 1);
  assert.ok(document.querySelector(`[data-card-forecast="${picked}"]`));
  assert.match(document.querySelector('.slate-head')?.textContent ?? '', /Updated/);
  assert.doesNotMatch(html, /Pre-tip forecast|Card built/);
});
