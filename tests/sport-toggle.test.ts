import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import type { RateCard, Slate } from '../src/types.ts';

const KNOWN_DATA = [
  '/slate.json',
  '/daily.json',
  '/rate-card.json',
  '/manifest.json',
  '/health.json',
  '/picks.json',
  '/prop-calibration.json',
  '/sims/index.json',
  '/nfl.json',
  '/nhl.json',
  '/cbb.json',
  '/esports.json',
];

function nflFile(now: Date): string {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const side = { score: null, logo_url: null, color: null, alternate_color: null };
  return JSON.stringify({
    sport: 'nfl',
    source: 'ESPN NFL scoreboard',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    later: [],
    model: { fitted: false, name: 'none', note: 'Projection is not fitted.', holdout_games: null, holdout_brier: null },
    games: [{
      id: '401',
      start_time: new Date(now.getTime() + 3_600_000).toISOString(),
      status: 'scheduled',
      listed: false,
      away: { ...side, name: 'Indianapolis Colts', abbreviation: 'IND' },
      home: { ...side, name: 'Houston Texans', abbreviation: 'HOU' },
      venue: 'NRG Stadium',
      neutral_site: false,
      competition: null,
      projection: null,
      projection_note: 'Projection is not fitted.',
    }],
  });
}

function nhlFile(now: Date): string {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const side = { score: null, logo_url: null, color: null, alternate_color: null };
  const band = (mean: number) => ({ mean, p10: Math.max(0, Math.round(mean) - 2), p50: Math.round(mean), p90: Math.round(mean) + 2 });
  return JSON.stringify({
    sport: 'nhl',
    source: 'ESPN NHL scoreboard and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    later: [],
    model: { fitted: true, name: 'nhl-sim-v1', note: 'Each game is played 10,000 times.', validation: null },
    games: [{
      id: '402',
      start_time: new Date(now.getTime() + 3_600_000).toISOString(),
      status: 'scheduled',
      away: { ...side, name: 'Boston Bruins', abbreviation: 'BOS' },
      home: { ...side, name: 'Toronto Maple Leafs', abbreviation: 'TOR' },
      venue: 'Scotiabank Arena',
      neutral_site: false,
      ended: null,
      projection: { kind: 'game', away_win: 0.45, home_win: 0.55, summary: 'BOS 45.0% · TOR 55.0%' },
      projection_note: 'Simulated from box scores before puck drop.',
      sim: {
        draws: 10000,
        away_goals: band(2.9),
        home_goals: band(3.2),
        away_shots: band(28),
        home_shots: band(31),
        margin: { mean: 0.3, p10: -2, p50: 0, p90: 3 },
        combined: band(6.1),
        home_win: 0.55,
        regulation: { home: 0.45, tie: 0.21, away: 0.34 },
        players: [
          { id: '9', name: 'Auston Example', side: 'home', position: 'C', status: null, play: 1, stats: { shots: band(4.1), goals: band(0.5), assists: band(0.5), points: band(1), blocks: band(0.4) }, goal: 0.41, point: 0.66, assist: 0.4 },
          { id: '10', name: 'Keeper Example', side: 'away', position: 'G', status: null, play: 0.8, stats: { saves: band(28), goals_against: band(3) }, goal: 0, point: 0, assist: 0 },
        ],
      },
    }],
  });
}

function cbbFile(now: Date): string {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const side = { score: null, logo_url: null, color: null, alternate_color: null, record: null, rank: null };
  return JSON.stringify({
    sport: 'cbb',
    source: 'ESPN men\'s college basketball scoreboards and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    conferences: ['ACC', 'Big East', 'Big Ten', 'Big 12', 'SEC'],
    later: [],
    ratings: [],
    model: { fitted: false, name: 'none', note: 'Projection is not fitted yet: too few checked games this season.', validation: null },
    games: [{
      id: '501',
      start_time: new Date(now.getTime() + 3_600_000).toISOString(),
      status: 'scheduled',
      venue: 'Rupp Arena',
      neutral_site: false,
      conference_game: false,
      away: { ...side, id: '1', name: 'Gonzaga Bulldogs', short_name: 'Gonzaga', abbreviation: 'GONZ', conference: null },
      home: { ...side, id: '2', name: 'Kentucky Wildcats', short_name: 'Kentucky', abbreviation: 'UK', conference: 'SEC' },
      sim: null,
      note: 'Projection is not fitted yet: too few checked games this season.',
    }],
  });
}

