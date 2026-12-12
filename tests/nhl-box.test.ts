import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import { publishedSim } from '../scripts/build-nhl-slate.ts';
import { chicagoDate, shiftChicagoDate } from '../src/date.ts';
import { nhlBoxLine, nhlGameLineValues, playNhlGame, renderNhlBox } from '../src/nhl/box.ts';
import { parseNhlSlate, renderNhlSlate, type NhlFeedGame, type NhlFeedSlate } from '../src/nhl/feed.ts';
import { defaultNhlForm, findNhlPlayer, nhlChances, nhlMarketValues, renderNhlPlayerPanel } from '../src/nhl/panel.ts';
import { band, finalMarginShares, IDENTITY_CALIBRATION, nhlSeed, planGame, publishCalibration, publishPlan, readCalibration, simulateGame, type NhlCalibration } from '../src/nhl/projection.ts';
import type { RateCard, Slate } from '../src/types.ts';
import { nhlSeason } from './helpers/nhl-season.ts';

const CALIBRATION: NhlCalibration = { ...IDENTITY_CALIBRATION, sigma: 0.15, temperature: 0.8, goal: { a: -0.05, b: 0.95 }, spread: { shots: 1.1, saves: 0.9 }, bias: { 'C:shots': 0.97 } };

/** A game card with a published plan, built the way the NHL builder builds one. */
function plannedGame(now: Date, status: NhlFeedGame['status'] = 'scheduled'): NhlFeedGame {
  const { games } = nhlSeason(30, 6, 8);
  const last = games.at(-1)!;
  const built = planGame(games, last.home.abbr, last.away.abbr, false, Date.parse(last.start_time) + 86_400_000);
  const plans = { home: publishPlan(built.home), away: publishPlan(built.away) };
  const result = simulateGame(plans.home, plans.away, false, 10_000, nhlSeed('n1'), CALIBRATION, 1.65);
  const side = (abbreviation: string, score: number | null) => ({ name: `${abbreviation} Club`, abbreviation, score, logo_url: null, color: null, alternate_color: null, record: null });
  const final = status === 'final';
  const sim = publishedSim(result.projection, null);
  if (final) {
    const shooter = sim.players.find((player) => player.position !== 'G')!;
    shooter.actual = { shots: 4, goals: 1, assists: 0, points: 1 };
  }
  return {
    id: 'n1',
    start_time: new Date(now.getTime() + (final ? -86_400_000 : 3_600_000)).toISOString(),
    status,
    away: side(last.away.abbr, final ? 2 : null),
    home: side(last.home.abbr, final ? 3 : null),
    venue: 'Home Arena',
    neutral_site: false,
    ended: final ? 'OT' : null,
    projection: null,
    projection_note: 'Simulated from box scores before puck drop.',
    sim: { ...sim, plan: { scoring: 'v5', neutral: false, home: plans.home, away: plans.away, calibration: publishCalibration(CALIBRATION), assists_per_goal: 1.65 } },
  } as NhlFeedGame;
}

function slateWith(game: NhlFeedGame, now: Date): NhlFeedSlate {
  const today = chicagoDate(now);
  return {
    sport: 'nhl',
    source: 'ESPN NHL scoreboard and box scores',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [shiftChicagoDate(today, -1), today],
    games: [game],
    later: [],
    model: { fitted: true, name: 'nhl-sim-v1', note: 'Each game is played 10,000 times.', validation: null },
  };
}

