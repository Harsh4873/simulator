import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import { publishedCbbSim } from '../scripts/build-cbb-slate.ts';
import { cbbBoxLine, cbbGameLineValues, playCbbGame, renderCbbBox } from '../src/cbb/box.ts';
import {
  cbbSeed,
  expectedPoints,
  fitRatings,
  leagueRates,
  playCbbPlan,
  publishCbbCalibration,
  publishCbbLeague,
  publishCbbPlan,
  publishCbbPoints,
  readCbbCalibration,
  teamPlan,
  type Calibration,
} from '../src/cbb/model.ts';
import { cbbChances, cbbMarketValues, defaultCbbForm, findCbbPlayer, renderCbbPlayerPanel, renderCbbPropResults } from '../src/cbb/panel.ts';
import { parseCbbSlate, renderCbbSlate, type CbbCard, type CbbFeedPlan, type CbbSlate } from '../src/cbb/slate.ts';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import type { RateCard, Slate } from '../src/types.ts';
import { cbbSeason } from './helpers/cbb-season.ts';

const CALIBRATION: Calibration = {
  shared_sd: 5.5,
  side_sd: 8.5,
  temperature: 1.1,
  bias: { min: 0.98, pts: 1.02, tpm: 1.22 },
  spread: { min: 1.1, pts: 0.95, reb: 1.05, tpm: 0.3, margin: 1.02, combined: 0.98, points: 1 },
};

/** A game card with a published plan, built the way the college basketball builder builds one. */
function plannedCard(now: Date, status: CbbCard['status'] = 'scheduled', calibration: Calibration = CALIBRATION): CbbCard {
  const { games, ids, results } = cbbSeason();
  const asOf = Date.UTC(2026, 11, 10);
  const league = leagueRates(games, asOf);
  const ratings = fitRatings(results, asOf, () => false);
  const home = teamPlan(games, ids[0]!, 'T0', asOf, league);
  const away = teamPlan(games, ids[1]!, 'T1', asOf, league);
  const plan: CbbFeedPlan = {
    neutral: false,
    home_points: publishCbbPoints(expectedPoints(ratings, ids[0]!, ids[1]!, 1, () => false)),
    away_points: publishCbbPoints(expectedPoints(ratings, ids[1]!, ids[0]!, -1, () => false)),
    league: publishCbbLeague(league),
    home: publishCbbPlan(home),
    away: publishCbbPlan(away),
    calibration: publishCbbCalibration(calibration),
  };
  const final = status === 'final';
  const starter = plan.home.players[0]!;
  const benched = plan.home.players[1]!;
  // A final's box score: the home starter's line, the next home player absent.
  const box = final
    ? {
        id: 'c1',
        start_time: new Date(now.getTime() - 86_400_000).toISOString(),
        season: 2027,
        season_type: 2,
        neutral: false,
        home: { id: ids[0]!, abbr: 'T0', points: 75, players: [{ id: starter.id, name: starter.name, position: starter.position, starter: true, min: 34, pts: 21, fgm: 8, fga: 15, tpm: 2, tpa: 5, ftm: 3, fta: 4, oreb: 2, dreb: 5, ast: 4, stl: 1, blk: 0, tov: 2, pf: 2 }] },
        away: { id: ids[1]!, abbr: 'T1', points: 70, players: [] },
      }
    : undefined;
  const sim = publishedCbbSim(playCbbPlan(plan, 10_000, cbbSeed('c1')), plan, box);
  assert.ok(sim.players.some((player) => player.id === benched.id));
  const side = (id: string, abbreviation: string, score: number | null) => ({ id, name: `${abbreviation} Mascots`, short_name: abbreviation, abbreviation, score, logo_url: null, color: '#112233', alternate_color: null, record: '6-2', rank: null, conference: 'SEC' });
  return {
    id: 'c1',
    start_time: new Date(now.getTime() + (final ? -86_400_000 : 3_600_000)).toISOString(),
    status,
    venue: 'Home Arena',
    neutral_site: false,
    conference_game: true,
    away: side(ids[1]!, 'T1', final ? 70 : null),
    home: side(ids[0]!, 'T0', final ? 75 : null),
    sim,
    note: 'Simulated from results before this game.',
  };
}

