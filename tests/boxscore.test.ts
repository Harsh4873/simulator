import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { nextScoreExample } from '../src/scoreboard.ts';
import { marginForecast } from '../src/simulate.ts';
import { columnSums, nextBoxSort, orderPlayers, renderBoxScore, renderPlayerPanel } from '../src/boxscore.ts';
import { nextPanelAthlete, typicalityBucket } from '../src/display.ts';
import type { MarginalRead, Simulation, SimulatedPlayer } from '../src/simulate.ts';
import type { RatePlayer, SlateGame } from '../src/types.ts';

const game: SlateGame = {
  event_id: '1',
  date: '2026-10-27',
  start_time: '2026-10-27T23:30:00Z',
  season: 2027,
  season_type: 'regular',
  status_state: 'unknown',
  completed: null,
  away: { team_id: '17', name: 'Away Name', abbreviation: 'AWY' },
  home: { team_id: '2', name: 'Home Name', abbreviation: 'HOM' },
  spread_caption: null,
};

const now = new Date('2026-10-28T12:00:00Z');

function read(percent: number, constant = false): MarginalRead {
  return { percent, constant, bucket: typicalityBucket(percent, constant) };
}

function reads(overrides: Partial<SimulatedPlayer['reads']> = {}): SimulatedPlayer['reads'] {
  const base = read(71);
  return { min: base, tpm: base, pts: base, reb: base, ast: base, ...overrides };
}

function player(overrides: Partial<SimulatedPlayer> = {}): SimulatedPlayer {
  return {
    athlete_id: '1',
    name: 'Regular Player',
    team_id: '17',
    injury_status: 'healthy',
    minutes_weight: 1,
    thin_sample: false,
    games: 40,
    games_2026: 37,
    games_2027: 3,
    shooting_games: 40,
    min: 30,
    fgm: 6,
    fga: 12,
    tpm: 2,
    tpa: 5,
    ftm: 3,
    fta: 4,
    pts: 17,
    reb: 5,
    ast: 4,
    band: { p05: 4, p10: 8, p50: 17, p90: 22, p95: 28 },
    reads: reads(),
    ...overrides,
  };
}

function score(overtime: boolean): Simulation {
  const awayPlayers = [
    player({
      athlete_id: '2',
      name: 'Thin Player',
      thin_sample: true,
      games: 3,
      shooting_games: 1,
      min: 18,
      pts: 9,
      fgm: 3,
      fga: 8,
      tpm: 1,
      tpa: 3,
      ftm: 2,
      fta: 2,
    }),
    player({
      athlete_id: '1',
      name: 'Regular Player',
      min: 30,
      reads: reads({ min: read(100, true) }),
    }),
    player({
      athlete_id: '3',
      name: 'Out Player',
      minutes_weight: 0,
      injury_status: 'out',
      min: 0,
      fgm: 0,
      fga: 0,
      tpm: 0,
      tpa: 0,
      ftm: 0,
      fta: 0,
      pts: 0,
      reb: 0,
      ast: 0,
      games: 12,
      shooting_games: 12,
    }),
  ];
  const homePlayers = [
    player({
      athlete_id: '9',
      name: 'Home Player',
      team_id: '2',
      min: 24,
      pts: 11,
      fgm: 4,
      fga: 9,
      tpm: 1,
      tpa: 2,
      ftm: 2,
      fta: 2,
      reb: 3,
      ast: 2,
    }),
  ];
  const awayPts = awayPlayers.reduce((sum, item) => sum + item.pts, 0);
  const homePts = homePlayers.reduce((sum, item) => sum + item.pts, 0);
  const away = {
    team_id: '17',
    pts: awayPts,
    band: { p05: 80, p10: 90, p50: 108, p90: 124, p95: 140 },
    volumeShock: 1.25,
    pointsRead: read(64),
    players: awayPlayers,
  };
  const home = {
    team_id: '2',
    pts: homePts,
    band: { p05: 70, p10: 88, p50: 104, p90: 120, p95: 130 },
    volumeShock: 0.5,
    pointsRead: read(12),
    players: homePlayers,
  };
  const view = {
    overtime,
    budget: overtime ? 265 : 240,
    overtimePeriods: overtime ? 1 : 0,
    regulationAwayPts: awayPts,
    regulationHomePts: homePts,
    away,
    home,
  };
  return {
    ...view,
    index: 0,
    upsideIndex: 0,
    missingShootingAthleteIds: [],
    combinedTotals: [awayPts + homePts],
    awayTotals: [awayPts],
    homeTotals: [homePts],
    wins: { away: 2500, tie: 0, home: 7500 },
    upside: view,
    playerDraws: new Map(),
  };
}