test('a published playoff plan replays sudden death with every goal, shot and save credited', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const game = plannedGame(now);
  game.sim!.plan!.postseason = true;
  const parsed = parseNhlSlate(JSON.stringify(slateWith(game, now)))!.games[0]!;
  assert.equal(parsed.sim!.plan!.postseason, true);
  const result = playNhlGame(parsed)!.result;
  assert.ok(result.projection.regulation.tie > 0);
  const plan = parsed.sim!.plan!;
  for (let draw = 0; draw < result.projection.draws; draw += 1) {
    assert.notEqual(result.raw.homeScore[draw], result.raw.awayScore[draw]);
    for (const [own, opp, score, shots] of [[plan.home, plan.away, result.raw.homeScore, result.raw.homeShots], [plan.away, plan.home, result.raw.awayScore, result.raw.awayShots]] as const) {
      const sum = (key: 'goals' | 'shots') => own.skaters.reduce((total, skater) => total + result.raw.tally.get(skater.id)![key][draw]!, 0);
      assert.equal(sum('goals'), score[draw]);
      assert.equal(sum('shots'), shots[draw]);
      const keeper = opp.goalies.map((g) => result.raw.tally.get(g.id)!).find((row) => row.active[draw])!;
      assert.ok(keeper.goals_against[draw]! <= score[draw]!);
      assert.equal(keeper.saves[draw], shots[draw]! - score[draw]!);
    }
  }
});

test('the page replays the published NHL plan with the build\'s seed, so the box score matches the card', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const game = parseNhlSlate(JSON.stringify(slateWith(plannedGame(now), now)))!.games[0]!;
  assert.ok(game.sim?.plan, 'the plan survives the parser');
  assert.equal(game.sim.plan.scoring, 'v5');
  const box = playNhlGame(game)!;
  assert.equal(Math.round(box.result.projection.home_win * 1000) / 1000, game.sim.home_win);
  assert.equal(Math.round(box.result.projection.home_goals.mean * 10) / 10, game.sim.home_goals.mean);
  assert.deepEqual(readCalibration(game.sim.plan.calibration), CALIBRATION);
  assert.equal(JSON.stringify(game.sim.plan).includes('"spread"'), false, 'the range scale travels as ranges');
  const skater = game.sim.plan.home.skaters[0]!;
  const line = nhlBoxLine(box, skater.id, skater.position, 'shots');
  assert.ok(line.p10 <= line.mean + 1 && line.mean <= line.p90);
  assert.equal(nhlGameLineValues(box, 'total').length, 10_000);
  assert.equal(playNhlGame({ ...game, sim: { ...game.sim, plan: null } }), null);
});

test('earlier NHL plans retain the pregame scoring rule and new unknown rules fail parsing', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const game = plannedGame(now, 'final');
  const plan = game.sim!.plan!;
  const current = finalMarginShares(playNhlGame(game)!.result.raw.margins);
  delete plan.scoring;
  const legacy = parseNhlSlate(JSON.stringify(slateWith(game, now)))!.games[0]!;
  const expected = simulateGame(plan.home, plan.away, plan.neutral, 10_000, nhlSeed(game.id), CALIBRATION, 1.65, false, 'v4');
  assert.deepEqual(playNhlGame(legacy)!.result.raw.margins, expected.raw.margins);
  assert.ok(current.fourPlus > finalMarginShares(expected.raw.margins).fourPlus);
  const unknown = JSON.parse(JSON.stringify(slateWith(game, now)));
  unknown.games[0].sim.plan.scoring = 'unknown';
  assert.equal(parseNhlSlate(JSON.stringify(unknown)), null);
});

test('the NHL box score lays out the score, key numbers, charts, a line check and skater and goalie tables per side', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const scheduled = plannedGame(now);
  const html = renderNhlBox(scheduled, playNhlGame(scheduled)!, now);
  assert.match(html, /<button type="button" data-nhl-back>Back to games<\/button>/);
  assert.match(html, /class="scoreboard"/);
  assert.match(html, /Most common finals in 10,000 simulations/);
  assert.match(html, /Wins include overtime and shootouts/);
  for (const block of ['nhl-box-score', 'nhl-box-charts', 'nhl-box-lines', 'nhl-box-players']) assert.match(html, new RegExp(`data-block="${block}"`));
  assert.equal((html.match(/<h3 class="stat-group-label">Skaters<\/h3>/g) ?? []).length, 2);
  assert.equal((html.match(/<h3 class="stat-group-label">Goalies<\/h3>/g) ?? []).length, 2);
  assert.match(html, /data-nhl-athlete="/);
  assert.match(html, /<svg/);
  assert.equal(/odds|moneyline|sportsbook/i.test(html), false);
  const final = plannedGame(now, 'final');
  const finalHtml = renderNhlBox(final, playNhlGame(final)!, now);
  assert.match(finalHtml, /Final\/OT: /);
  assert.match(finalHtml, /data-actual>Played 4</);
});

