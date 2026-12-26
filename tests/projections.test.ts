import { pct } from '../src/format.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import { hashCanonical, loadArchiveSummaries } from '../scripts/build-rate-card.ts';
import { availabilityHistory } from '../src/availability-history.ts';
import { percent, renderPropResults, type PropFormState } from '../src/boxscore.ts';
import { propBarsSvg } from '../src/charts.ts';
import type { ForecastArchive } from '../src/forecast-archive.ts';
import { canonical, streamCanonical } from '../src/generation.ts';
import type { CompletedEvent } from '../src/parse-summary.ts';
import {
  buildProjectionContext,
  computeHitWindows,
  computeStreak,
  unpackOnOff,
  unpackPlayerGames,
  unpackTeamAllowed,
} from '../src/projection-context.ts';
import { gradeProp, quoteProp, type PlayerSample } from '../src/props.ts';
import type { BookLine } from '../src/book-lines.ts';
import { gamePanelCalibration, type PropCalibrationCard, type PropCalibrationGroup, type PropPanelCalibration } from '../src/prop-calibration.ts';
import { buildRecord, gameLeans, leanSide, type LedgerFile, type LedgerRow } from '../src/picks.ts';
import {
  defaultMarketLine,
  gradedPropLine,
  leanPanelInner,
  leanRecordNote,
  measuredNoteHtml,
  modelChanceHtml,
  nearestHook,
  nearestHalfPoint,
  playedMean,
  playedValues,
  projectionBoardHtml,
  renderProjections,
  anchoredChance,
  defenseModeHtml,
  searchHitsHtml,
  slateBoardHtml,
  viewerLine,
  type ProjectionView,
} from '../src/projections.ts';
import { applyHealthyCalibration, calibrateHealthy, MIN_CALIBRATION_ROWS } from '../src/participation-model.ts';
import { hydrateSimulationCache, persistSimulationEntry } from '../src/simulation-cache.ts';
import { CAMEO_MINUTE_CAP, conditionalMinutes, ITERATIONS, simulate, type Simulation } from '../src/simulate.ts';
import { fitCurrentRoles, NEWCOMER_MINUTES_PRIOR } from '../src/team-model.ts';
import type { RateCard, RatePlayer, Slate } from '../src/types.ts';

const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
const game = card.games[0];
const slateGame = slate.games.find((item) => item.event_id === game.event_id);
const seed = 55;
const draws = 200;