function cardRow(overrides: Partial<RatePlayer> = {}): RatePlayer {
  return {
    athlete_id: '1',
    name: 'Regular Player',
    team_id: '17',
    position: 'PG',
    position_group: 'Guard',
    injury_status: 'healthy',
    minutes_weight: 1,
    questionable_widen: false,
    games_2026: 10,
    games_2027: 10,
    games: 20,
    shooting_games: 20,
    thin_sample: false,
    minutes_mean: 32.04,
    fga_per_min: 0.5,
    fta_per_min: 0.14,
    tpa_given_fga: 0.4,
    fg2_pct: 0.48,
    tp_pct: 0.37,
    ft_pct: 0.84,
    reb_per_min: 0.12,
    ast_per_min: 0.22,
    ...overrides,
  };
}

function rates() {
  return {
    event_id: '1',
    away_team_id: '17',
    home_team_id: '2',
    players: [
      cardRow({
        athlete_id: '1',
        games_2026: 0,
        games_2027: 7,
        games: 7,
        shooting_games: 5,
      }),
      cardRow({
        athlete_id: '3',
        name: 'Out Player',
        minutes_weight: 0,
        injury_status: 'out',
        questionable_widen: false,
        position: 'SF',
        position_group: 'Forward',
      }),
      cardRow({
        athlete_id: '9',
        name: 'Home Player',
        team_id: '2',
        games_2026: 0,
        games_2027: 8,
        games: 8,
        shooting_games: 8,
        injury_status: 'questionable',
        questionable_widen: true,
        position: 'C',
        position_group: 'Center',
      }),
    ],
  };
}

function rowFor(html: string, athleteId: string): string {
  const marker = `data-athlete="${athleteId}"`;
  const start = html.indexOf(marker);
  assert.ok(start >= 0);
  const trStart = html.lastIndexOf('<tr', start);
  const trEnd = html.indexOf('</tr>', start);
  return html.slice(trStart, trEnd);
}

test('stat toggles reorder each team and leave players who did not play at the bottom', () => {
  const model = score(false);
  const minutes = orderPlayers(model.away.players);
  assert.deepEqual(minutes.map((item) => item.athlete_id), ['1', '2', '3']);
  const points = orderPlayers(model.away.players, nextBoxSort({ key: 'min', direction: 'desc' }, 'pts'));
  assert.deepEqual(points.map((item) => item.athlete_id), ['1', '2', '3']);
  const fewestPoints = orderPlayers(model.away.players, { key: 'pts', direction: 'asc' });
  assert.deepEqual(fewestPoints.map((item) => item.athlete_id), ['2', '1', '3']);
  assert.deepEqual(nextBoxSort({ key: 'reb', direction: 'desc' }, 'reb'), { key: 'reb', direction: 'asc' });
  model.home.players.push(player({
    athlete_id: '8',
    name: 'Bench Player',
    team_id: '2',
    min: 10,
    pts: 30,
    reb: 12,
  }));
  const html = renderBoxScore(game, null, model, now, {
    away: { key: 'min', direction: 'desc' },
    home: { key: 'pts', direction: 'desc' },
  });
  assert.match(html, /aria-label="Sort Away Name"/);
  assert.match(html, /aria-label="Sort Home Name"/);
  const away = html.split('<section class="team-box" data-side="away">')[1]?.split('<section class="team-box" data-side="home">')[0] ?? '';
  const home = html.split('<section class="team-box" data-side="home">')[1] ?? '';
  assert.match(away, /data-sort="min" aria-pressed="true"/);
  assert.match(home, /data-sort="pts" aria-pressed="true"/);
  assert.match(away, /data-sort="pts" aria-pressed="false"/);
  assert.equal(away.includes('data-side="home"'), false);
  assert.ok(away.indexOf('data-athlete="1"') < away.indexOf('data-athlete="2"'));
  assert.ok(away.indexOf('data-athlete="2"') < away.indexOf('data-athlete="3"'));
  assert.ok(home.indexOf('data-athlete="8"') < home.indexOf('data-athlete="9"'));
});