test('NHL games show whole goal ranges, a paired example and the frequency of large wins', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const game = plannedGame(now);
  const box = playNhlGame(game)!;
  const { projection, raw } = box.result;
  const render = (away: number[], home: number[]) => {
    raw.awayScore = Float64Array.from(away);
    raw.homeScore = Float64Array.from(home);
    raw.margins = raw.homeScore.map((h, i) => h - away[i]!);
    raw.combined = raw.homeScore.map((h, i) => h + away[i]!);
    projection.draws = home.length;
    projection.home_win = raw.margins.filter(m => m > 0).length / home.length;
    projection.home_goals = band(home);
    projection.away_goals = band(away);
    projection.margin = band(raw.margins);
    projection.combined = band(raw.combined);
    return parseHTML(renderNhlBox(game, box, now)).document;
  };
  const doc = render([2, 2, 2, 2, 3, 3, 3, 3, 3, 6], [3, 3, 3, 3, 2, 2, 2, 4, 4, 2]);
  assert.equal(doc.querySelector('.score.away')!.textContent, '40% Win chance');
  assert.equal(doc.querySelector('.score.home')!.textContent, '60% Win chance');
  assert.equal(doc.querySelector('.win-home')!.textContent, '2–4 goals');
  const finals = [...doc.querySelectorAll('.common-finals li')].map(row => row.textContent);
  const away = game.away.abbreviation;
  const home = game.home.abbreviation;
  assert.equal(doc.querySelector('[data-score-example] strong')!.textContent, `${away} 2–3 ${home}`);
  assert.deepEqual(finals, [`${away} 2–3 ${home} 40%`, `${away} 3–2 ${home} 30%`, `${away} 3–4 ${home} 20%`]);
  const tiles = [...doc.querySelectorAll('.tile-value')].map(value => value.textContent);
  assert.deepEqual(tiles.slice(0, 3), ['90%', '10%', '6']);
  assert.match(doc.querySelector('.dist-panel')!.textContent!, /Home margin · Mean within half a goal/);

  const even = render([2, 4], [4, 2]);
  assert.equal(even.querySelector('.score.home')!.textContent, '50% Win chance');
  assert.deepEqual([...even.querySelectorAll('.common-finals strong')].map(score => score.textContent), ['2–4', '4–2']);
});

test('the NHL player sheet reads a line against the draws, and a 0.5 goal line reads the card\'s calibrated chance', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const game = plannedGame(now);
  const box = playNhlGame(game)!;
  const skater = game.sim!.plan!.home.skaters[0]!;
  const found = findNhlPlayer(game, skater.id)!;
  assert.equal(found.kind, 'skater');
  const goals = nhlMarketValues(box, found, 'goals');
  const card = box.result.projection.players.find((player) => player.id === skater.id)!;
  assert.equal(nhlChances(box, found, goals, 'goals', 0.5).over, card.goal);
  const shots = nhlMarketValues(box, found, 'shots');
  const chances = nhlChances(box, found, shots, 'shots', 2.5);
  assert.ok(chances.over !== null && chances.under !== null && Math.abs(chances.over + chances.under - 1) < 1e-9);
  const form = defaultNhlForm(box, found);
  assert.equal(form.market, 'shots');
  assert.match(form.line, /\.5$/);
  const html = renderNhlPlayerPanel(game, box, skater.id, 'props', form);
  assert.match(html, /Prop Analyzer/);
  assert.match(html, /data-nhl-market="points"/);
  const goalie = game.sim!.plan!.home.goalies[0]!;
  const goalieHtml = renderNhlPlayerPanel(game, box, goalie.id, 'forecast', defaultNhlForm(box, findNhlPlayer(game, goalie.id)!));
  assert.match(goalieHtml, /data-nhl-market="saves"/);
  assert.doesNotMatch(goalieHtml, /data-nhl-market="shots"/);
});