function esportsFile(now: Date): string {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  return JSON.stringify({
    sport: 'esports',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    model: {
      name: 'esports-player-means-v1',
      fitted: true,
      note: 'Each number is the player mean on earlier games. Fewer than 8 earlier games is not fitted. No match winner and no posted line were used.',
    },
    titles: [{
      title: 'CS2',
      source: 'BO3.gg',
      matches: [{
        id: 'm1',
        start_time: new Date(now.getTime() + 3_600_000).toISOString(),
        teams: ['GamerLegion', 'BIG'],
        competition: 'Stake Ranked Episode 6',
        players: [{
          name: 'volt',
          team: 'GamerLegion',
          props: [
            { stat: 'kills', mean: 18.2, projection: { scope: 'map', mean: 18.4, p10: 12, p50: 18, p90: 25, dispersion: 1.5, maps12: { mean: 36.8, p10: 27, p50: 37, p90: 47 } }, recent: [17, 21.5, 15] },
            { stat: 'deaths', mean: null },
          ],
        }],
      }],
    }],
  });
}

test('the sport switch keeps the NBA slate and parks the other sports', async () => {
  const timer = globalThis.setInterval;
  const boots: string[] = [];
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
  async function boot(seed: string | null, feeds = true) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-sport-'));
    boots.push(dir);
    const { window, document } = parseHTML(readFileSync('index.html', 'utf8'));
    const globals = globalThis as unknown as Record<string, unknown>;
    for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLImageElement', 'HTMLDetailsElement', 'Element', 'Event']) {
      globals[key] = (window as unknown as Record<string, unknown>)[key];
    }
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
    window.scrollTo = () => {};
    globals.CSS = { escape: (value: string) => value };
    const session = new Map<string, string>();
    if (seed) session.set('simulator.sport', seed);
    const local = new Map<string, string>();
    const localKeys: string[] = [];
    globals.sessionStorage = {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => {
        session.set(key, value);
      },
    };
    globals.localStorage = {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => {
        local.set(key, value);
        localKeys.push(key);
      },
    };
    const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
    const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
    const now = new Date();
    card.generated_at = now.toISOString();
    slate.generated_at = card.generated_at;
    const chicago = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    card.date = chicago;
    slate.date = chicago;
    slate.games.forEach((game) => {
      game.date = chicago;
      game.status_state = 'pre';
      game.completed = false;
      game.start_time = new Date(now.getTime() + 3600000).toISOString();
    });
    delete card.model_hash;
    const fetched: string[] = [];
    globals.fetch = async (url: string) => {
      fetched.push(String(url));
      const ok = url.endsWith('/slate.json') || url.endsWith('/rate-card.json') || (feeds && (url.endsWith('/nfl.json') || url.endsWith('/nhl.json') || url.endsWith('/cbb.json') || url.endsWith('/esports.json')));
      const body = url.endsWith('/slate.json')
        ? JSON.stringify(slate)
        : url.endsWith('/rate-card.json')
          ? JSON.stringify(card)
          : url.endsWith('/nfl.json')
            ? nflFile(now)
            : url.endsWith('/nhl.json')
              ? nhlFile(now)
              : url.endsWith('/cbb.json')
                ? cbbFile(now)
                : url.endsWith('/esports.json')
                  ? esportsFile(now)
                  : '';
      return new Response(body, { status: ok ? 200 : 404 });
    };
    globals.setInterval = () => 0;
    await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'esm', outfile: join(dir, 'app.mjs'), loader: { '.css': 'empty' }, logLevel: 'silent' });
    await import(pathToFileURL(join(dir, 'app.mjs')).href);
    await flush();
    return { document, window, session, local, localKeys, fetched };
  }
  const key = (document: ReturnType<typeof parseHTML>['document'], window: ReturnType<typeof parseHTML>['window'], selector: string, name: string) => {
    const target = document.querySelector(selector);
    assert.ok(target, selector);
    const event = new window.Event('keydown', { bubbles: true });
    Object.assign(event, { key: name });
    target.dispatchEvent(event);
  };
  const checked = (document: ReturnType<typeof parseHTML>['document']) =>
    document.querySelector('[data-sport][aria-checked="true"]')?.getAttribute('data-sport') ?? '';
  const tab = (document: ReturnType<typeof parseHTML>['document'], sport: string) =>
    document.querySelector(`[data-sport="${sport}"]`)?.getAttribute('tabindex');
  try {
    const page = await boot(null);
    const { document } = page;
    const group = document.querySelector('.sport-switch');
    assert.equal(group?.getAttribute('role'), 'radiogroup');
    assert.equal(group?.getAttribute('aria-label'), 'Sport');
    assert.match(document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '', /NBA simulator/);
    const buttons = [...document.querySelectorAll('[data-sport]')];
    assert.deepEqual(buttons.map((button) => button.getAttribute('data-sport')), ['nba', 'cbb', 'nfl', 'nhl', 'esports']);
    assert.deepEqual(buttons.map((button) => button.getAttribute('aria-label')), ['NBA', 'College basketball', 'NFL', 'NHL', 'Esports']);
    for (const button of buttons) {
      assert.equal(button.getAttribute('type'), 'button');
      assert.equal(button.getAttribute('role'), 'radio');
      const svg = button.querySelector('svg');
      assert.ok(svg);
      assert.equal(svg.getAttribute('viewBox'), '0 0 32 32');
      assert.equal(svg.getAttribute('fill'), 'none');
      assert.equal(svg.getAttribute('stroke'), 'currentColor');
      assert.equal(svg.getAttribute('stroke-width'), '2');
      assert.equal(svg.getAttribute('aria-hidden'), 'true');
      assert.equal(button.querySelector('img'), null);
    }
    assert.equal(group?.querySelector('img'), null);
    assert.equal(/https?:/i.test(group?.innerHTML ?? ''), false);
    assert.ok(document.querySelector('button[data-event]'));
    assert.equal(checked(document), 'nba');
    assert.equal(tab(document, 'nba'), '0');
    assert.equal(tab(document, 'cbb'), '-1');
    assert.equal(tab(document, 'nfl'), '-1');
    assert.equal(tab(document, 'esports'), '-1');
    key(document, page.window, '[data-desk-tab="projections"]', 'ArrowRight');
    assert.equal(checked(document), 'nba');
    assert.ok(document.querySelector('button[data-event]'));

    key(document, page.window, '[data-sport="nba"]', 'ArrowRight');
    await flush();
    assert.equal(checked(document), 'cbb');
    assert.equal(tab(document, 'cbb'), '0');
    assert.equal(tab(document, 'nba'), '-1');
    assert.match(document.querySelector('#slate')?.textContent ?? '', /Kentucky/);
    assert.match(document.querySelector('#slate')?.textContent ?? '', /Gonzaga/);
    assert.match(document.querySelector('#slate')?.textContent ?? '', /College basketball · ACC, Big East, Big Ten, Big 12, SEC/);
    assert.equal(/not fitted yet/.test(document.querySelector('#slate')?.textContent ?? ''), false);
    assert.equal(document.querySelector('button[data-event]'), null);
    // College basketball has no Projections tab; Games, Picks and Search stay.
    assert.equal(document.querySelector('.desk-tabs')?.hasAttribute('hidden'), false);
    assert.equal(document.querySelector('[data-desk-tab="projections"]')?.hasAttribute('hidden'), true);
    assert.equal(/lean|spread|moneyline|odds/i.test(document.querySelector('#slate')?.textContent ?? ''), false);
    assert.equal(page.session.get('simulator.sport'), 'cbb');

    document.querySelector<HTMLButtonElement>('[data-sport="nfl"]')?.click();
    await flush();
    assert.match(document.querySelector('#slate')?.textContent ?? '', /Indianapolis Colts/);
    assert.match(document.querySelector('#slate')?.textContent ?? '', /Houston Texans/);
    assert.equal(/not live yet/i.test(document.querySelector('#slate')?.textContent ?? ''), false);
    assert.equal(document.querySelector('.brand .sub')?.textContent, 'Games, projections and picks');
    assert.equal(document.querySelector('button[data-event]'), null);
    assert.ok(document.querySelector('.game-card'));
    assert.equal(document.querySelector('.projection-board, [data-model-sides], .lean-row'), null);
    assert.equal(/lean|spread|moneyline|odds/i.test(document.querySelector('#slate')?.textContent ?? ''), false);
    assert.equal(document.querySelector('#projections')?.textContent, '');
    assert.equal(document.querySelector('[data-region="projections"]')?.hasAttribute('hidden'), true);
    // NFL has a Projections tab, and a sport switch opens it on Games.
    assert.equal(document.querySelector('.desk-tabs')?.hasAttribute('hidden'), false);
    assert.equal(document.querySelector('[data-desk-tab="games"]')?.getAttribute('aria-selected'), 'true');
    assert.equal(document.querySelector('[data-fresh]')?.hasAttribute('hidden'), true);
    assert.equal(document.querySelector('.foot'), null);
    assert.equal(document.querySelector('#desk')?.getAttribute('data-mode'), 'sport');
    assert.equal(page.session.get('simulator.sport'), 'nfl');
    assert.equal(page.localKeys.includes('simulator.sport'), false);
    assert.equal(checked(document), 'nfl');
    assert.equal(tab(document, 'nfl'), '0');

    key(document, page.window, '[data-sport="nfl"]', 'ArrowRight');
    await flush();
    assert.equal(checked(document), 'nhl');
    assert.equal(tab(document, 'nhl'), '0');
    assert.equal(tab(document, 'nfl'), '-1');
    assert.equal(page.session.get('simulator.sport'), 'nhl');
    const nhlText = document.querySelector('#slate')?.textContent ?? '';
    assert.match(nhlText, /Toronto Maple Leafs/);
    assert.match(nhlText, /Rounded avg goals/);
    assert.match(nhlText, /BOS 3 · TOR 3/);
    assert.match(nhlText, /Within 1 goal/);
    assert.match(nhlText, /Avg total 6 goals · shots BOS 28, TOR 31/);
    assert.doesNotMatch(nhlText, /by 0|\d\.\d/);
    assert.match(nhlText, /After 60 minutes/);
    assert.match(nhlText, /Auston Example/);
    assert.match(nhlText, /Keeper Example/);
    assert.match(nhlText, /41%/);
    assert.equal(/lean|spread|moneyline|odds/i.test(nhlText), false);
    assert.equal(document.querySelector('button[data-event]'), null);
    assert.equal(document.querySelector('#desk')?.getAttribute('data-mode'), 'sport');

    key(document, page.window, '[data-sport="nhl"]', 'ArrowRight');
    await flush();
    assert.equal(checked(document), 'esports');
    assert.equal(tab(document, 'esports'), '0');
    assert.equal(tab(document, 'nfl'), '-1');
    assert.equal(tab(document, 'nba'), '-1');
    assert.match(document.querySelector('#slate')?.textContent ?? '', /GamerLegion/);
    assert.match(document.querySelector('#slate')?.textContent ?? '', /Stake Ranked Episode 6/);
    assert.ok(document.querySelector('button[data-esp-simulate="CS2|m1"]'), 'a match card carries Simulate like the other leagues');
    assert.equal(/not fitted|10th|90th|range/i.test(document.querySelector('#slate')?.textContent ?? ''), false);
    assert.equal(document.querySelector('button[data-event]'), null);
    assert.equal(document.querySelector('[data-desk-tab="projections"]')?.closest('.desk-tabs')?.hasAttribute('hidden'), false);
    document.querySelector<HTMLButtonElement>('[data-desk-tab="projections"]')?.click();
    await flush();
    assert.match(document.querySelector('#slate')?.textContent ?? '', /volt/);
    assert.match(document.querySelector('#slate')?.textContent ?? '', /Projection\s*37/, 'a best of three reads maps 1-2');
    document.querySelector<HTMLButtonElement>('[data-desk-tab="games"]')?.click();
    await flush();
    assert.ok(document.querySelector('button[data-esp-simulate="CS2|m1"]'));
    key(document, page.window, '[data-sport="esports"]', 'ArrowLeft');
    await flush();
    assert.equal(checked(document), 'nhl');
    assert.equal(tab(document, 'nhl'), '0');
    assert.equal(tab(document, 'esports'), '-1');
    key(document, page.window, '[data-sport="nhl"]', 'ArrowLeft');
    await flush();
    assert.equal(checked(document), 'nfl');
    assert.equal(tab(document, 'nfl'), '0');
    key(document, page.window, '[data-sport="nfl"]', 'Home');
    await flush();
    assert.equal(checked(document), 'nba');
    assert.equal(tab(document, 'nba'), '0');
    assert.equal(tab(document, 'nfl'), '-1');
    assert.equal(tab(document, 'esports'), '-1');
    key(document, page.window, '[data-sport="nba"]', 'End');
    await flush();
    assert.equal(checked(document), 'esports');
    assert.equal(tab(document, 'esports'), '0');
    assert.equal(tab(document, 'nba'), '-1');
    assert.equal(document.querySelector('button[data-event]'), null);

    document.querySelector<HTMLButtonElement>('[data-sport="nba"]')?.click();
    await flush();
    assert.ok(document.querySelector('button[data-event]'));
    assert.equal(document.querySelector('.brand .sub')?.textContent, 'Games, projections and picks');
    const layout = document.querySelector<HTMLButtonElement>('[data-layout-toggle]');
    assert.ok(layout);
    layout.click();
    assert.equal(document.documentElement.dataset.layout, 'phone');
    assert.equal(page.local.get('simulator.layout'), 'phone');
    assert.equal(layout.textContent, 'Phone');
    assert.equal(layout.getAttribute('aria-pressed'), 'true');
    layout.click();
    assert.equal(document.documentElement.dataset.layout, 'laptop');
    assert.equal(page.local.get('simulator.layout'), 'laptop');
    assert.equal(layout.textContent, 'Laptop');
    assert.equal(layout.getAttribute('aria-pressed'), 'false');
    assert.equal(document.querySelector('.desk-tabs')?.hasAttribute('hidden'), false);
    assert.equal(document.querySelector('[data-fresh]')?.hasAttribute('hidden'), false);
    assert.equal(checked(document), 'nba');
    assert.equal(page.localKeys.includes('simulator.sport'), false);

    const parked = await boot('esports', false);
    assert.match(parked.document.querySelector('#slate')?.textContent ?? '', /Esports slate could not be loaded/);
    assert.equal(/not live yet/i.test(parked.document.querySelector('#slate')?.textContent ?? ''), false);
    assert.equal(parked.document.querySelector('button[data-event]'), null);
    assert.equal(parked.document.querySelector('[data-sport="esports"]')?.getAttribute('aria-checked'), 'true');
    assert.equal(parked.document.querySelector('.desk-tabs')?.hasAttribute('hidden'), false, 'esports keeps the Games and Projections tabs like the other leagues');
    assert.equal(parked.document.querySelector('[data-fresh]')?.hasAttribute('hidden'), true);
    assert.equal(parked.session.get('simulator.sport'), 'esports');
    assert.ok(parked.fetched.some((url) => url.endsWith('/slate.json')));
    assert.ok(parked.fetched.some((url) => url.endsWith('/rate-card.json')));
    assert.ok(parked.fetched.some((url) => url.endsWith('/esports.json')));
    for (const url of parked.fetched) {
      assert.ok(KNOWN_DATA.some((name) => url.endsWith(name)), url);
    }
    parked.document.querySelector<HTMLButtonElement>('[data-sport="nba"]')?.click();
    await flush();
    assert.ok(parked.document.querySelector('button[data-event]'));
  } finally {
    globalThis.setInterval = timer;
    for (const dir of boots) rmSync(dir, { recursive: true, force: true });
  }
});