test('the scoreboard labels win chances, average points, ranges and a separate paired final', () => {
  const model = score(false);
  const html = renderBoxScore(game, null, model, now);
  assert.match(html, /Away Name/);
  assert.match(html, /Home Name/);
  assert.match(html, /<p class="score away">25% <span class="score-label">Win chance</);
  assert.match(html, /<p class="score home">75% <span class="score-label">Win chance</);
  assert.match(html, /<p class="where">At Home Name<\/p>/);
  assert.match(html, /class="side-role">Away</);
  assert.match(html, /class="side-role">Home</);
  assert.match(html, /Away · Away Name/);
  assert.match(html, /Home · Home Name/);
  assert.match(html, /Away Away Name · Home Home Name · At Home Name/);
  assert.equal((html.match(/<svg class="hist"/g) ?? []).length, 2);
  assert.match(html, /Home margin/);
  assert.equal(html.includes('preserveAspectRatio="none"'), false);
  assert.match(html, /preserveAspectRatio="xMidYMid meet"/);
  assert.match(html, /data-block-toggle="box-charts"/);
  assert.equal(html.includes('data-block-toggle="box-lines"'), false);
  assert.match(html, /<strong>AWY 26–11 HOM<\/strong>/);
  assert.doesNotMatch(html, /data-next-example/);
  assert.equal(html.includes('Explore simulations'), false);
  assert.equal(html.includes('95th percentile of 10,000 games'), false);
  assert.match(html, /5th to 95th percentile/);
  assert.match(html, /<p class="interval away">80–140 points<\/p>/);
  assert.match(html, /<p class="interval home">70–130 points<\/p>/);
  assert.equal(html.includes('One simulated game'), false);
  assert.equal(html.includes('Random draw'), false);
  assert.equal(html.includes('Median of 10,000 games'), false);
  assert.match(html, /AWY wins 25%\. HOM wins 75%/);
  assert.doesNotMatch(html, /Tie 0%/);
  assert.match(html, /flex-grow: 0\.25/);
  assert.match(html, /flex-grow: 0\.75/);
  // Percentile tails and probability colors were removed: one draw's percentiles were not decision information.
  assert.equal(html.includes('team-pct'), false);
  const away = html.split('data-footer="away"')[1]?.split('</tr>')[0] ?? '';
  const sums = columnSums(model.away.players);
  for (const key of ['min', 'fgm', 'fga', 'tpm', 'tpa', 'ftm', 'fta', 'pts', 'reb', 'ast'] as const) {
    assert.match(away, new RegExp(`data-col="${key}" data-label="[A-Z0-9]+">${sums[key]}<`));
  }
  const regular = rowFor(html, '1');
  assert.match(regular, /data-col="min" data-label="MIN">30<\/td>/);
  assert.match(regular, /data-col="fga" data-label="FGA">12</);
  assert.match(regular, /data-col="pts" data-label="PTS">17<\/td>/);
  assert.match(regular, /<button type="button" class="player-btn" data-athlete="1">/);
  const held = rowFor(html, '3');
  assert.equal(held.includes('data-bucket'), false);
  assert.match(held, />out</);
  assert.equal(html.includes('90–'), false);
  assert.equal(html.includes('p10'), false);
  assert.equal(html.includes('p90'), false);
  assert.equal(html.includes('class="band"'), false);
  assert.equal(/data-col="(?:fgm|fga|tpa|ftm|fta)"[^>]*data-bucket/.test(regular), false);
  assert.equal(html.includes('undefined'), false);
  assert.equal(html.includes('<a '), false);
  assert.equal(html.includes('Mid-CDF'), false);
  assert.equal(html.includes('Averages from 10,000 simulated games'), false);
  assert.equal(html.includes('data-block="box-notes"'), false);
  assert.equal(html.includes('This box score is the simulated game nearest the median combined score.'), false);
  assert.equal(html.includes('The minutes column totals team-minutes'), false);
  assert.match(html, /240 team-minutes · 5 × 48/);
  assert.equal(html.includes('not a five-man lineup'), false);
  assert.equal(html.includes('265 minutes'), false);
  assert.equal(html.includes('265 team-minutes'), false);
  assert.ok(html.indexOf('<table') >= 0);
  assert.equal(html.includes('Brighter blue'), false);
  assert.equal(html.includes('data-bucket'), false);
  assert.equal(html.includes('Probability colors'), false);
  assert.equal(html.includes('data-probability-colors'), false);
  assert.equal(/<input\b[^>]*\bchecked\b/.test(html), false);
  // Held players still say why they sit in a single drawn game.
  assert.match(held, /<span class="pct">out<\/span>/);
  assert.equal(html.includes('>OT<'), false);
  assert.equal(html.includes('This line is one random draw'), false);
});