function slateWith(card: CbbCard, now: Date): CbbSlate {
  const today = chicagoDate(now);
  return {
    sport: 'cbb',
    source: 'ESPN men\'s college basketball scoreboards and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [shiftChicagoDate(today, -1), today],
    conferences: ['ACC', 'Big East', 'Big Ten', 'Big 12', 'SEC'],
    games: [card],
    later: [],
    ratings: [],
    model: { fitted: true, name: 'cbb-sim-v1', note: 'Each game is played 10,000 times.', validation: null },
  };
}

test('the page replays the published college basketball plan with the build\'s seed, so the box score matches the card', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const card = parseCbbSlate(JSON.stringify(slateWith(plannedCard(now), now)))!.games[0]!;
  assert.ok(card.sim?.plan, 'the plan survives the parser');
  const box = playCbbGame(card)!;
  const projection = box.result.projection;
  assert.equal(Math.round(projection.home_win * 1000) / 1000, card.sim.home_win);
  assert.equal(Math.round(projection.home_points.mean * 10) / 10, card.sim.home_points.mean);
  assert.equal(Math.round(projection.combined.mean * 10) / 10, card.sim.combined.mean);
  for (const player of card.sim.players) {
    const replayed = projection.players.find((row) => row.id === player.id)!;
    assert.equal(Math.round(replayed.stats.pts.mean * 10) / 10, player.stats.pts.mean, player.name);
  }
  assert.deepEqual(readCbbCalibration(card.sim.plan.calibration), CALIBRATION);
  assert.equal(JSON.stringify(card.sim.plan).includes('"spread"'), false, 'the range scale travels as ranges');
  assert.equal(cbbGameLineValues(box, 'total').length, 10_000);
  assert.equal(cbbGameLineValues(box, 'margin')[0], box.result.raw.homePoints[0]! - box.result.raw.awayPoints[0]!);
  // A team's rows add up the way a box score does: 200 minutes, and its points.
  const home = card.sim.plan.home.players.filter((player) => card.sim!.players.some((row) => row.id === player.id));
  const minutes = home.reduce((sum, player) => sum + cbbBoxLine(box, player.id, 'min').mean, 0);
  assert.ok(Math.abs(minutes - 200) < 4, `minutes ${minutes}`);
  const points = card.sim.plan.home.players.reduce((sum, player) => sum + cbbBoxLine(box, player.id, 'pts').mean, 0);
  assert.ok(Math.abs(points - projection.home_points.mean) < 1e-9, `points ${points} vs ${projection.home_points.mean}`);
  assert.equal(playCbbGame({ ...card, sim: { ...card.sim, plan: null } }), null);
});

test('the college basketball box score lays out the score, key numbers, charts, a line check and a table per side', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const scheduled = plannedCard(now);
  const html = renderCbbBox(scheduled, playCbbGame(scheduled)!);
  assert.match(html, /<button type="button" data-cbb-back>Back to games<\/button>/);
  assert.match(html, /class="scoreboard"/);
  for (const block of ['cbb-box-score', 'cbb-box-charts', 'cbb-box-lines', 'cbb-box-players']) assert.match(html, new RegExp(`data-block="${block}"`));
  const { document } = parseHTML(`<div id="root">${html}</div>`);
  assert.equal(document.querySelectorAll('.team-box').length, 2);
  assert.deepEqual([...document.querySelectorAll('.team-box thead th')].slice(0, 7).map((cell) => cell.textContent), ['Player', 'MIN', 'PTS', 'REB', 'AST', '3PM', 'PRA']);
  assert.equal(document.querySelectorAll('button[data-cbb-athlete]').length, scheduled.sim!.players.length);
  assert.equal(document.querySelectorAll('tr[data-footer]').length, 2);
  assert.ok(document.querySelectorAll('svg').length >= 2);
  assert.equal(/odds|moneyline|sportsbook|10th|90th/i.test(html), false);
  const final = plannedCard(now, 'final');
  const finalHtml = renderCbbBox(final, playCbbGame(final)!);
  assert.match(finalHtml, /Final: T1 70, T0 75/);
  assert.match(finalHtml, /data-actual>Played 21</);
  assert.match(finalHtml, /data-actual>Played 34</);
  assert.match(finalHtml, /Did not play/);
});