test('an NHL card with a plan gets the Simulate button; a broken plan fails the file', () => {
  const now = new Date('2026-12-05T18:00:00Z');
  const planned = renderNhlSlate(parseNhlSlate(JSON.stringify(slateWith(plannedGame(now), now)))!, now);
  assert.match(planned, /<div class="card-actions"><button type="button" data-nhl-simulate="n1">Simulate<\/button><\/div>/);
  assert.doesNotMatch(planned, /feed-proj-score/);
  const older = slateWith(plannedGame(now), now);
  const legacy = older.games[0]!.sim!;
  delete legacy.plan;
  legacy.away_goals.mean = 2.9;
  legacy.home_goals.mean = 3.1;
  legacy.margin.mean = 0.2;
  const fallback = renderNhlSlate(parseNhlSlate(JSON.stringify(older))!, now);
  assert.doesNotMatch(fallback, /data-nhl-simulate/);
  assert.match(fallback, /feed-proj-score/);
  assert.match(fallback, /Rounded avg goals/);
  assert.match(fallback, /3 · \w+ 3/);
  assert.match(fallback, /Within 1 goal/);
  const broken = JSON.parse(JSON.stringify(slateWith(plannedGame(now), now)));
  broken.games[0].sim.plan.home.skaters[0].shotShare = 1.5;
  assert.equal(parseNhlSlate(JSON.stringify(broken)), null);
  const sneaky = JSON.parse(JSON.stringify(slateWith(plannedGame(now), now)));
  sneaky.games[0].sim.plan.calibration.spread = { shots: 1 };
  assert.equal(parseNhlSlate(JSON.stringify(sneaky)), null);
});

