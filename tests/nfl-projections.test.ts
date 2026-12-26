import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import { publishedStatBand, recentGames, serializeNflSlate } from '../scripts/build-nfl-slate.ts';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import { parseFeedSlate, type FeedGame, type FeedSlate, type FeedStat } from '../src/feed.ts';
import { playNflGame } from '../src/nfl/box.ts';
import { initialNflProjectionState, nflBoardRows, nflHookLine, renderNflProjections } from '../src/nfl/props-board.ts';
import { IDENTITY_CALIBRATION, nflSeed, planGame, publishCalibration, publishPlan, simulateGame, type Band } from '../src/nfl/projection.ts';
import type { RateCard, Slate } from '../src/types.ts';
import { season } from './helpers/nfl-season.ts';

const band = (b: Band) => ({ mean: Math.round(b.mean * 10) / 10, p10: Math.round(b.p10 * 10) / 10, p50: Math.round(b.p50 * 10) / 10, p90: Math.round(b.p90 * 10) / 10 });

/** A scheduled game with a published plan and the players the builder shows, each with his recent games. */
function boardGame(now: Date, id = 'g1', home = 'AAA', away = 'DDD'): FeedGame {
  const games = season(8);
  const asOf = Date.parse('2026-12-01T00:00:00Z');
  const built = planGame(games, home, away, false, asOf);
  const plans = { home: publishPlan(built.home), away: publishPlan(built.away) };
  const calibration = IDENTITY_CALIBRATION;
  const projection = simulateGame(plans.home, plans.away, false, 10_000, nflSeed(id), calibration).projection;
  const recent = recentGames(games, new Set(projection.players.map((player) => player.id)), asOf);
  const side = (name: string, abbreviation: string) => ({ name, abbreviation, score: null, logo_url: null, color: null, alternate_color: null });
  return {
    id,
    start_time: new Date(now.getTime() + 3_600_000).toISOString(),
    status: 'scheduled',
    listed: false,
    away: side(`${away} Team`, away),
    home: side(`${home} Team`, home),
    venue: null,
    neutral_site: false,
    competition: null,
    projection: { kind: 'game', away_win: 1 - projection.home_win, home_win: projection.home_win, summary: `${away} · ${home}` },
    projection_note: 'Simulated from box scores before kickoff.',
    sim: {
      draws: projection.draws,
      away_points: band(projection.away_points),
      home_points: band(projection.home_points),
      margin: band(projection.margin),
      combined: band(projection.combined),
      home_win: Math.round(projection.home_win * 1000) / 1000,
      players: projection.players.map((player) => ({
        id: player.id,
        name: player.name,
        side: player.side,
        position: player.position,
        status: player.status,
        play: Math.round(player.play * 1000) / 1000,
        stats: Object.fromEntries((Object.entries(player.stats) as [FeedStat, Band][]).map(([stat, value]) => [stat, publishedStatBand(stat, value)])),
        td: Math.round(player.td * 1000) / 1000,
        recent: recent.get(player.id) ?? [],
      })),
      plan: { neutral: false, home: plans.home, away: plans.away, calibration: publishCalibration(calibration) },
    },
  };
}

function slateOf(games: FeedGame[], now: Date): FeedSlate {
  const today = chicagoDate(now);
  return {
    sport: 'nfl',
    source: 'ESPN NFL scoreboard and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [shiftChicagoDate(today, -1), today],
    games,
    later: [],
    model: { fitted: true, name: 'nfl-sim-v1', note: 'Each game is played 10,000 times.', holdout_games: 103, holdout_brier: 0.213 },
  };
}