test('college basketball shows win chances, mean points, 5th–95th ranges and exact final frequencies', () => {
  const card = plannedCard(new Date('2026-12-05T18:00:00Z'));
  const box = playCbbGame(card)!;
  const { raw, projection } = box.result;
  const { document } = parseHTML(renderCbbBox(card, box));
  for (const side of ['away', 'home'] as const) {
    const win = side === 'away' ? 1 - projection.home_win : projection.home_win;
    const points = side === 'away' ? raw.awayPoints : raw.homePoints;
    const mean = points.reduce((total, n) => total + n, 0) / points.length;
    const sorted = points.slice().sort();
    const tail = Math.round(points.length * 0.05);
    assert.equal(document.querySelector(`.score.${side}`)?.textContent, `${Math.round(win * 100)}% Win chance`);
    assert.equal(document.querySelector(`.win-${side}`)?.textContent, `${Math.round(mean)} avg points`);
    assert.equal(document.querySelector(`.interval.${side}`)?.textContent, `${sorted[tail]}–${sorted[points.length - tail - 1]} points`);
  }

  const counts = new Map<string, number>();
  raw.awayPoints.forEach((away, i) => {
    const pair = `${away}–${raw.homePoints[i]}`;
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  });
  const highest = [...counts.values()].sort((a, b) => b - a).slice(0, 3);
  const finals = [...document.querySelectorAll('.common-finals li')];
  const scores = finals.map(row => row.querySelector('strong')!.textContent!);
  assert.equal(new Set(scores).size, 3);
  assert.deepEqual(scores.map(score => counts.get(score)), highest);
  // A score occurring a few dozen times in 10,000 needs hundredths of a percent.
  const chances = highest.map(n => `${(100 * n / projection.draws).toFixed(2)}%`);
  assert.deepEqual(finals.map(row => row.querySelector('span')?.textContent), chances);
});

test('a side seen in too few box scores shows no player lines', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const card = plannedCard(now);
  const thin: CbbCard = { ...card, sim: { ...card.sim!, players: card.sim!.players.filter((player) => player.side === 'home') } };
  const html = renderCbbBox(thin, playCbbGame(thin)!);
  assert.match(html, /No player lines: too few box scores this season\./);
  assert.equal(findCbbPlayer(thin, card.sim!.plan!.away.players[0]!.id), null);
});

test('the college basketball player sheet reads a line against the draws he plays', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const card = plannedCard(now);
  const box = playCbbGame(card)!;
  const player = card.sim!.plan!.home.players[0]!;
  const found = findCbbPlayer(card, player.id)!;
  assert.equal(found.side, 'home');
  const points = cbbMarketValues(box, found, 'pts');
  assert.ok(points.length > 9000, 'a starter plays nearly every draw');
  assert.ok(points.every((value) => Number.isInteger(value) && value >= 0));
  // The card's threes scale acts on the team's threes inside the draws, so the sheet reads the draws as they are.
  const raw = box.result.raw.players.get(player.id)![4]!.filter((value) => !Number.isNaN(value));
  const threes = cbbMarketValues(box, found, 'tpm');
  assert.deepEqual(threes, Array.from(raw));
  const mean = (values: ArrayLike<number>) => Array.from(values).reduce((sum, value) => sum + value, 0) / values.length;
  const plain = playCbbGame(plannedCard(now, 'scheduled', { ...CALIBRATION, bias: {} }))!;
  const plainThrees = cbbMarketValues(plain, findCbbPlayer(card, player.id)!, 'tpm');
  assert.ok(mean(threes) > 1.1 * mean(plainThrees), `threes ${mean(threes)} vs ${mean(plainThrees)} unscaled`);
  assert.deepEqual(cbbMarketValues(box, found, 'reb'), Array.from(box.result.raw.players.get(player.id)![2]!).filter((value) => !Number.isNaN(value)), 'a stat reads the draws as they are');
  const chances = cbbChances(points, 14.5);
  assert.ok(chances.over !== null && chances.under !== null && Math.abs(chances.over + chances.under - 1) < 1e-9);
  const form = defaultCbbForm(box, found);
  assert.equal(form.market, 'pts');
  assert.match(form.line, /\.5$/);
  const html = renderCbbPlayerPanel(card, box, player.id, 'props', { ...form, odds: '-110' });
  assert.match(html, /Prop Analyzer/);
  for (const market of ['pts', 'reb', 'ast', 'tpm', 'pra', 'min']) assert.match(html, new RegExp(`data-cbb-market="${market}"`));
  assert.match(html, /Break-even/);
  assert.match(renderCbbPropResults(box, found, { ...form, line: '' }), /Add a line/);
  assert.match(renderCbbPlayerPanel(card, box, 'nobody', 'forecast', form), /This player is not in the data/);
});