test('Simulate on an NHL card opens its box score in place of the games, and Back returns to them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-nhl-box-'));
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
    const session = new Map<string, string>([['simulator.sport', 'nhl']]);
    globals.sessionStorage = { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => void session.set(key, value) };
    globals.localStorage = { getItem: () => null, setItem: () => {} };
    const now = new Date();
    const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
    const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
    card.generated_at = now.toISOString();
    slate.generated_at = card.generated_at;
    delete card.model_hash;
    const planned = plannedGame(now);
    const nhl = JSON.stringify(slateWith(planned, now));
    globals.fetch = async (url: string) => {
      const text = String(url);
      const body = text.endsWith('/nhl.json') ? nhl : text.endsWith('/slate.json') ? JSON.stringify(slate) : text.endsWith('/rate-card.json') ? JSON.stringify(card) : '';
      return new Response(body, { status: body ? 200 : 404 });
    };
    globals.setInterval = () => 0;
    await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'esm', outfile: join(dir, 'app.mjs'), loader: { '.css': 'empty' }, logLevel: 'silent' });
    await import(pathToFileURL(join(dir, 'app.mjs')).href);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
    await settle();
    const games = document.querySelector<HTMLElement>('[data-region="games"]')!;
    const stage = document.querySelector<HTMLElement>('[data-region="stage"]')!;
    const button = document.querySelector<HTMLButtonElement>('[data-nhl-simulate="n1"]');
    assert.ok(button, 'the NHL card has a Simulate button');
    button.click();
    await settle();
    await settle();
    assert.equal(stage.hidden, false);
    assert.equal(games.hidden, true);
    const box = document.querySelector('#boxscore')!;
    assert.match(box.innerHTML, /<h3 class="stat-group-label">Skaters<\/h3>/);
    assert.equal(document.querySelector('.sim-screen'), null, 'the clock closes once the draws are done');
    assert.equal((focused as Element | null)?.hasAttribute('data-nhl-back'), true);
    const example = document.querySelector('[data-score-example]')!;
    const forecast = box.querySelector('.scoreboard')!.innerHTML;
    const results = playNhlGame(planned)!.result.raw;
    const next = document.querySelector<HTMLButtonElement>('[data-next-example]')!;
    for (let index = 0; index < 5; index += 1) {
      assert.equal(example.querySelector('span')!.textContent, `Simulation ${index + 1} of 10,000`);
      assert.equal(example.querySelector('strong')!.textContent, `${planned.away.abbreviation} ${results.awayScore[index]}–${results.homeScore[index]} ${planned.home.abbreviation}`);
      next.click();
    }
    assert.equal(box.querySelector('.scoreboard')!.innerHTML, forecast);

    const frame = document.querySelector<HTMLElement>('[data-region="player"]')!;
    const skaterId = planned.sim!.plan!.home.skaters[0]!.id;
    const name = document.querySelector<HTMLButtonElement>(`button[data-nhl-athlete="${skaterId}"]`);
    assert.ok(name, 'each row name is a button');
    name.click();
    assert.equal(frame.hidden, false);
    assert.match(frame.innerHTML, /Expected line/);
    assert.ok(frame.querySelector('[data-block="nhl-panel-charts"] svg'), 'the forecast draws his distribution');
    frame.querySelector<HTMLButtonElement>('[data-panel-tab="props"]')!.click();
    assert.equal(frame.querySelector<HTMLElement>('[data-panel-view="props"]')!.hidden, false);
    const line = frame.querySelector<HTMLInputElement>('[data-nhl-prop-line]')!;
    line.value = '3.5';
    line.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(frame.querySelector('[data-nhl-prop-results]')?.textContent ?? '', /Over 3\.5/);
    const odds = frame.querySelector<HTMLInputElement>('[data-nhl-prop-odds]')!;
    odds.value = '-110';
    odds.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(frame.querySelector('[data-nhl-prop-results]')?.textContent ?? '', /Break-even\s*52%/);
    frame.querySelector<HTMLButtonElement>('button[data-nhl-market="points"]')!.click();
    assert.match(frame.querySelector('[data-nhl-prop-results]')?.textContent ?? '', /Over 0\.5\s*[\d.]+%/);
    frame.querySelector<HTMLButtonElement>('[data-close]')!.click();
    assert.equal(frame.hidden, true);

    const total = document.querySelector<HTMLInputElement>('#boxscore input[data-game-line="total"]')!;
    total.value = '5.5';
    total.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(document.querySelector('#boxscore [data-line-result="total"]')?.textContent ?? '', /Above \d+%; below \d+%/);

    document.querySelector<HTMLButtonElement>('[data-nhl-back]')!.click();
    await settle();
    assert.equal(stage.hidden, true);
    assert.equal(games.hidden, false);
    assert.equal(box.innerHTML, '');
    assert.equal((focused as Element | null)?.getAttribute('data-nhl-simulate'), 'n1');

    // Switching to Projections with a box score open puts the games frame back, so the board is visible.
    document.querySelector<HTMLButtonElement>('[data-nhl-simulate="n1"]')!.click();
    await settle();
    assert.equal(stage.hidden, false);
    document.querySelector<HTMLButtonElement>('[data-desk-tab="projections"]')!.click();
    await settle();
    assert.equal(stage.hidden, true);
    assert.equal(games.hidden, false);
    assert.equal(box.innerHTML, '');
  } finally {
    globalThis.setInterval = timer;
    rmSync(dir, { recursive: true, force: true });
  }
});