test('played means, model chances, and priced copy stay on the prop grader', () => {
  assert.ok(slateGame);
  assert.equal(ITERATIONS, 10000);
  assert.match(readFileSync('src/main.ts', 'utf8'), /iterations:\s*ITERATIONS/);
  const simulation = simulate(game, seed, draws);
  const ranked = game.players
    .map((player) => {
      const line = [...simulation.away.players, ...simulation.home.players].find((item) => item.athlete_id === player.athlete_id);
      return { player, played: line?.expectation?.played ?? null };
    })
    .filter((item) => item.played && item.played.ptsMean > 0)
    .sort((a, b) => (b.played?.ptsMean ?? 0) - (a.played?.ptsMean ?? 0));
  const picked = ranked[0];
  assert.ok(picked?.played);
  const player = picked.player;
  const sample = simulation.playerDraws.get(player.athlete_id);
  assert.ok(sample);
  const points = playedValues(sample, 'pts');
  assert.equal(playedMean(points), picked.played.ptsMean);
  assert.equal(playedMean(playedValues(sample, 'reb')), picked.played.rebMean);
  assert.equal(playedMean(playedValues(sample, 'ast')), picked.played.astMean);
  assert.equal(playedMean(playedValues(sample, 'tpm')), picked.played.counts?.tpm);
  assert.equal(playedMean(playedValues(sample, 'pra')), picked.played.praMean);
  const line = 15.5;
  const over = gradeProp(sample, 'pts', 'over', line);
  const under = gradeProp(sample, 'pts', 'under', line);
  const overRate = over.wins / (over.wins + over.losses);
  const underRate = under.wins / (under.wins + under.losses);
  const quote = quoteProp(sample, 'pts', 'over', line, -110);
  assert.ok(quote);
  assert.equal(overRate, quote.modelProbability);
  assert.equal(underRate, quoteProp(sample, 'pts', 'under', line, -110)?.modelProbability);
  assert.ok(overRate !== null && underRate !== null);
  assert.ok(Math.abs(overRate + underRate - 1) < 1e-12);

  const form: PropFormState = {
    market: 'pts',
    side: 'over',
    line: '15.5',
    style: 'american',
    odds: '-110',
    opposite: '',
  };
  const html = renderProjections({
    slate,
    card,
    now: new Date('2026-11-02T23:00:00Z'),
    query: player.name.split(' ')[0] ?? player.name,
    eventId: game.event_id,
    athleteId: player.athlete_id,
    form,
    simulation,
    drawing: false,
    overrides: {},
  });
  const priced = renderPropResults(simulation, player.athlete_id, form, player);
  const chance = /Simulated chance<\/dt><dd>([^<]+)<\/dd>/.exec(priced)?.[1];
  assert.ok(chance);
  assert.match(priced, /<dt>Difference<\/dt><dd class="edge-up">\+\d+%<\/dd>/);
  assert.equal(chance, percent(quote.modelProbability ?? Number.NaN));
  assert.equal(html.includes(chance), true);
  // However far his own number clears the price, an uncorrected chance is never a reason to bet.
  assert.match(priced, /data-verdict="none"/);
  assert.match(priced, /No call yet/);
  assert.match(priced, /That chance is the simulation’s own, which runs too high/);
  assert.doesNotMatch(html, /vs price/);
  const chances = html.slice(html.indexOf('data-model-chances'), html.indexOf('data-prop-results'));
  assert.equal(chances.includes(chance), true);
  assert.match(html, new RegExp(player.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  for (const phrase of ['L5', 'L10', 'usage %', 'fantasy', 'per 36', 'defense rank']) {
    assert.equal(html.toLowerCase().includes(phrase.toLowerCase()), false, phrase);
  }
  const mate = teammate(game.players, player);
  assert.ok(mate);
  const chips = /data-teammates[\s\S]*?<\/div>\s*<\/div>/.exec(html)?.[0] ?? '';
  assert.match(chips, new RegExp(mate.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(chips.includes('+2.0'), false);
  assert.match(html, /<h3>Expected line<\/h3>|line-hero/);
  const simulated = [...simulation.away.players, ...simulation.home.players].find((item) => item.athlete_id === player.athlete_id);
  const share = pct(simulated?.expectation?.playRate ?? Number.NaN);
  assert.ok(html.includes(`play-meter-value">${share.replace('<', '&lt;').replace('>', '&gt;')}`) || html.includes(`play-meter-value">${share}`));
  assert.equal(html.includes('data-event='), false);
  assert.ok(slateGame);
  const homeName = slateGame.home.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const awayAbbr = slateGame.away.abbreviation.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const homeAbbr = slateGame.home.abbreviation.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(html, new RegExp(`${awayAbbr} @ ${homeAbbr}`));
  assert.match(html, new RegExp(`at ${homeName}`));
  assert.equal(html.includes('data-block-toggle="proj-leans" data-event'), false);

  const half = nearestHalfPoint(points);
  assert.ok(half >= 0);
  assert.equal(Math.round(half * 2), half * 2);
  assert.equal(viewerLine('dd', points), 0.5);
  assert.equal(viewerLine('td', points), 0.5);
  assert.equal(modelChanceHtml(sample, 'pts', '').includes('%'), false);
  assert.equal(modelChanceHtml(sample, 'pts', '15.25').includes('%'), false);
  assert.equal(modelChanceHtml(sample, 'pts', '-3').includes('%'), false);
  const bars = propBarsSvg(points, line, 'Points');
  assert.match(bars, /class="bar (over|under|push|plain)"/);
  assert.match(bars, /preserveAspectRatio="xMidYMid meet"/);
  assert.equal(bars.includes('preserveAspectRatio="none"'), false);
  assert.match(bars, /viewBox="0 0 320 132"/);
  assert.equal(bars.includes('bar high'), false);
  assert.equal(bars.includes('bar low'), false);
  assert.equal(bars.includes('class="split"'), false);
});

test('the detail chart axis keeps the middle of the simulations and still shows the line', () => {
  const values = [0, ...Array.from({ length: 200 }, () => 12), 40];
  const centered = propBarsSvg(values, 11.5, 'Points');
  assert.match(centered, /<text class="tick" x="2" y="124">12<\/text>/);
  assert.match(centered, /<text class="tick" x="318" y="124" text-anchor="end">12<\/text>/);
  assert.equal(centered.includes('>0<'), false);
  assert.equal(centered.includes('>40<'), false);
  const wideLine = propBarsSvg(values, 25.5, 'Points');
  assert.match(wideLine, /text-anchor="end">26<\/text>/);
  assert.match(wideLine, /class="prop-line"/);
});

test('search lists every matching player, and an invalid opposite hides the board edge', () => {
  assert.ok(slateGame);
  const needle = 'a';
  let expected = 0;
  for (const rate of card.games) {
    if (!slate.games.some((item) => item.event_id === rate.event_id)) continue;
    for (const player of rate.players) if (player.name.toLowerCase().includes(needle)) expected += 1;
  }
  assert.ok(expected > 12);
  const hits = searchHitsHtml(slate, card, needle);
  assert.equal(hits.match(/data-projection-player=/g)?.length ?? 0, expected);
  assert.equal(hits.includes('more matches'), false);

  const simulation = simulate(game, seed, draws);
  const player = game.players.find((item) => item.name === 'Shai Gilgeous-Alexander') ?? game.players[0];
  const base: PropFormState = { market: 'pts', side: 'over', line: '15.5', style: 'american', odds: '-110', opposite: '' };
  const view = (form: PropFormState): ProjectionView => ({
    slate,
    card,
    now: new Date('2026-11-02T23:00:00Z'),
    query: '',
    eventId: game.event_id,
    athleteId: player.athlete_id,
    form,
    simulation,
    drawing: false,
    overrides: {},
  });
  const board = (html: string) => {
    const start = html.indexOf('data-projection-board');
    return html.slice(start, html.indexOf('</section>', start));
  };
  const open = renderProjections(view(base));
  const closed = renderProjections(view({ ...base, opposite: 'nope' }));
  const kept = renderProjections(view({ ...base, opposite: '-120' }));
  // With no correction for the stat, no card says how far a chance is from the price.
  for (const html of [open, closed, kept]) assert.doesNotMatch(board(html), /vs price/);
  assert.match(closed, /The opposite-side price is invalid/);
  assert.equal(closed.includes('<dt>Difference</dt>'), false);
  const idle = renderProjections({ ...view(base), simulation: null, drawing: false });
  const busy = renderProjections({ ...view(base), simulation: null, drawing: true });
  assert.equal(idle.includes('Simulating'), false);
  assert.match(idle, /Not simulated yet/);
  assert.match(busy, /data-projection-status>Simulating/);
  const cached = renderProjections({ ...view(base), drawing: true });
  assert.match(cached, /line-hero/);
  assert.equal(cached.includes('data-projection-status>Simulating'), false);
});

function teammate(players: RatePlayer[], player: RatePlayer): RatePlayer | undefined {
  return players
    .filter((item) => item.team_id === player.team_id && item.athlete_id !== player.athlete_id)
    .sort((a, b) => b.minutes_mean - a.minutes_mean)[0];
}

test('projection_context renders verified historical hit windows, reconstructed on/off splits, and positional defense', () => {
  const star = game.players.find((item) => item.team_id === game.home_team_id && item.minutes_mean > 25) ?? game.players[0];
  const homeRoster = game.players.filter((item) => item.team_id === star.team_id && !item.replacement_level).slice(0, 6);
  const awayRoster = game.players.filter((item) => item.team_id !== star.team_id && !item.replacement_level).slice(0, 5);
  assert.ok(homeRoster.length >= 6 && awayRoster.length >= 5);
  const mateA = homeRoster.find((p) => p.athlete_id !== star.athlete_id)!;
  const bench = homeRoster.filter((p) => p.athlete_id !== star.athlete_id && p.athlete_id !== mateA.athlete_id)[3]!;

  // Build 6 completed regular-season games with reconciled play-by-play where mateA plays Q1/Q3 with star and sits Q2/Q4 while star plays.
  const events: CompletedEvent[] = Array.from({ length: 6 }, (_, idx) => {
    const pts = idx < 3 ? 28 : 18;
    const isHome = idx % 2 === 0;
    const homeId = isHome ? star.team_id : game.away_team_id;
    const awayId = isHome ? game.away_team_id : star.team_id;
    const homeStarters = homeRoster.slice(0, 5);
    const players = [
      ...homeStarters.map((p, i) => ({
        athlete_id: p.athlete_id,
        team_id: star.team_id,
        starter: true,
        minutes: p.athlete_id === star.athlete_id ? 48 : p.athlete_id === mateA.athlete_id ? 24 : 48,
        fgm: p.athlete_id === star.athlete_id ? pts / 2 : 4,
        fga: p.athlete_id === star.athlete_id ? 18 : 8,
        tpm: 0,
        tpa: 2,
        ftm: 0,
        fta: p.athlete_id === star.athlete_id ? 4 : 0,
        reb: p.athlete_id === star.athlete_id ? 9 : 5,
        ast: p.athlete_id === star.athlete_id ? 6 : 3,
        pts: p.athlete_id === star.athlete_id ? pts : 8 + i,
        stl: 1,
        blk: 1,
        tov: p.athlete_id === star.athlete_id ? 2 : 1,
        orb: 2,
        drb: p.athlete_id === star.athlete_id ? 7 : 3,
      })),
      {
        athlete_id: bench.athlete_id,
        team_id: star.team_id,
        starter: false,
        minutes: 24,
        fgm: 3,
        fga: 6,
        tpm: 0,
        tpa: 1,
        ftm: 0,
        fta: 0,
        reb: 4,
        ast: 2,
        pts: 6,
        stl: 0,
        blk: 0,
        tov: 1,
        orb: 1,
        drb: 3,
      },
      ...awayRoster.map((p) => ({
        athlete_id: p.athlete_id,
        team_id: game.away_team_id,
        starter: true,
        minutes: 48,
        fgm: 9,
        fga: 18,
        tpm: 2,
        tpa: 6,
        ftm: 2,
        fta: 2,
        reb: 8,
        ast: 5,
        pts: 22,
        stl: 1,
        blk: 1,
        tov: 2,
        orb: 2,
        drb: 6,
      })),
    ];
    const starPtsTotal = players.filter((p) => p.team_id === star.team_id).reduce((s, p) => s + p.pts, 0);
    const oppPtsTotal = 110;
    const hPts = isHome ? starPtsTotal : oppPtsTotal;
    const aPts = isHome ? oppPtsTotal : starPtsTotal;
    let seq = 1;
    let curH = 0;
    let curA = 0;
    const plays: NonNullable<CompletedEvent['play_history']>['plays'] = [];
    const addScore = (period: number, seconds: number, team: string, shooter: string, amount: 2 | 3) => {
      if (team === homeId) curH += amount;
      else curA += amount;
      plays.push({
        id: `e${idx}_${seq}`,
        sequence: seq++,
        period,
        seconds,
        type: 'Jump Shot',
        team,
        athletes: [shooter],
        home: curH,
        away: curA,
        attempt: amount,
        made: true,
        trip_attempt: null,
        trip_size: null,
        wallclock: null,
      });
    };
    const addMiss = (period: number, seconds: number, team: string, shooter: string) => {
      plays.push({
        id: `e${idx}_${seq}`,
        sequence: seq++,
        period,
        seconds,
        type: 'Missed Jump Shot',
        team,
        athletes: [shooter],
        home: curH,
        away: curA,
        attempt: 2,
        made: false,
        trip_attempt: null,
        trip_size: null,
        wallclock: null,
      });
    };
    // Period 1 & 3: mateA ON with star (each starter listed via active play so Q2/Q3/Q4 starters resolve uniquely).
    for (const period of [1, 2, 3, 4]) {
      const lineup = period % 2 === 1 ? homeStarters : homeStarters.map((p) => (p.athlete_id === mateA.athlete_id ? bench : p));
      lineup.forEach((p, k) => addMiss(period, 700 - k * 5, star.team_id, p.athlete_id));
      awayRoster.forEach((p, k) => addMiss(period, 660 - k * 5, game.away_team_id, p.athlete_id));
      // When mateA is OFF (Q2/Q4), give star extra shots so usage clearly increases off-court.
      const starShots = period % 2 === 0 ? 6 : 2;
      for (let s = 0; s < starShots; s += 1) addMiss(period, 500 - s * 10, star.team_id, star.athlete_id);
      for (let s = 0; s < 4; s += 1) addMiss(period, 400 - s * 10, star.team_id, lineup[lineup.length - 1].athlete_id);
    }
    while (curH < hPts) addScore(4, 20, homeId, homeId === star.team_id ? star.athlete_id : awayRoster[0].athlete_id, hPts - curH >= 3 && (hPts - curH) % 2 === 1 ? 3 : 2);
    while (curA < aPts) addScore(4, 15, awayId, awayId === star.team_id ? star.athlete_id : awayRoster[0].athlete_id, aPts - curA >= 3 && (aPts - curA) % 2 === 1 ? 3 : 2);
    plays.push({
      id: `e${idx}_end`,
      sequence: seq++,
      period: 4,
      seconds: 0,
      type: 'End Game',
      team: null,
      athletes: [],
      home: hPts,
      away: aPts,
      attempt: 0,
      made: false,
      trip_attempt: null,
      trip_size: null,
      wallclock: `2026-10-${20 + idx}T04:00:00Z`,
    });
    return {
      event_id: `hist-${idx}`,
      start_time: `2026-10-${20 + idx}T01:30:00Z`,
      season: 2027,
      season_type: 2,
      neutral: false,
      periods: 4,
      home_team_id: homeId,
      away_team_id: awayId,
      home_pts: hPts,
      away_pts: aPts,
      players,
      play_history: {
        version: 1,
        status: 'complete',
        reason: null,
        final_reconciled: true,
        final_observed_at: `2026-10-${20 + idx}T04:00:00Z`,
        venue: { id: null, latitude: null, longitude: null, timezone: null },
        plays,
      },
    };
  });

  const enrichedCard: RateCard = structuredClone(card);
  enrichedCard.projection_context = buildProjectionContext({
    events,
    slate,
    games: [enrichedCard.games[0]],
    activeSeason: 2027,
  });

  const starEntry = enrichedCard.projection_context.players[star.athlete_id];
  assert.ok(starEntry);
  const unpackedGames = unpackPlayerGames(starEntry.games);
  assert.equal(unpackedGames.length, 6);
  // First 3 games had 28 pts, last 3 games had 18 pts -> at line 22.5 over: L5 is 2/5 (40%), SEASON is 3/6 (50%), streak is 3 unders!
  const windows = computeHitWindows(unpackedGames, 'pts', 'over', 22.5, 2027, game.away_team_id);
  assert.equal(windows.find((w) => w.key === 'L5')?.grade.wins, 2);
  assert.equal(windows.find((w) => w.key === 'L5')?.grade.decided, 5);
  assert.equal(windows.find((w) => w.key === 'HOME')?.grade.wins, 2);
  assert.equal(windows.find((w) => w.key === 'HOME')?.grade.decided, 3);
  assert.equal(windows.find((w) => w.key === 'AWAY')?.grade.wins, 1);
  assert.equal(windows.find((w) => w.key === 'AWAY')?.grade.decided, 3);
  assert.equal(windows.find((w) => w.key === 'SEASON')?.grade.wins, 3);
  assert.equal(windows.find((w) => w.key === 'H2H')?.grade.wins, 3);
  assert.equal(windows.some((w) => w.label === 'L15' || w.label === 'L20'), false);
  assert.deepEqual(computeStreak(unpackedGames, 'pts', 22.5), { count: 3, kind: 'under' });

  const onOff = unpackOnOff(starEntry.on_off);
  assert.ok(onOff);
  assert.equal(onOff.games, 6);
  const mateSplit = onOff.splits.find((s) => s.mate_id === mateA.athlete_id);
  assert.ok(mateSplit, 'mateA should have >= 20 min on and off');
  assert.equal(mateSplit.on[0], 144);
  assert.equal(mateSplit.off[0], 144);
  assert.ok(mateSplit.off[1] > mateSplit.on[1], 'usage should increase when mateA is off the floor');

  const oppDef = enrichedCard.projection_context.teams[game.away_team_id];
  assert.ok(oppDef);
  assert.equal(oppDef.games, 6);
  assert.ok(unpackTeamAllowed(oppDef, 'pts', 'all')[0] > 0);

  const listed = enrichedCard.games[0].players.find((p) => p.athlete_id === mateA.athlete_id);
  assert.ok(listed);
  listed.injury_status = 'out';
  listed.injury_note = 'Left knee inflammation — out Friday.';
  listed.injury_reported_at = '2026-11-02T18:00:00Z';
  const simulation = simulate(enrichedCard.games[0], seed, draws);
  const form: PropFormState = { market: 'pts', side: 'over', line: '22.5', style: 'american', odds: '-110', opposite: '' };
  const html = renderProjections({
    slate,
    card: enrichedCard,
    now: new Date('2026-11-02T23:00:00Z'),
    query: '',
    eventId: game.event_id,
    athleteId: star.athlete_id,
    form,
    simulation,
    drawing: false,
    overrides: { [mateA.athlete_id]: 'out' },
  });

  assert.match(html, /Who he shares the floor with/i);
  assert.match(html, /3 unders/);
  assert.match(html, /40%/);
  assert.match(html, />Home</);
  assert.equal(html.includes('>L15<') || html.includes('>L20<'), false);
  assert.match(html, /Injury report/);
  assert.match(html, /Left knee inflammation/);
  assert.match(html, /Game log/i);
  assert.match(html, /Per minute/i);
  assert.equal(html.toLowerCase().includes('fantasy'), false);
});

test('streamCanonical and loadArchiveSummaries match in-memory equivalents without large string or archive retention', () => {
  const sampleObj = {
    z: [1, undefined, null, true, false, 'hello "world"', { b: 2, a: 1, skip: undefined }],
    a: { nested: Array.from({ length: 4000 }, (_, i) => ({ k: `k${i}`, v: i })) },
  };
  let joined = '';
  let chunks = 0;
  streamCanonical(sampleObj, (chunk) => {
    joined += chunk;
    chunks += 1;
  });
  const direct = canonical(sampleObj);
  assert.equal(joined, direct);
  assert.ok(chunks >= 2, 'large canonical output streams across multiple bounded chunks');
  assert.equal(hashCanonical(sampleObj), createHash('sha256').update(direct).digest('hex'));

  // Build isolated forecast-archive snapshots on disk and confirm streaming reader matches availabilityHistory(allArchives).
  const dir = mkdtempSync(join(tmpdir(), 'sim-archive-stream-'));
  try {
    const dayDir = join(dir, '2026-11-02');
    mkdirSync(dayDir, { recursive: true });
    const baseSlate: Slate = structuredClone(slate);
    const baseCard: RateCard = structuredClone(card);
    const targetGame = baseSlate.games[0];
    const targetRate = baseCard.games.find((g) => g.event_id === targetGame.event_id)!;
    const tipMs = Date.parse(targetGame.start_time);
    const earlyAt = new Date(tipMs - 7200_000).toISOString();
    const lateAt = new Date(tipMs - 1800_000).toISOString();

    const makeArchive = (generatedAt: string, outAthleteId?: string): ForecastArchive => {
      const s: Slate = { ...structuredClone(baseSlate), generated_at: generatedAt, games: [structuredClone(targetGame)] };
      const c: RateCard = { ...structuredClone(baseCard), generated_at: generatedAt, games: [structuredClone(targetRate)] };
      return {
        slate: s,
        card: c,
        source_lineage: {
          input_hash: c.input_hash!,
          model_hash: c.model_hash!,
          maximum_event_start: '2026-11-01T05:00:00Z',
          training_event_ids: [],
          roster: targetRate.players.map((p) => ({
            athlete_id: p.athlete_id,
            name: p.name,
            team_id: p.team_id,
            position: p.position || 'G',
          })),
          injuries: outAthleteId ? [{ athlete_id: outAthleteId, status: 'out', reported_at: earlyAt }] : [],
        },
      };
    };

    const a1 = makeArchive(earlyAt);
    const a2 = makeArchive(lateAt, targetRate.players[0].athlete_id);
    writeFileSync(join(dayDir, '01-early.json'), JSON.stringify(a1));
    writeFileSync(join(dayDir, '02-late.json'), JSON.stringify(a2));

    const completed: CompletedEvent = {
      event_id: targetGame.event_id,
      start_time: targetGame.start_time,
      season: 2027,
      season_type: 2,
      neutral: false,
      periods: 4,
      home_team_id: targetRate.home_team_id,
      away_team_id: targetRate.away_team_id,
      home_pts: 110,
      away_pts: 105,
      players: targetRate.players.slice(1, 11).map((p) => ({
        athlete_id: p.athlete_id,
        team_id: p.team_id,
        minutes: 24,
        fgm: 4,
        fga: 8,
        tpm: 1,
        tpa: 3,
        ftm: 2,
        fta: 2,
        reb: 4,
        ast: 3,
        pts: 11,
      })),
      play_history: {
        version: 1,
        status: 'complete',
        reason: null,
        final_reconciled: true,
        final_observed_at: new Date(tipMs + 9000_000).toISOString(),
        venue: { id: null, latitude: null, longitude: null, timezone: null },
        plays: [],
      },
    };
    const cutoff = new Date(tipMs + 20_000_000).toISOString();
    const expected = availabilityHistory([a1, a2], [completed], cutoff);
    const streamed = loadArchiveSummaries(dir, [completed], cutoff);
    assert.ok(expected.length > 0);
    assert.deepEqual(streamed.availability, expected);
    assert.ok(streamed.archivedPositions.size > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DOM interactions on #projections drive search, markets, history splits, on/off mates, defense tabs, and lineup overrides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-proj-dom-'));
  const { window, document } = parseHTML(readFileSync('index.html', 'utf8'));
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of [
    'window',
    'document',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLImageElement',
    'HTMLDetailsElement',
    'Element',
    'Event',
  ]) {
    globals[key] = (window as unknown as Record<string, unknown>)[key];
  }
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  window.scrollTo = () => {};
  const loc = { hash: '#projections' };
  Object.defineProperty(window, 'location', { configurable: true, value: loc });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: loc });
  globals.CSS = { escape: (x: string) => x };
  const store = new Map<string, string>();
  globals.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const timer = globalThis.setInterval;
  globals.setInterval = () => 0;

  const domCard = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
  const domSlate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
  const now = new Date();
  domCard.generated_at = now.toISOString();
  domSlate.generated_at = domCard.generated_at;
  const chicago = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  domCard.date = chicago;
  domSlate.date = chicago;
  domSlate.games.forEach((g) => {
    g.date = chicago;
    g.status_state = 'pre';
    g.completed = false;
    g.start_time = new Date(now.getTime() + 3600000).toISOString();
  });
  delete domCard.model_hash;

  // Attach synthetic historical games + on/off splits for game 0 so every panel renders in DOM.
  const g0 = domCard.games[0];
  const star = g0.players.find((p) => p.team_id === g0.home_team_id && p.minutes_mean > 25) ?? g0.players[0];
  const homeFive = g0.players.filter((p) => p.team_id === star.team_id && !p.replacement_level).slice(0, 6);
  const awayFive = g0.players.filter((p) => p.team_id !== star.team_id && !p.replacement_level).slice(0, 5);
  const histEvents: CompletedEvent[] = [0, 1].map((idx) => ({
    event_id: `dom-h-${idx}`,
    start_time: `2026-10-${25 + idx}T01:00:00Z`,
    season: 2027,
    season_type: 2,
    neutral: false,
    periods: 4,
    home_team_id: idx === 0 ? star.team_id : g0.away_team_id,
    away_team_id: idx === 0 ? g0.away_team_id : star.team_id,
    home_pts: 100,
    away_pts: 100,
    players: [
      ...homeFive.slice(0, 5).map((p) => ({
        athlete_id: p.athlete_id,
        team_id: star.team_id,
        starter: true,
        minutes: 48,
        fgm: 10,
        fga: 20,
        tpm: 0,
        tpa: 2,
        ftm: 0,
        fta: 2,
        reb: 9,
        ast: 6,
        pts: 20,
        stl: 1,
        blk: 1,
        tov: 2,
        orb: 2,
        drb: 7,
      })),
      ...awayFive.map((p) => ({
        athlete_id: p.athlete_id,
        team_id: g0.away_team_id,
        starter: true,
        minutes: 48,
        fgm: 10,
        fga: 20,
        tpm: 0,
        tpa: 2,
        ftm: 0,
        fta: 2,
        reb: 7,
        ast: 4,
        pts: 20,
        stl: 1,
        blk: 1,
        tov: 2,
        orb: 2,
        drb: 5,
      })),
    ],
  }));
  domCard.projection_context = buildProjectionContext({
    events: histEvents,
    slate: domSlate,
    games: [g0],
    activeSeason: 2027,
  });

  const simResult = simulate(g0, 55, 80);
  let workers = 0;
  class FakeWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor() {
      workers += 1;
    }
    postMessage() {
      queueMicrotask(() => this.onmessage?.({ data: { result: simResult } }));
    }
    terminate() {}
  }
  globals.Worker = FakeWorker;
  // Published with the card: one posted line the star cannot reach, the lean it makes, and a record where unders
  // that claimed a large edge have been beating the price.
  const postedAt = new Date(now.getTime() - 1800000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const starPoints = playedValues(simResult.playerDraws.get(star.athlete_id)!, 'pts');
  const underShare = (line: number) => starPoints.filter((value) => value < line).length / starPoints.length;
  // The first half point where about two thirds of the simulated games stay under: a 10-to-20-point claim at -110.
  let starLine = 0.5;
  while (underShare(starLine) - 110 / 210 < 0.1) starLine += 1;
  assert.ok(underShare(starLine) - 110 / 210 < 0.24, `under claim ${underShare(starLine) - 110 / 210}`);
  const domPicks = {
    schema_version: 1,
    generated_at: domCard.generated_at,
    input_hash: domCard.input_hash ?? null,
    model_hash: null,
    built_at: domCard.generated_at,
    book: 'DraftKings',
    lines: { [g0.event_id]: [[star.athlete_id, 'pts', starLine, -112, -110, postedAt]] },
    leans: [
      {
        event_id: g0.event_id,
        athlete_id: star.athlete_id,
        name: star.name,
        matchup: 'AWY @ HME',
        tip: domSlate.games[0].start_time,
        market: 'pts',
        line: starLine,
        over_odds: -112,
        under_odds: -110,
        book: 'DraftKings',
        priced_at: postedAt,
        side: 'under',
        model: underShare(starLine),
        need: 110 / 210,
        claimed: underShare(starLine) - 110 / 210,
        calibrationMethod: 'temperature',
        projection: 20,
        minutes: 33,
        play: 0.98,
      },
    ],
    record: buildRecord([
      recordFile('2026-10-30', 'live', [
        { p: 0.3, over: 100, under: -120, line: 10.5, actual: 8, count: 180 },
        { p: 0.3, over: 100, under: -120, line: 10.5, actual: 13, count: 120 },
      ]),
    ]),
  };
  // A map that leaves the chance alone: the lean the browser works out below is a corrected one, as a listed lean must be.
  const dayBefore = (days: number) => new Date(Date.parse(`${chicago}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  const domMaps = {
    schema_version: 1,
    groups: { points: { group: 'points', method: 'temperature', status: 'fitted', model_version: domCard.model_version!, fitted_through: dayBefore(2), validated_through: dayBefore(1), params: { method: 'temperature', temperature: 1 }, w: 1 } },
  };
  globals.fetch = async (url: string) => {
    const body = url.endsWith('/slate.json') ? JSON.stringify(domSlate) : url.endsWith('/rate-card.json') ? JSON.stringify(domCard) : url.endsWith('/picks.json') ? JSON.stringify(domPicks) : url.endsWith('/prop-calibration.json') ? JSON.stringify(domMaps) : '';
    return new Response(body, { status: body ? 200 : 404 });
  };

  const flush = () => new Promise((r) => setTimeout(r, 25));
  try {
    await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'esm', outfile: join(dir, 'app.mjs'), loader: { '.css': 'empty' }, logLevel: 'silent' });
    await import(pathToFileURL(join(dir, 'app.mjs')).href);
    await flush();

    assert.equal(document.querySelector('#desk')?.getAttribute('data-mode'), 'projections');
    // The published lean is on the page before any game is simulated here, with its measured record beside it.
    const sides = () => document.querySelector('[data-model-sides]')?.textContent ?? '';
    assert.match(sides(), /Top leans/);
    assert.ok(sides().includes(star.name));
    assert.ok(sides().includes(`Under ${starLine} points, -110`));
    assert.doesNotMatch(sides(), /Leans this strong/);
    assert.equal(document.querySelector('[data-lean-column="over"]'), null, 'a side with nothing to list is left out');
    assert.match(sides(), /On its own, the simulation’s picks have hit 60\.0% since Oct 30 and needed 54\.5%\./);
    assert.doesNotMatch(sides(), /Record: 300 graded leans/);
    assert.equal(workers, 0);
    // The board opens on every game at once. With a posted line on the slate it lists the players who have one, as a
    // card with his photo, the posted line and its book, before any game has been drawn here.
    assert.equal(document.querySelector('button[data-projection-all]')?.getAttribute('aria-pressed'), 'true');
    const starCard = () => document.querySelector<HTMLButtonElement>(`[data-projection-board] button[data-projection-player="${star.athlete_id}"]`);
    assert.ok(starCard(), 'the star with a posted line is on the every-game board');
    assert.equal(document.querySelectorAll('[data-projection-board] .pick-card').length, 1);
    assert.ok(starCard()!.querySelector('.avatar img'), 'each card carries the headshot');
    assert.equal(starCard()!.querySelector('.line-posted')?.textContent, String(starLine));
    assert.match(document.querySelector('[data-projection-board]')?.textContent ?? '', /\d+ games still being simulated/);
    // Picking a game shows that game's whole roster, and All games brings the every-game board back.
    document.querySelector<HTMLButtonElement>(`button[data-projection-game="${domSlate.games[1]!.event_id}"]`)?.click();
    await flush();
    assert.equal(document.querySelector(`button[data-projection-game="${domSlate.games[1]!.event_id}"]`)?.getAttribute('aria-pressed'), 'true');
    assert.ok(document.querySelectorAll('[data-projection-board] .pick-card').length > 10);
    document.querySelector<HTMLButtonElement>('button[data-projection-all]')?.click();
    assert.equal(document.querySelector('button[data-projection-all]')?.getAttribute('aria-pressed'), 'true');
    const drawn = workers;
    const searchInput = document.querySelector<HTMLInputElement>('[data-projection-search]');
    assert.ok(searchInput);
    searchInput.value = star.name.split(' ')[0]!;
    searchInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    const hitBtn = document.querySelector<HTMLButtonElement>(`[data-projection-hits] button[data-projection-player="${star.athlete_id}"]`);
    assert.ok(hitBtn);
    hitBtn.click();
    // On Projections, no full-screen modal clock opens — the page stays interactive while drawing inline!
    assert.equal(document.querySelector('.sim-screen'), null);
    assert.match(document.querySelector('[data-projection-status]')?.textContent ?? '', /Simulating 10,000 games/);
    await flush();

    // Search hits auto-closed, 1 worker ran, and the game rail shows 10k ready
    assert.equal(workers, drawn + 1);
    assert.equal(document.querySelector('.sim-screen'), null);
    assert.ok(document.querySelector('.ready-dot'));
    assert.equal(document.querySelector('[data-projection-hits]')?.innerHTML, '');
    assert.match(document.querySelector('.who-name')?.textContent ?? '', new RegExp(star.name.split(' ')[0]!));

    // The star opened at the posted line with the posted price already in the form, so the verdict needs no typing.
    const formValue = (selector: string) => document.querySelector<HTMLInputElement>(`#projections ${selector}`)?.value;
    assert.equal(formValue('[data-prop-line]'), String(starLine));
    assert.equal(formValue('[data-prop-odds]'), '-112');
    assert.equal(formValue('[data-prop-opposite]'), '-110');
    assert.ok((document.querySelector('[data-posted-line]')?.textContent ?? '').includes(`DraftKings has ${starLine} at over -112, under -110`));
    assert.ok(document.querySelector('#projections .verdict-mark'));
    assert.ok(document.querySelector('#projections .line-posted'));
    // Opening the lean itself switches to its side and brings that side's price.
    const leanRow = document.querySelector<HTMLButtonElement>(`[data-model-sides] button.lean-row[data-projection-player="${star.athlete_id}"]`);
    assert.ok(leanRow, 'the game simulated here still lists the lean');
    leanRow.click();
    assert.equal(formValue('[data-prop-odds]'), '-110');
    assert.equal(formValue('[data-prop-opposite]'), '-112');
    assert.ok(document.querySelector('#projections [data-prop-side][value="under"]')?.hasAttribute('checked'));
    assert.equal((document.querySelector('[data-measured]')?.textContent ?? '').trim(), '');
    // Typing another line offers the posted one back.
    const lineInput = document.querySelector<HTMLInputElement>('#projections [data-prop-line]')!;
    lineInput.value = '22.5';
    lineInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    const usePosted = document.querySelector<HTMLButtonElement>('[data-use-posted]');
    assert.ok(usePosted);
    usePosted.click();
    assert.equal(formValue('[data-prop-line]'), String(starLine));
    assert.equal(workers, drawn + 1);

    // Back to board closes the player and returns to his card; the card opens him again.
    document.querySelector<HTMLButtonElement>('[data-projection-close]')?.click();
    assert.equal(document.querySelector('.projection-detail'), null, 'Back to board closes the player');
    starCard()!.click();
    assert.match(document.querySelector('.who-name')?.textContent ?? '', new RegExp(star.name.split(' ')[0]!));

    // Switch market to DD -> line locks at 0.5 and defense header shows PRA
    document.querySelector<HTMLButtonElement>('[data-projection-market="dd"]')?.click();
    assert.equal(document.querySelector<HTMLInputElement>('#projections [data-prop-line]')?.value, '0.5');
    assert.match(document.querySelector('[aria-label="Opponent defense"] h3')?.textContent ?? '', /PRA defense/);

    // Switch market to REB, nudge +0.5, toggle Away split, toggle Median supporting stats, switch defense slot
    document.querySelector<HTMLButtonElement>('[data-projection-market="reb"]')?.click();
    const beforeLine = Number(document.querySelector<HTMLInputElement>('#projections [data-prop-line]')?.value);
    document.querySelector<HTMLButtonElement>('[data-line-nudge="0.5"]')?.click();
    assert.equal(Number(document.querySelector<HTMLInputElement>('#projections [data-prop-line]')?.value), beforeLine + 0.5);

    document.querySelector<HTMLButtonElement>('[data-history-split="away"]')?.click();
    assert.equal(document.querySelector('[data-history-split="away"]')?.getAttribute('aria-pressed'), 'true');

    document.querySelector<HTMLButtonElement>('[data-support-mode="med"]')?.click();
    assert.match(document.querySelector('[data-supporting-stats]')?.textContent ?? '', /Median per game/);

    document.querySelector<HTMLButtonElement>('[data-defense-slot="C"]')?.click();
    assert.equal(document.querySelector('[data-defense-slot="C"]')?.getAttribute('aria-pressed'), 'true');

    // Edit lineups round-trip from Projections -> rule a teammate out -> Back -> Simulate 10,000 games
    document.querySelector<HTMLButtonElement>('#projections button[data-lineup]')?.click();
    assert.equal(document.querySelector('#desk')?.getAttribute('data-mode'), 'lineups');
    const outRadio = document.querySelector<HTMLInputElement>(`input[data-lineup-choice="${homeFive[1].athlete_id}"][value="out"]`);
    assert.ok(outRadio);
    outRadio.checked = true;
    outRadio.dispatchEvent(new window.Event('change', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('[data-back]')?.click();
    assert.equal(document.querySelector('#desk')?.getAttribute('data-mode'), 'projections');
    const rerun = document.querySelector<HTMLButtonElement>('[data-projection-rerun]');
    assert.ok(rerun, 'changing lineups invalidates cache and shows rerun button');
    rerun.click();
    await flush();
    assert.equal(workers, drawn + 2);

    // The Defense view: a number opens that game's board on the players who face that defense at that position.
    document.querySelector<HTMLButtonElement>('[data-proj-mode="defense"]')?.click();
    assert.equal(document.querySelector('[data-proj-mode="defense"]')?.getAttribute('aria-pressed'), 'true');
    const cell = document.querySelector<HTMLButtonElement>('#projections button[data-dvp-team]');
    assert.ok(cell, 'the Defense view has a number for each defense and position');
    const cellEvent = cell.dataset.dvpEvent!;
    cell.click();
    await flush();
    assert.equal(document.querySelector('[data-proj-mode="players"]')?.getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector(`button[data-projection-game="${cellEvent}"]`)?.getAttribute('aria-pressed'), 'true');
    assert.ok(document.querySelector('[data-projection-board] [data-dvp-clear]'), 'the picked defense shows with a way back');
    const facing = document.querySelectorAll('[data-projection-board] .pick-card').length;
    document.querySelector<HTMLButtonElement>('[data-dvp-clear]')?.click();
    assert.equal(document.querySelector('[data-projection-board] [data-dvp-clear]'), null);
    assert.ok(document.querySelectorAll('[data-projection-board] .pick-card').length > facing);
    // Soft D narrows the board to soft matchups.
    document.querySelector<HTMLButtonElement>('[data-dvp-filter="soft"]')?.click();
    assert.equal(document.querySelector('[data-dvp-filter="soft"]')?.getAttribute('aria-pressed'), 'true');
    for (const chip of document.querySelectorAll('[data-projection-board] .pick-card .dvp-chip')) assert.equal(chip.getAttribute('data-tone'), 'fav');
  } finally {
    delete (globalThis as Record<string, unknown>).location;
    globals.setInterval = timer;
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Graded ledger rows that put one side's leans above or below the price. */
function recordFile(date: string, source: LedgerFile['source'], rows: { p: number; over: number; under: number; line: number; actual: number; count: number }[]): LedgerFile {
  const out: LedgerRow[] = [];
  let id = 0;
  for (const spec of rows) {
    for (let i = 0; i < spec.count; i += 1) {
      id += 1;
      out.push({
        e: `rec-${date}`,
        a: String(id),
        m: 'pts',
        name: `Player ${id}`,
        team: '1',
        tip: `${date}T23:00:00Z`,
        book: 'DraftKings',
        open: { at: `${date}T20:00:00Z`, priced_at: `${date}T19:00:00Z`, line: spec.line, over: spec.over, under: spec.under, p: spec.p, play: 0.98, min: 30, issued: { at: `${date}T20:00:00Z`, pOver: spec.p, side: leanSide(spec.p, {over_odds: spec.over, under_odds: spec.under}).side, mapId: null, book: 'DraftKings' } },
        result: { actual: spec.actual, min: 30 },
      });
    }
  }
  return { schema_version: 1, date, source, rows: out };
}

test('board and lean accuracy fixes: posted lines, no self-placed hooks, measured leans, cameo transfer cap, orb_share, and context healthy calibration', () => {
  // 1. A default line is the posted line, or the half point nearest the projection. It is never placed under a
  // player's own simulated median, where the over is at least 50% by construction.
  assert.equal(nearestHook('pts', [20, 21]), 20.5);
  assert.equal(nearestHook('pts', [2, 2, 3]), 2.5);
  assert.equal(nearestHook('pts', [0, 0, 0]), 0.5);
  assert.equal(nearestHook('dd', [0, 1]), 0.5);
  const sim = simulate(game, seed, draws);
  const sorted = [...game.players].sort(
    (a, b) =>
      (playedMean(playedValues(sim.playerDraws.get(b.athlete_id)!, 'pts')) ?? 0) -
      (playedMean(playedValues(sim.playerDraws.get(a.athlete_id)!, 'pts')) ?? 0),
  );
  const top = sorted[0]!;
  const topSample = sim.playerDraws.get(top.athlete_id)!;
  const auto = defaultMarketLine('pts', topSample, undefined, top.athlete_id);
  assert.ok(auto !== null && auto % 1 === 0.5, `expected a half point, got ${auto}`);
  assert.ok(Math.abs(auto - (playedMean(playedValues(topSample, 'pts')) ?? 0)) <= 0.5);
  const post = (athleteId: string, line: number, over = -110, under = -110): BookLine => ({
    event_id: game.event_id,
    athlete_id: athleteId,
    market: 'pts',
    line,
    over_odds: over,
    under_odds: under,
    priced_at: '2026-11-02T20:00:00Z',
    book: 'DraftKings',
  });
  assert.equal(defaultMarketLine('pts', topSample, undefined, top.athlete_id, post(top.athlete_id, 31.5)), 31.5);
  // A low line is the viewer's to grade. Nothing is hidden behind a floor any more.
  assert.equal(gradedPropLine('pts', 1.5), 1.5);
  assert.equal(gradedPropLine('dd', 1.5), null);
  const low: PlayerSample = {
    min: Array(40).fill(16),
    pts: [...Array(20).fill(2), ...Array(20).fill(3)],
    reb: Array(40).fill(1),
    ast: Array(40).fill(1),
    tpm: Array(40).fill(0),
  };
  assert.equal(defaultMarketLine('pts', low, undefined, 'low'), 2.5);
  assert.match(modelChanceHtml(low, 'pts', '2.5'), /<dt>Over<\/dt><dd>50%<\/dd>/);

  // 2. The board grades the selected player at the viewer's line and everyone else at the posted line or not at all.
  const role = sorted.filter((p) => {
    const m = playedMean(playedValues(sim.playerDraws.get(p.athlete_id)!, 'pts')) ?? 0;
    return m > 4 && m < 14;
  });
  assert.ok(role.length >= 2);
  const [roleA, roleB] = role;
  const form: PropFormState = { market: 'pts', side: 'over', line: '29.5', style: 'american', odds: '-110', opposite: '' };
  const bare = projectionBoardHtml(game, sim, form, game.event_id, top.athlete_id);
  assert.match(bare, /<span class="pick-label">Your line<\/span><span class="pick-value">29\.5<\/span>/);
  assert.equal((bare.match(/class="line-posted"/g) ?? []).length, 0);
  assert.equal(bare.includes('No posted line is in'), false);
  // Without a posted line a role player has a projection and no line, over, under or edge.
  const roleRow = bare.split('<li class="pick-card').find((row) => row.includes(`data-projection-player="${roleA.athlete_id}"`))!;
  assert.match(roleRow, /<span class="pick-stat pick-proj"><span class="pick-label">Projection<\/span><span class="pick-value">\d+<\/span>/);
  assert.match(roleRow, /<span class="pick-label">No line<\/span>/);
  assert.equal(/pick-odds|pick-edge/.test(roleRow), false);
  const meanOf = (id: string) => playedMean(playedValues(sim.playerDraws.get(id)!, 'pts')) ?? 0;
  // One line far under a projection and one far over it, so each side has a clear leader.
  const lines = new Map<string, BookLine>();
  const lowLine = Math.max(0.5, Math.floor(meanOf(roleA.athlete_id)) - 2.5);
  const highLine = Math.floor(meanOf(roleB.athlete_id)) + 3.5;
  lines.set(`${game.event_id}:${roleA.athlete_id}:pts`, post(roleA.athlete_id, lowLine, -125, 105));
  lines.set(`${game.event_id}:${roleB.athlete_id}:pts`, post(roleB.athlete_id, highLine, 100, -120));
  const open: PropFormState = { market: 'pts', side: 'over', line: '', style: 'american', odds: '', opposite: '' };
  const overHtml = projectionBoardHtml(game, sim, open, game.event_id, null, undefined, 'over', lines);
  assert.match(overHtml, /data-board-sort="over" aria-pressed="true"/);
  assert.equal((overHtml.match(/class="line-posted"/g) ?? []).length, 2);
  assert.match(overHtml, /Lines from DraftKings\./);
  assert.match(overHtml, /<small class="line-price">-125<\/small>/);
  assert.doesNotMatch(overHtml, /vs price/);
  const firstOf = (html: string) => html.match(/<span class="pick-name">([^<]+)<\/span>/)?.[1];
  assert.equal(firstOf(overHtml), roleA.name);
  assert.equal(firstOf(projectionBoardHtml(game, sim, open, game.event_id, null, undefined, 'under', lines)), roleB.name);

  // A lean is the side whose model chance clears its own price by more. It is listed only while graded leans of
  // that side and strength have been beating the price, and the measured number is shown beside the claim.
  assert.ok(slateGame);
  const raw = gameLeans(slateGame, game, sim.playerDraws, lines);
  const leans = raw.map((lean) => ({ ...lean, calibrationMethod: 'temperature' }));
  assert.equal(leans.length, 2);
  const overLean = leans.find((lean) => lean.athlete_id === roleA.athlete_id)!;
  const underLean = leans.find((lean) => lean.athlete_id === roleB.athlete_id)!;
  assert.equal(overLean.side, 'over');
  assert.equal(underLean.side, 'under');
  assert.ok(Math.abs(overLean.claimed - (overLean.model - 125 / 225)) < 1e-9);
  // Unders that claimed 15 points won 60% at -120. Overs that claimed 18 won 40% at -110.
  const graded = [
    { p: 0.3, over: 100, under: -120, line: 10.5, actual: 8, count: 180 },
    { p: 0.3, over: 100, under: -120, line: 10.5, actual: 13, count: 120 },
    { p: 0.7, over: -110, under: -110, line: 10.5, actual: 13, count: 120 },
    { p: 0.7, over: -110, under: -110, line: 10.5, actual: 8, count: 180 },
  ];
  const record = buildRecord([recordFile('2026-10-30', 'live', graded)]);
  assert.equal(record.settled, 600);
  const panel = leanPanelInner({ leans, waiting: 0, record, book: 'DraftKings', open: true, posted: true });
  const column = (side: 'over' | 'under') => panel.split(`data-lean-column="${side}"`)[1]?.split('data-lean-column=')[0] ?? '';
  const [underCol, overCol] = [column('under'), column('over')];
  assert.equal(underCol.includes(underLean.name), underLean.claimed >= 0.03);
  // The same lines with no calibration behind them are not leans.
  assert.match(leanPanelInner({ leans: raw, waiting: 0, record, book: 'DraftKings', open: true, posted: true }), /None right now\./);
  assert.equal(overCol, '', 'overs that keep losing get no column');
  assert.equal(panel.includes(overLean.name), false);
  assert.doesNotMatch(panel, /Strongest model claims that are not listed/);
  assert.doesNotMatch(panel, /Record: 600 graded leans/);
  assert.doesNotMatch(panel, /logged live before the tip/);
  assert.doesNotMatch(panel, /settled .* graded leans/);
  const replayed = buildRecord([recordFile('2026-10-30', 'replay', graded)]);
  const replayPanel = leanPanelInner({ leans, waiting: 0, record: replayed, book: 'DraftKings', open: true, posted: true });
  assert.equal(replayPanel.includes(underLean.name), false);
  assert.doesNotMatch(replayPanel, /rebuilt from archived pre-tip inputs/);
  assert.doesNotMatch(replayPanel, /logged live before the tip/);
  if (underLean.claimed >= 0.03) {
    assert.match(underCol, new RegExp(`data-projection-player="${underLean.athlete_id}"[^>]*data-lean-market="pts" data-lean-side="under"`));
    assert.doesNotMatch(underCol, /Leans this strong/);
  }
  // How its own picks did at the posted price: 300 of 600 here, against the 53.5% those prices needed.
  assert.match(panel, /On its own, the simulation’s picks have hit 50\.0% since Oct 30 and needed 53\.5%\. A line is only listed here if it still beats the price after a correction/);
  assert.equal(leanRecordNote(replayed), '', 'a replay is not a live record');
  assert.equal(leanRecordNote(null), '');
  assert.match(leanPanelInner({ leans: [], waiting: 2, record, book: 'DraftKings', open: true, posted: true }), /2 games are still being simulated/);
  assert.match(leanPanelInner({ leans: [], waiting: 0, record, book: null, open: false, posted: false }), /No posted lines yet/);
  assert.match(leanPanelInner({ leans: [], waiting: 0, record: null, book: 'DraftKings', open: false, posted: true }), /Every game with a posted line has started/);
  const note = measuredNoteHtml(sim.playerDraws.get(roleB.athlete_id)!, { market: 'pts', side: 'under', line: String(highLine), style: 'american', odds: '-120', opposite: '' }, record);
  assert.equal(note, '');
  const extremeLean = { ...underLean, athlete_id: 'x', name: 'Stale Price', claimed: 0.41, model: 0.95 };
  const extremePanel = leanPanelInner({ leans: [extremeLean], waiting: 0, record, book: 'DraftKings', open: true, posted: true });
  assert.equal(extremePanel.includes('Stale Price'), false);
  assert.doesNotMatch(extremePanel, /A gap of 25 points or more is too large to trust/);
  assert.equal(measuredNoteHtml(sim.playerDraws.get(roleB.athlete_id)!, { market: 'pts', side: 'under', line: String(highLine), style: 'american', odds: '', opposite: '' }, record), '');

  // 3. Team-changed newcomer with 0 prior-season games and 0 current-team games gets newcomer prior and cameo cap, not phantom 20 min.
  const transfer: RatePlayer = {
    ...structuredClone(top),
    athlete_id: 'transfer-rookie',
    team_id: game.home_team_id,
    games_2026: 0,
    games_2027: 1,
    games: 1,
    shooting_games: 1,
    minutes_mean: 22,
    current_team_games: 0,
  };
  assert.equal(conditionalMinutes(transfer), CAMEO_MINUTE_CAP);
  const otherTeamAppearance: CompletedEvent = {
    event_id: 'other-1',
    start_time: '2026-10-22T01:00:00Z',
    season: 2027,
    season_type: 2,
    neutral: false,
    periods: 4,
    home_team_id: '98',
    away_team_id: '99',
    home_pts: 100,
    away_pts: 98,
    players: [
      {
        athlete_id: 'transfer-rookie',
        team_id: '98',
        minutes: 22,
        fgm: 2,
        fga: 5,
        tpm: 0,
        tpa: 1,
        ftm: 0,
        fta: 0,
        reb: 5,
        ast: 1,
        pts: 4,
        orb: 4,
        drb: 1,
        tov: 1,
      },
    ],
  };
  fitCurrentRoles([transfer], [otherTeamAppearance], 2027, [], '2026-11-10T00:00:00Z');
  assert.equal(transfer.current_team_games, 0);
  assert.ok(transfer.minutes_mean <= NEWCOMER_MINUTES_PRIOR + 1e-9);
  assert.ok(transfer.orb_share !== undefined && transfer.orb_share > 0 && transfer.orb_share < 1);

  // 4. Context-aware healthy calibration separates returning high-minute starters from coach-DNP bench warmers at the same raw logit.
  let rngState = 19;
  const rand = () => ((rngState = (Math.imul(rngState ^ (rngState >>> 15), 0x2c1b3c6d) >>> 0)) / 4294967296);
  const calRows = Array.from({ length: MIN_CALIBRATION_ROWS * 2 }, (_, i) => {
    const isStarterReturn = i % 2 === 0;
    const p = 0.25 + 0.2 * rand();
    const career_minutes = isStarterReturn ? 30 : 6;
    const coach_dnp_last5 = isStarterReturn ? 0 : 0.8;
    const inactive_last5 = isStarterReturn ? 0.8 : 0;
    const missing_minutes = isStarterReturn ? 35 : 0;
    const truth = isStarterReturn ? 0.92 : 0.12;
    return {
      tip: new Date(Date.UTC(2026, 9, 20) + Math.floor(i / 20) * 86400000).toISOString(),
      p,
      y: Number(rand() < truth),
      career_minutes,
      coach_dnp_last5,
      inactive_last5,
      missing_minutes,
    };
  });
  const cal = calibrateHealthy(calRows);
  assert.equal(cal.status, 'fitted');
  assert.ok(Array.isArray(cal.coefficients));
  const pStarter = applyHealthyCalibration(cal, 0.3, {
    career_minutes: 30,
    coach_dnp_last5: 0,
    inactive_last5: 0.8,
    missing_minutes: 35,
  });
  const pBench = applyHealthyCalibration(cal, 0.3, {
    career_minutes: 6,
    coach_dnp_last5: 0.8,
    inactive_last5: 0,
    missing_minutes: 0,
  });
  assert.ok(pStarter > pBench + 0.4, `expected starter ${pStarter} >> bench ${pBench}`);
});

test('IndexedDB simulation cache hydrates matching generations and purges stale generations automatically', async () => {
  const backing = new Map<string, unknown>();
  const makeRequest = <T>(compute: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void } = {};
    queueMicrotask(() => {
      req.result = compute();
      req.onsuccess?.();
    });
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    transaction: () => {
      const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; objectStore: () => unknown } = {
        objectStore: () => ({
          getAll: () =>
            makeRequest(() => {
              const all = [...backing.values()];
              queueMicrotask(() => tx.oncomplete?.());
              return all;
            }),
          put: (val: { key: string }) => {
            backing.set(val.key, val);
            queueMicrotask(() => tx.oncomplete?.());
          },
          delete: (key: string) => {
            backing.delete(key);
          },
        }),
      };
      return tx;
    },
  };
  const prevIdb = (globalThis as Record<string, unknown>).indexedDB;
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: { open: () => makeRequest(() => fakeDb) },
  });
  try {
    const sim = simulate(game, seed, 60);
    await persistSimulationEntry('ev-stale:old:old:auto', 'old:old', sim);
    await persistSimulationEntry('ev-current:new:new:auto', 'new:new', sim);
    assert.equal(backing.size, 2);

    const hydrated = new Map<string, Simulation>();
    const count = await hydrateSimulationCache('new:new', hydrated);
    assert.equal(count, 1);
    assert.equal(hydrated.has('ev-current:new:new:auto'), true);
    assert.equal(hydrated.has('ev-stale:old:old:auto'), false);
    assert.equal(backing.has('ev-stale:old:old:auto'), false, 'stale generation purged from browser storage');
  } finally {
    if (prevIdb === undefined) delete (globalThis as Record<string, unknown>).indexedDB;
    else Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: prevIdb });
  }
});

test('the every-game board lists the rotation as cards, fills each game in as its draws arrive, and sorts across games', () => {
  const now = new Date('2026-11-02T20:00:00Z');
  const open = structuredClone(slate);
  for (const item of open.games) {
    item.status_state = 'pre';
    item.completed = false;
  }
  const form: PropFormState = { market: 'pts', side: 'over', line: '', style: 'american', odds: '', opposite: '' };
  const base: ProjectionView = { slate: open, card, now, query: '', eventId: null, athleteId: null, form, simulation: null, drawing: false, overrides: {}, scope: 'all' };
  const rotation = card.games
    .filter((rate) => open.games.some((item) => item.event_id === rate.event_id))
    .flatMap((rate) => rate.players)
    .filter((player) => !player.replacement_level && player.minutes_weight !== 0 && player.minutes_mean >= 15);
  const waiting = slateBoardHtml(base);
  // No posted line anywhere: every rotation player is a card, waiting on his game's draws.
  assert.equal((waiting.match(/class="pick-card/g) ?? []).length, rotation.length);
  assert.match(waiting, new RegExp(`${open.games.length} games still being simulated`));
  assert.equal((waiting.match(/class="pick-value pick-muted">…</g) ?? []).length, rotation.length);
  // A long board shows its first cards and offers the rest.
  const capped = slateBoardHtml({ ...base, boardLimit: 5 });
  assert.equal((capped.match(/class="pick-card/g) ?? []).length, 5);
  assert.match(capped, new RegExp(`data-board-more>Show all ${rotation.length} players<`));
  // One game's draws arrive: its players get a projection, and they sort ahead of the rest.
  const drawn = simulate(game, seed, draws);
  const filled = slateBoardHtml({ ...base, simulations: new Map([[game.event_id, drawn]]) });
  assert.match(filled, new RegExp(`${open.games.length - 1} games? still being simulated`));
  const first = /data-projection-player="([^"]+)" data-projection-event="([^"]+)"/.exec(filled);
  assert.equal(first?.[2], game.event_id);
  const top = game.players
    .filter((player) => !player.replacement_level && player.minutes_weight !== 0 && player.minutes_mean >= 15)
    .map((player) => ({ id: player.athlete_id, mean: playedMean(playedValues(drawn.playerDraws.get(player.athlete_id)!, 'pts')) ?? -1 }))
    .sort((a, b) => b.mean - a.mean)[0]!;
  assert.equal(first?.[1], top.id);
  // A posted line narrows the board to the players who have one, priced, with the model chance on each side.
  const posted: BookLine = { event_id: game.event_id, athlete_id: top.id, market: 'pts', line: 20.5, over_odds: -115, under_odds: -105, priced_at: '2026-11-02T19:00:00Z', book: 'DraftKings' };
  const priced = slateBoardHtml({ ...base, simulations: new Map([[game.event_id, drawn]]), lines: new Map([[`${game.event_id}:${top.id}:pts`, posted]]) });
  assert.equal((priced.match(/class="pick-card/g) ?? []).length, 1);
  assert.match(priced, /<span class="line-posted"[^>]*>20\.5<\/span>/);
  assert.match(priced, /<small class="line-price">-115<\/small>/);
  assert.match(priced, /<span class="pick-side-name">Over<\/span><span class="pick-pct">\d+(\.\d)?%<\/span>/);
});

test('a defense filter keeps soft or tough matchups, a card shows its opponent at his position, and the Defense view ranks tonight', () => {
  const now = new Date('2026-11-02T20:00:00Z');
  const open = structuredClone(slate);
  for (const item of open.games) {
    item.status_state = 'pre';
    item.completed = false;
  }
  const g = open.games.find((item) => item.event_id === game.event_id)!;
  // The home defense is soft against guards and tough against forwards; the away defense is the reverse.
  const allowed = (all: number, guards: number, forwards: number, centers: number) => ({ pts: `110,${all}|50,${guards}|45,${forwards}|18,${centers}` });
  const contextCard: RateCard = {
    ...card,
    projection_context: {
      active_season: 2027,
      season_label: '2026-27',
      defense_season_label: '2026-27',
      players: {},
      teams: {
        [g.home.team_id]: { abbr: g.home.abbreviation, name: g.home.name, games: 15, pace: '101.2,4', allowed: allowed(25, 28, 3, 15) as never },
        [g.away.team_id]: { abbr: g.away.abbreviation, name: g.away.name, games: 15, pace: '97.5,26', allowed: allowed(6, 2, 27, 12) as never },
      },
    },
  };
  const form: PropFormState = { market: 'pts', side: 'over', line: '', style: 'american', odds: '', opposite: '' };
  const drawn = simulate(game, seed, draws);
  const slotOf = (id: string) => {
    const group = game.players.find((player) => player.athlete_id === id)?.position_group;
    return group === 'Guard' ? 'G' : group === 'Forward' ? 'F' : group === 'Center' ? 'C' : 'all';
  };
  const ids = (html: string) => [...html.matchAll(/data-projection-player="([^"]+)"/g)].map((m) => m[1]!);
  const board = (filter: 'all' | 'soft' | 'tough', focus: { team: string; slot: 'all' | 'G' | 'F' | 'C' } | null = null, sort: 'projection' | 'matchup' = 'projection') =>
    projectionBoardHtml(game, drawn, form, game.event_id, null, contextCard.projection_context, sort, undefined, null, open, { filter, focus });
  const everyone = board('all');
  assert.match(everyone, /data-dvp-filter="soft" aria-pressed="false"/);
  assert.match(everyone, /data-board-sort="matchup"/);
  // Each card names its opponent's defense at his position: an away guard faces the soft home guard defense.
  const awayGuard = game.players.find((player) => player.team_id === game.away_team_id && player.position_group === 'Guard' && !player.replacement_level)!;
  const guardCard = everyone.split('<li class="pick-card').find((card) => card.includes(`data-projection-player="${awayGuard.athlete_id}"`))!;
  assert.match(guardCard, /<span class="dvp-chip" data-tone="fav" title="[^"]+">Soft defense, 28th of 30<\/span>/);
  // Soft keeps away guards (home allows them the most) and home forwards (away allows them the most), and no one else.
  const soft = ids(board('soft'));
  assert.ok(soft.length > 0);
  for (const id of soft) {
    const away = game.players.find((player) => player.athlete_id === id)!.team_id === game.away_team_id;
    assert.equal(away ? slotOf(id) === 'G' : slotOf(id) === 'F', true, id);
  }
  const tough = ids(board('tough'));
  for (const id of tough) {
    const away = game.players.find((player) => player.athlete_id === id)!.team_id === game.away_team_id;
    assert.equal(away ? slotOf(id) === 'F' : slotOf(id) === 'G', true, id);
  }
  // A defense picked in the Defense view keeps only the players who face it at that position, with a way back.
  const focused = board('all', { team: g.home.team_id, slot: 'G' });
  assert.deepEqual(ids(focused).sort(), game.players.filter((player) => player.team_id === game.away_team_id && player.position_group === 'Guard').map((player) => player.athlete_id).filter((id) => ids(everyone).includes(id)).sort());
  assert.match(focused, new RegExp(`data-dvp-clear>Facing ${g.home.abbreviation} guards`));
  // Softest D puts the softest matchups first.
  const first = ids(board('all', null, 'matchup'))[0]!;
  assert.ok(soft.includes(first));

  // The Defense view: two rows a game, softest first for the column picked, every number a button into the board.
  const view: ProjectionView = { slate: open, card: contextCard, now, query: '', eventId: null, athleteId: null, form, simulation: null, drawing: false, overrides: {}, mode: 'defense' };
  const byAll = defenseModeHtml(view);
  assert.match(byAll, /Points allowed by position/);
  const order = [...byAll.matchAll(/<span class="dvp-abbr">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(order, [g.home.abbreviation, g.away.abbreviation]);
  assert.deepEqual([...defenseModeHtml({ ...view, dvpSort: 'F' }).matchAll(/<span class="dvp-abbr">([^<]+)<\/span>/g)].map((m) => m[1]), [g.away.abbreviation, g.home.abbreviation]);
  assert.match(byAll, new RegExp(`data-tone="fav" data-dvp-team="${g.home.team_id}" data-dvp-slot="G" data-dvp-event="${g.event_id}"`));
  assert.match(byAll, new RegExp(`data-tone="tough" data-dvp-team="${g.away.team_id}" data-dvp-slot="G"`));
  assert.match(byAll, /data-dvp-sort="all" aria-pressed="true"/);
  const page = renderProjections(view);
  assert.match(page, /data-proj-mode="defense" aria-pressed="true"/);
  assert.equal(page.includes('pick-grid'), false);
  // Without defense numbers the board has no defense controls, and the Defense view says why.
  const bare = projectionBoardHtml(game, drawn, form, game.event_id, null, undefined, 'projection', undefined, null, open, { filter: 'soft' });
  assert.equal(bare.includes('data-dvp-filter'), false);
  assert.equal(ids(bare).length, ids(everyone).length);
  assert.match(defenseModeHtml({ ...view, card }), /Defense numbers are not on this card yet/);
});

test('a posted line uses the raw chance until its stat has an eligible fitted map', () => {
  const book = { over_odds: -125, under_odds: 105 };
  const strong = anchoredChance(0.75, book, 'pts', null)!;
  assert.equal(strong.over, 0.75);
  assert.equal(strong.side, 'over');
  const bridges = anchoredChance(0.5734, { over_odds: 115, under_odds: -145 }, 'tpm', null)!;
  assert.equal(bridges.over, 0.5734);
  assert.ok(bridges.edge > 0);
  for (const raw of [0, 1]) assert.equal(anchoredChance(raw, book, 'pts', null)!.over, raw);
  // A fitted map for the stat uses its own weight.
  const table = new Map<PropCalibrationGroup, PropCalibrationCard>([['points', { group: 'points', method: 'temperature', status: 'fitted', model_version: 'v', fitted_through: '2026-11-01', w: 0.5, params: { method: 'temperature', temperature: 1 } }]]);
  const calibrationForDate = (tipDate: string): PropPanelCalibration => ({ table, modelVersion: 'v', tipDate });
  const mapped = anchoredChance(0.75, book, 'pts', calibrationForDate('2026-11-02'))!;
  assert.ok(Math.abs(mapped.over - (0.5 * strong.raw + 0.5 * strong.market)) < 1e-12);

  const sim = simulate(game, seed, draws);
  const role = game.players.find((player) => {
    const mean = playedMean(playedValues(sim.playerDraws.get(player.athlete_id)!, 'pts')) ?? 0;
    return mean > 6 && mean < 14;
  })!;
  const mean = playedMean(playedValues(sim.playerDraws.get(role.athlete_id)!, 'pts'))!;
  const line = (at: number, overOdds: number, underOdds: number): BookLine => ({ event_id: game.event_id, athlete_id: role.athlete_id, market: 'pts', line: at, over_odds: overOdds, under_odds: underOdds, priced_at: '2026-11-02T19:00:00Z', book: 'DraftKings' });
  const form: PropFormState = { market: 'pts', side: 'over', line: '', style: 'american', odds: '', opposite: '' };
  const corrected = calibrationForDate('2026-11-02');
  const cardOf = (posted: BookLine, panel: PropPanelCalibration | null = corrected) => projectionBoardHtml(game, sim, form, game.event_id, null, undefined, 'projection', new Map([[`${game.event_id}:${role.athlete_id}:pts`, posted]]), panel).split('<li class="pick-card').find((html) => html.includes(`data-projection-player="${role.athlete_id}"`))!;
  // A line far under his projection at a fair price: the over still clears it after the correction, and lights.
  const farLine = line(Math.max(0.5, Math.floor(mean) - 4.5), -105, -115);
  const far = cardOf(farLine);
  assert.match(far, /data-lean="over"/);
  assert.match(far, /class="pick-edge edge-up">\+\d+% vs price</);
  // The same line with nothing to correct the chance by: it is shown, and nothing lights.
  const own = cardOf(farLine, null);
  assert.match(own, /title="The simulation’s own chance"/);
  assert.doesNotMatch(own, /data-lean=|data-lead|pick-edge|vs price/);
  // The card keeps the lit side and its edge; the simulated and no-vig chances behind it are in the player breakdown.
  assert.doesNotMatch(far, /pick-anchor|no-vig over/);
  assert.doesNotMatch(far, /hit-chip/);
  // A line at his projection with a heavy price on each side: no side clears, nothing lights and no edge shows.
  const even = cardOf(line(Math.floor(mean) + 0.5, -500, -500));
  assert.doesNotMatch(even, /data-lean=/);
  assert.doesNotMatch(even, /pick-edge/);

  // Opening the player or editing the price in his checker cannot change the edge next to the posted odds.
  const posted = line(Math.max(0.5, Math.floor(mean) - 4.5), -105, -115);
  const lines = new Map([[`${game.event_id}:${role.athlete_id}:pts`, posted]]);
  const selectedForm = { ...form, line: String(posted.line), odds: '+200', opposite: '-300' };
  const selected = projectionBoardHtml(game, sim, selectedForm, game.event_id, role.athlete_id, undefined, 'projection', lines, corrected);
  const cardEdge = (html: string) => parseHTML(html).document.querySelector(`[data-projection-player="${role.athlete_id}"] .pick-edge`)?.textContent;
  assert.equal(cardEdge(selected), cardEdge(far));

  // In All games each tip gets only the map available that day, even before the viewer picks a game.
  const today = { ...slateGame!, date: '2026-11-02', completed: false, status_state: 'pre' };
  const yesterday = { ...today, event_id: 'earlier', date: '2026-11-01' };
  lines.set(`earlier:${role.athlete_id}:pts`, { ...posted, event_id: 'earlier' });
  const view: ProjectionView = {
    slate: { ...slate, games: [yesterday, today] }, card: { ...card, games: [{ ...game, event_id: 'earlier' }, game] },
    now: new Date('2026-11-02T12:00:00Z'), query: '', eventId: null, athleteId: null, form, simulation: null,
    drawing: false, overrides: {}, scope: 'all', simulations: new Map([['earlier', sim], [today.event_id, sim]]), lines, calibrationForGame: (entry) => calibrationForDate(entry.date),
  };
  const chance = (html: string, eventId: string) => parseHTML(html).document.querySelector(`[data-projection-event="${eventId}"][data-projection-player="${role.athlete_id}"] [data-side="over"] .pick-pct`)?.textContent;
  const fallback = chance(own, today.event_id);
  const calibrated = chance(projectionBoardHtml(game, sim, form, game.event_id, null, undefined, 'projection', lines, calibrationForDate(today.date)), today.event_id);
  assert.ok(fallback && calibrated && fallback !== calibrated);
  for (const eventId of [null, yesterday.event_id, today.event_id]) {
    const all = slateBoardHtml({ ...view, eventId });
    assert.equal(chance(all, today.event_id), calibrated);
    assert.equal(chance(all, yesterday.event_id), fallback);
  }
  // A later publication can still have an earlier validation cutoff. Historical displays
  // have no archived map ID, including legacy schema cards that only carried a fit date.
  const historical = { ...today, start_time: '2026-11-02T23:00:00Z' };
  const frozen = { ...game, frozen_at: '2026-11-02T21:30:00Z' };
  const historicalRate = { ...game, frozen_at: undefined, rebuilt: undefined };
  const later = new Date('2026-11-02T23:30:00Z');
  const before = new Date('2026-11-02T21:00:00Z');
  const issuedMap = table.get('points')!;
  for (const changedMap of [issuedMap, { ...issuedMap, w: 0.99, validated_through: '2026-11-01' }]) {
    const published = { table: new Map<PropCalibrationGroup, PropCalibrationCard>([['points', changedMap]]), artifacts: [] };
    for (const replay of [
      gamePanelCalibration(historical, frozen, 'v', published, before),
      gamePanelCalibration(historical, historicalRate, 'v', published, later),
      gamePanelCalibration(historical, { ...historicalRate, rebuilt: true }, 'v', published, before),
    ]) {
      assert.ok(replay?.rawReplay);
      const result = renderPropResults(sim, role.athlete_id, selectedForm, role, null, replay);
      assert.match(result, /This chance comes from replaying the game/);
      assert.doesNotMatch(result, /data-verdict="(bet|lean)"/);
      const board = projectionBoardHtml(frozen, sim, form, game.event_id, null, undefined, 'projection', lines, replay);
      assert.equal(chance(board, today.event_id), fallback);
      assert.match(board, /title="The simulation’s own chance, from a replay"/);
    }
    const open = gamePanelCalibration(historical, historicalRate, 'v', published, before);
    assert.equal(anchoredChance(0.75, book, 'pts', open)?.calibrated, true);
  }

});