test('identical NBA averages stay separate from the paired finals, including after the last example', () => {
  const model = score(false);
  model.awayTotals = [100, 110, 100, 110];
  model.homeTotals = [110, 100, 110, 100];
  model.combinedTotals = [210, 210, 210, 210];
  model.wins = { away: 2, home: 2, tie: 0 };
  model.forecast = marginForecast(model.awayTotals, model.homeTotals);
  model.overtimeShare = 0.25;
  const { document } = parseHTML(renderBoxScore(game, null, model, now, undefined, undefined, 3));
  assert.deepEqual([...document.querySelectorAll('.win-pct')].map(el => el.textContent), ['105 avg points', '105 avg points']);
  assert.equal(document.querySelector('.tie-line')?.textContent, 'Overtime 25%');
  assert.deepEqual([...document.querySelectorAll('.common-finals li')].map(el => el.textContent), ['AWY 100–110 HOM 50%', 'AWY 110–100 HOM 50%']);
  const example = document.querySelector<HTMLElement>('[data-score-example]')!;
  assert.equal(example.querySelector('strong')?.textContent, 'AWY 110–100 HOM');
  nextScoreExample(example, model.awayTotals, model.homeTotals);
  assert.equal(example.querySelector('strong')?.textContent, 'AWY 100–110 HOM');
  assert.equal(example.querySelector('span')?.textContent, 'Simulation 1 of 4');
  assert.equal(example.querySelector('small')?.textContent, 'This score occurred in 50% of simulations');
});

test('the single high-total game view is gone; the board and panel show forecasts only', () => {
  const model = score(false);
  const html = renderBoxScore(game, null, model, now);
  assert.equal(html.includes('Explore simulations'), false);
  assert.equal(html.includes('data-upside-scenario'), false);
  assert.equal(html.includes('95th percentile of the combined score'), false);
  const panel = renderPlayerPanel(game, rates(), model, '1');
  assert.equal(panel.includes('upside scenario'), false);
  assert.equal(panel.includes('average across all 10,000 games'), false);
});