test('recent games are each player\'s latest box-score lines before kickoff, packed small and read back whole', () => {
  const games = season(8);
  const recent = recentGames(games, new Set(['AAA-wr0']), Date.parse('2026-12-01T00:00:00Z'), 5);
  const rows = recent.get('AAA-wr0')!;
  assert.equal(rows.length, 5);
  assert.ok(rows.every((row, index) => index === 0 || row.date >= rows[index - 1]!.date), 'oldest first');
  assert.ok(rows.every((row) => row.opp !== 'AAA' && row.stats.tgt >= row.stats.rec));
  // Nothing at or after kickoff is used.
  assert.equal(recentGames(games, new Set(['AAA-wr0']), 0).size, 0);

  const now = new Date('2026-11-21T18:00:00Z');
  const text = serializeNflSlate(slateOf([boardGame(now)], now));
  assert.match(text, /"recent":\[\["\d{4}-\d{2}-\d{2}","[A-Z]{3}",[01],/, 'rows are packed arrays');
  const parsed = parseFeedSlate(text, 'nfl')!;
  const receiver = parsed.games[0]!.sim!.players.find((player) => player.id === 'AAA-wr0')!;
  assert.equal(receiver.recent!.length, 8);
  assert.equal(typeof receiver.recent![0]!.stats.rec_yds, 'number');
  // A file with a malformed row is refused, and one without rows still reads.
  assert.equal(parseFeedSlate(text.replace(/"recent":\[\["/, '"recent":[["x'), 'nfl'), null);
  assert.ok(parseFeedSlate(text.replaceAll(/,"recent":\[(\[[^\]]*\],?)*\]/g, ''), 'nfl'));
});

test('the board ranks every player by projection and reads over and under from the draws once the game is drawn', () => {
  const now = new Date('2026-11-21T18:00:00Z');
  const slate = parseFeedSlate(serializeNflSlate(slateOf([boardGame(now)], now)), 'nfl')!;
  const state = { ...initialNflProjectionState(), market: 'rec_yds' as const };
  const before = nflBoardRows({ slate, now, state, box: () => null });
  assert.ok(before.length >= 4);
  assert.ok(before.every((row, index) => index === 0 || row.projection <= before[index - 1]!.projection));
  assert.ok(before.every((row) => row.over === null && row.line === nflHookLine('rec_yds', row.projection)));
  const box = playNflGame(slate.games[0]!)!;
  const after = nflBoardRows({ slate, now, state, box: () => box });
  assert.ok(after.every((row) => row.over !== null && row.under !== null && Math.abs(row.over + row.under - 1) < 1e-9));
  assert.ok(after.every((row) => row.values.length > 0));
  // A search narrows the board; quarterback stats leave receivers off it.
  assert.equal(nflBoardRows({ slate, now, state: { ...state, query: 'receiver 0' }, box: () => box }).every((row) => /Receiver 0/.test(row.player.name)), true);
  assert.ok(nflBoardRows({ slate, now, state: { ...state, market: 'pass_yds' }, box: () => box }).every((row) => row.player.position === 'QB'));
  const html = renderNflProjections({ slate, now, state: { ...state, eventId: 'g1', athleteId: 'AAA-wr0', line: '30.5' }, box: () => box });
  assert.match(html, /class="history-bars"/);
  assert.match(html, /class="prop-bars"/);
  assert.match(html, /Over 30\.5/);
});

test('NFL gets a Projections tab: a board of every player, then his distribution, recent games and line check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-nfl-proj-'));
  const timer = globalThis.setInterval;
  try {
    const { window, document } = parseHTML(readFileSync('index.html', 'utf8'));
    const globals = globalThis as unknown as Record<string, unknown>;
    for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLImageElement', 'HTMLDetailsElement', 'Element', 'Event']) {
      globals[key] = (window as unknown as Record<string, unknown>)[key];
    }
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
    window.scrollTo = () => {};
    globals.scrollTo = () => {};
    window.HTMLElement.prototype.focus = function focus() {};
    window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
    globals.CSS = { escape: (value: string) => value };
    const session = new Map<string, string>([['simulator.sport', 'nfl']]);
    globals.sessionStorage = { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => void session.set(key, value) };
    globals.localStorage = { getItem: () => null, setItem: () => {} };
    const now = new Date();
    const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
    const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
    card.generated_at = now.toISOString();
    slate.generated_at = card.generated_at;
    delete card.model_hash;
    const nfl = serializeNflSlate(slateOf([boardGame(now), boardGame(now, 'g2', 'BBB', 'CCC')], now));
    globals.fetch = async (url: string) => {
      const text = String(url);
      const body = text.endsWith('/nfl.json') ? nfl : text.endsWith('/slate.json') ? JSON.stringify(slate) : text.endsWith('/rate-card.json') ? JSON.stringify(card) : '';
      return new Response(body, { status: body ? 200 : 404 });
    };
    globals.setInterval = () => 0;
    await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'esm', outfile: join(dir, 'app.mjs'), loader: { '.css': 'empty' }, logLevel: 'silent' });
    await import(pathToFileURL(join(dir, 'app.mjs')).href);
    const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
    await settle();
    const tabs = document.querySelector<HTMLElement>('.desk-tabs')!;
    assert.equal(tabs.hidden, false, 'NFL shows the Games and Projections tabs');
    const games = document.querySelector<HTMLElement>('[data-region="games"]')!;
    const frame = document.querySelector<HTMLElement>('[data-region="projections"]')!;
    document.querySelector<HTMLButtonElement>('[data-desk-tab="projections"]')!.click();
    assert.equal(games.hidden, true);
    assert.equal(frame.hidden, false);
    assert.equal(document.querySelector('[data-desk-tab="projections"]')!.getAttribute('aria-selected'), 'true');
    const root = document.querySelector<HTMLElement>('#projections')!;
    assert.ok(root.querySelectorAll('[data-nflp-player]').length >= 8, 'every game\'s players are on the board');
    assert.equal(root.querySelectorAll('[data-nflp-game]').length, 3, 'All games plus one chip a game');
    // The draws land one game at a time and fill in over and under.
    for (let tries = 0; tries < 40 && root.querySelectorAll('.ready-dot').length < 2; tries += 1) await settle(100);
    assert.equal(root.querySelectorAll('.ready-dot').length, 2);
    assert.ok(root.querySelectorAll('.pick-card .pick-odds').length >= 8);

    root.querySelector<HTMLButtonElement>('button[data-nflp-player="AAA-wr0"]')!.click();
    const detail = root.querySelector<HTMLElement>('.nflp-detail')!;
    assert.match(detail.querySelector('.who-name')?.textContent ?? '', /AAA Receiver 0/);
    assert.ok(detail.querySelector('svg.prop-bars'), 'the simulated distribution is drawn against the line');
    assert.ok(root.querySelector('svg.history-bars'), 'his recent games are charted against the same line');
    assert.ok(root.querySelector('.gamelog-panel table'));
    const line = root.querySelector<HTMLInputElement>('[data-nflp-line]')!;
    line.value = '20.5';
    line.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(root.querySelector('[data-nflp-results]')?.textContent ?? '', /Over 20\.5/);
    assert.match(root.querySelector('.history-panel')?.textContent ?? '', /over 20\.5/);
    const odds = root.querySelector<HTMLInputElement>('[data-nflp-odds]')!;
    odds.value = '-110';
    odds.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(root.querySelector('[data-nflp-results]')?.textContent ?? '', /The price needs\s*52%/);
    root.querySelector<HTMLButtonElement>('.nflp-detail button[data-nflp-market="rec"]')!.click();
    assert.equal(root.querySelector('.nflp-detail button[data-nflp-market="rec"]')?.getAttribute('aria-pressed'), 'true');
    root.querySelector<HTMLButtonElement>('button[data-nflp-nudge="0.5"]')!.click();
    assert.match(root.querySelector('[data-nflp-results]')?.textContent ?? '', /Over \d+\.5|Over \d+/);
    root.querySelector<HTMLButtonElement>('[data-nflp-close]')!.click();
    assert.equal(root.querySelector('.nflp-detail'), null);

    const search = root.querySelector<HTMLInputElement>('[data-nflp-search]')!;
    search.value = 'BBB';
    search.dispatchEvent(new window.Event('input', { bubbles: true }));
    const names = [...root.querySelectorAll('.pick-name')].map((item) => item.textContent ?? '');
    assert.ok(names.length > 0 && names.every((name) => name.includes('BBB')));

    document.querySelector<HTMLButtonElement>('[data-desk-tab="games"]')!.click();
    assert.equal(games.hidden, false);
    assert.equal(frame.hidden, true);
    assert.ok(document.querySelector('[data-nfl-simulate="g1"]'));
  } finally {
    globalThis.setInterval = timer;
    rmSync(dir, { recursive: true, force: true });
  }
});