test('a college basketball card with a plan gets the Simulate button; a broken plan fails the file', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const planned = renderCbbSlate(parseCbbSlate(JSON.stringify(slateWith(plannedCard(now), now)))!, now);
  assert.match(planned, /<div class="card-actions"><button type="button" data-cbb-simulate="c1">Simulate<\/button><\/div>/);
  assert.doesNotMatch(planned, /feed-proj-score/);
  assert.doesNotMatch(planned, /Baseline/);
  const baseline = slateWith(plannedCard(now), now);
  baseline.model = { ...baseline.model, fitted: false };
  const unchecked = renderCbbSlate(parseCbbSlate(JSON.stringify(baseline))!, now);
  assert.match(unchecked, /data-state="baseline">Baseline</, 'a forecast from an unchecked model is labelled');
  assert.match(unchecked, /data-cbb-simulate="c1"/, 'and still offered');
  const older = slateWith(plannedCard(now), now);
  delete older.games[0]!.sim!.plan;
  const fallback = renderCbbSlate(parseCbbSlate(JSON.stringify(older))!, now);
  assert.doesNotMatch(fallback, /data-cbb-simulate/);
  assert.match(fallback, /feed-proj-score/);
  const broken = JSON.parse(JSON.stringify(slateWith(plannedCard(now), now)));
  broken.games[0].sim.plan.home.players[0].position = 'PG';
  assert.equal(parseCbbSlate(JSON.stringify(broken)), null);
  const sneaky = JSON.parse(JSON.stringify(slateWith(plannedCard(now), now)));
  sneaky.games[0].sim.plan.calibration.spread = { pts: 1 };
  assert.equal(parseCbbSlate(JSON.stringify(sneaky)), null);
  const huge = JSON.parse(JSON.stringify(slateWith(plannedCard(now), now)));
  huge.games[0].sim.draws = 1_000_000;
  assert.equal(parseCbbSlate(JSON.stringify(huge)), null, 'the page never replays an unbounded number of draws');
});