test('an empty abbreviation falls back to the team name', () => {
  const blank: SlateGame = {
    ...game,
    away: { team_id: '17', name: 'Away Name', abbreviation: '' },
    home: { team_id: '2', name: 'Home Name', abbreviation: '' },
  };
  const html = renderBoxScore(blank, null, score(false), now);
  assert.match(html, /class="abbr away">Away Name</);
  assert.match(html, /class="abbr home">Home Name</);
  assert.match(html, /class="win-pct win-away">26 avg points</);
  assert.match(html, /class="win-pct win-home">11 avg points</);
  assert.equal(html.includes('undefined'), false);
});

test('OT is labeled only on an overtime draw', () => {
  const regulation = renderBoxScore(game, null, score(false), now);
  const overtime = renderBoxScore(game, null, score(true), now);
  assert.equal(regulation.includes('>OT<'), false);
  assert.match(regulation, /240 team-minutes · 5 × 48/);
  assert.match(overtime, />OT</);
  assert.match(overtime, /265 team-minutes · 5 × 53/);
  assert.equal(regulation.includes('265 minutes'), false);
  assert.equal(overtime.includes('265 minutes'), false);
  assert.equal(regulation.includes('265 team-minutes'), false);
  assert.equal(overtime.includes('240 team-minutes'), false);
});

test('the panel opens, swaps, and closes from the player button', () => {
  const model = score(false);
  const card = rates();
  const page = renderBoxScore(game, card, model, now);
  assert.match(page, /data-athlete="1"/);
  assert.equal(page.includes('data-panel'), false);
  const shell = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(shell, /data-region="games"/);
  assert.match(shell, /data-region="stage"/);
  assert.match(shell, /data-region="player"/);
  assert.match(shell, /data-panel/);
  assert.equal(nextPanelAthlete(null, '1'), '1');
  const open = renderPlayerPanel(game, card, model, '1');
  assert.match(open, /type="button" data-close/);
  assert.match(open, /Regular Player/);
  assert.match(open, /<dt>PTS<\/dt><dd>17<\/dd>/);
  assert.match(open, /Away Name/);
  assert.match(open, /Away · Away Name at Home Name/);
  assert.match(open, /data-block-toggle="panel-line"/);
  assert.match(open, /Minutes: 32\./);
  assert.match(open, /PG/);
  assert.match(open, /Guard/);
  assert.equal(open.includes('<a '), false);
  assert.equal(open.includes('title='), false);
  const swapped = renderPlayerPanel(game, card, model, '9');
  assert.match(swapped, /Home Player/);
  assert.equal(swapped.includes('Regular Player'), false);
  assert.equal(nextPanelAthlete('1', '9'), '9');
  assert.equal(nextPanelAthlete('1', '1'), null);
  assert.equal(nextPanelAthlete('1', null), null);
  const imgAt = open.indexOf('<img');
  const nameAt = open.indexOf('who-name');
  assert.ok(imgAt >= 0 && nameAt >= 0 && imgAt < nameAt);
  assert.match(open, /<img referrerpolicy="no-referrer" class="headshot" alt="Regular Player" src="https:\/\/a\.espncdn\.com\/i\/headshots\/nba\/players\/full\/1\.png"/);
});

test('a missing photo shows a monogram and says the photo is not in the data', () => {
  const model = score(false);
  model.away.players[1] = player({ athlete_id: 'player-x', name: 'Ghost Player' });
  const bare = renderPlayerPanel(game, { event_id: '1', players: [] }, model, 'player-x');
  assert.equal(bare.includes('<img'), false);
  assert.match(bare, /class="mono">G</);
  assert.match(bare, /Photo is not in the data\./);
  assert.equal(bare.includes('<a '), false);
  assert.equal(bare.includes('title='), false);
});