test('Simulate on a college basketball card opens its box score in place of the games, and Back returns to them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-cbb-box-'));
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
    let focused: Element | null = null;
    window.HTMLElement.prototype.focus = function focus(this: Element) {
      focused = this;
    };
    globals.CSS = { escape: (value: string) => value };
    const session = new Map<string, string>([['simulator.sport', 'cbb']]);
    globals.sessionStorage = { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => void session.set(key, value) };
    globals.localStorage = { getItem: () => null, setItem: () => {} };
    const now = new Date();
    const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
    const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
    card.generated_at = now.toISOString();
    slate.generated_at = card.generated_at;
    delete card.model_hash;
    const planned = plannedCard(now);
    const cbb = JSON.stringify(slateWith(planned, now));
    globals.fetch = async (url: string) => {
      const text = String(url);
      const body = text.endsWith('/cbb.json') ? cbb : text.endsWith('/slate.json') ? JSON.stringify(slate) : text.endsWith('/rate-card.json') ? JSON.stringify(card) : '';
      return new Response(body, { status: body ? 200 : 404 });
    };
    globals.setInterval = () => 0;
    await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'esm', outfile: join(dir, 'app.mjs'), loader: { '.css': 'empty' }, logLevel: 'silent' });
    await import(pathToFileURL(join(dir, 'app.mjs')).href);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
    await settle();
    const games = document.querySelector<HTMLElement>('[data-region="games"]')!;
    const stage = document.querySelector<HTMLElement>('[data-region="stage"]')!;
    const button = document.querySelector<HTMLButtonElement>('[data-cbb-simulate="c1"]');
    assert.ok(button, 'the college basketball card has a Simulate button');
    button.click();
    await settle();
    await settle();
    assert.equal(stage.hidden, false);
    assert.equal(games.hidden, true);
    const box = document.querySelector('#boxscore')!;
    assert.equal(box.querySelectorAll('.team-box').length, 2);
    assert.equal(document.querySelector('.sim-screen'), null, 'the clock closes once the draws are done');
    assert.equal((focused as Element | null)?.hasAttribute('data-cbb-back'), true);

    const { awayPoints, homePoints } = playCbbGame(planned)!.result.raw;
    const forecast = box.querySelector('.scoreboard')!.innerHTML;
    for (let i = 0; i < 3; i += 1) {
      if (i) box.querySelector<HTMLButtonElement>('[data-next-example]')!.click();
      assert.equal(box.querySelector('[data-score-example] span')?.textContent, `Simulation ${i + 1} of 10,000`);
      assert.equal(box.querySelector('[data-score-example] strong')?.textContent, `T1 ${awayPoints[i]}–${homePoints[i]} T0`);
    }
    assert.equal(box.querySelector('.scoreboard')!.innerHTML, forecast);

    const frame = document.querySelector<HTMLElement>('[data-region="player"]')!;
    const playerId = planned.sim!.plan!.home.players[0]!.id;
    const name = document.querySelector<HTMLButtonElement>(`button[data-cbb-athlete="${playerId}"]`);
    assert.ok(name, 'each row name is a button');
    name.click();
    assert.equal(frame.hidden, false);
    assert.match(frame.innerHTML, /Expected line/);
    assert.ok(frame.querySelector('[data-block="cbb-panel-charts"] svg'), 'the forecast draws his distribution');
    frame.querySelector<HTMLButtonElement>('[data-panel-tab="props"]')!.click();
    assert.equal(frame.querySelector<HTMLElement>('[data-panel-view="props"]')!.hidden, false);
    const line = frame.querySelector<HTMLInputElement>('[data-cbb-prop-line]')!;
    line.value = '12.5';
    line.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(frame.querySelector('[data-cbb-prop-results]')?.textContent ?? '', /Over 12\.5/);
    const odds = frame.querySelector<HTMLInputElement>('[data-cbb-prop-odds]')!;
    odds.value = '-110';
    odds.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(frame.querySelector('[data-cbb-prop-results]')?.textContent ?? '', /Break-even\s*52%/);
    frame.querySelector<HTMLButtonElement>('button[data-cbb-market="reb"]')!.click();
    assert.equal(frame.querySelector('button[data-cbb-market="reb"]')?.getAttribute('aria-pressed'), 'true');
    assert.match(frame.querySelector<HTMLInputElement>('[data-cbb-prop-line]')?.value ?? '', /\.5$/);
    frame.querySelector<HTMLButtonElement>('button[data-cbb-nudge="0.5"]')!.click();
    assert.match(frame.querySelector<HTMLInputElement>('[data-cbb-prop-line]')?.value ?? '', /^\d+$/);
    frame.querySelector<HTMLButtonElement>('[data-close]')!.click();
    assert.equal(frame.hidden, true);

    const total = document.querySelector<HTMLInputElement>('#boxscore input[data-game-line="total"]')!;
    total.value = '140.5';
    total.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(document.querySelector('#boxscore [data-line-result="total"]')?.textContent ?? '', /Above \d+%; below \d+%/);

    document.querySelector<HTMLButtonElement>('[data-cbb-back]')!.click();
    await settle();
    assert.equal(stage.hidden, true);
    assert.equal(games.hidden, false);
    assert.equal(box.innerHTML, '');
    assert.equal((focused as Element | null)?.getAttribute('data-cbb-simulate'), 'c1');

    // A second Simulate reuses the game it already played.
    document.querySelector<HTMLButtonElement>('[data-cbb-simulate="c1"]')!.click();
    await settle();
    assert.equal(stage.hidden, false);
    // Switching sport with a box score open puts the games frame back.
    document.querySelector<HTMLButtonElement>('[data-sport="nba"]')!.click();
    await settle();
    assert.equal(stage.hidden, true);
    assert.equal(box.innerHTML, '');
  } finally {
    globalThis.setInterval = timer;
    rmSync(dir, { recursive: true, force: true });
  }
});