test('thin sample follows the 2026 and 2027 counts', () => {
  const model = score(false);
  const card = rates();
  const thin = renderPlayerPanel(game, card, model, '1');
  assert.match(thin, /Prior season \(2026\): 0 games\. This season \(2027\): 7 games\./);
  assert.match(thin, /Thin sample: no games in 2026 and fewer than 8 in 2027\./);
  assert.match(thin, /Shooting sample: 5 games\./);
  assert.match(thin, /No injury tag\./);
  assert.equal(thin.includes('Shot rates are the team and position prior.'), false);
  assert.match(thin, /Projected minutes: 32</);
  assert.equal(thin.includes('Team volume shock'), false);
  assert.equal(thin.includes('265 minutes'), false);
  assert.equal(thin.includes('265 team-minutes'), false);
  assert.equal(thin.includes('Overtime. This draw used 265 minutes.'), false);
  const eight = renderPlayerPanel(game, card, model, '9');
  assert.match(eight, /Prior season \(2026\): 0 games\. This season \(2027\): 8 games\./);
  assert.equal(eight.includes('Thin sample: no games in 2026 and fewer than 8 in 2027.'), false);
  assert.match(eight, /Uncertain availability\. The chance of playing is lower/);
  assert.equal(eight.includes('No injury tag.'), false);
  const out = renderPlayerPanel(game, card, model, '3');
  assert.match(out, /Out of the rotation \(out\)\./);
  assert.equal(out.includes('data-bucket'), false);
  const overtime = renderPlayerPanel(game, card, score(true), '1');
  assert.equal(overtime.includes('265 minutes'), false);
  assert.equal(overtime.includes('scaled to 240 team-minutes'), false);
});

test('a player with no shooting sample is told the shot rates are the prior', () => {
  const model = score(false);
  const flagged = renderPlayerPanel(
    game,
    {
      event_id: '1',
      players: [cardRow({ athlete_id: '2', name: 'Thin Player', shooting_games: 0, games: 1, missing_shooting: true })],
    },
    model,
    '2',
  );
  assert.match(flagged, /Shot mix uses the usual rates for his position/);
  const unlabeled = renderPlayerPanel(
    game,
    {
      event_id: '1',
      players: [cardRow({ athlete_id: '2', name: 'Thin Player', shooting_games: 0, games: 1 })],
    },
    model,
    '2',
  );
  assert.match(unlabeled, /Shot mix uses the usual rates for his position/);
});

test('missing optional fields do not throw', () => {
  const model = score(false);
  model.away.volumeShock = Number.NaN;
  const row: Partial<RatePlayer> = {
    athlete_id: '1',
    team_id: '17',
    minutes_weight: 1,
    questionable_widen: false,
    games_2027: 3,
    position: '',
  };
  const card = { event_id: '1', players: [row] };
  let html = '';
  assert.doesNotThrow(() => {
    html = renderPlayerPanel(game, card, model, '1');
  });
  assert.match(html, /Regular Player/);
  assert.match(html, /<dt>PTS<\/dt><dd>17<\/dd>/);
  assert.match(html, /Injury status is not in the data\./);
  assert.match(html, /Position is not in the data\./);
  assert.match(html, /Projected minutes: not in the data</);
  assert.match(html, /Field-goal attempts per minute: not in the data/);
  assert.equal(html.includes('Team volume shock'), false);
  assert.equal(html.includes('Thin sample:'), false);
  assert.equal(html.includes('undefined'), false);
  const missing = renderPlayerPanel(game, { players: [] }, model, '1');
  assert.match(missing, /No season count or minute rate for this player\./);
  assert.match(missing, /Regular Player/);
});

test('the layout keeps its win-bar colors and drops the removed probability-color scale', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  for (const hex of ['#4da6ff', '#5a7085', '#00e5a0']) {
    assert.ok(css.includes(hex), hex);
  }
  assert.equal(css.includes('[data-colors="on"]'), false);
  assert.equal(css.includes('.scenario-choice'), false);
  assert.match(css, /\.seg-away \{ background: #4da6ff; \}/);
  assert.match(css, /90rem/);
  assert.match(css, /4\.5rem/);
  assert.match(css, /22rem/);
  assert.match(css, /grid-template-columns:\s*minmax\(0, 1fr\) 22rem/);
  assert.match(css, /max-width:\s*800px/);
  assert.match(css, /150ms/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.equal(css.includes('880px'), false);
});
