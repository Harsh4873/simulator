import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { eloRatings } from '../src/esports/projection.ts';
import { esportsDocument, parseEsportsDocument, type EsportsDocument, type EsportsTitle } from '../src/esports/props.ts';
import { convolve, countPmf, evenLine, pmfChances, pmfMean, simulateMatch, teamTag } from '../src/esports/sim.ts';
import { esportsBoardClick, esportsGames, initialEsportsBoard, openEsportsPlayer, renderEsportsBoard, renderEsportsBox, renderEsportsGames } from '../src/esports/view.ts';
import { matchRatings, recentValues } from '../scripts/build-esports-slate.ts';

const NOW = new Date('2026-12-05T20:00:00Z');

function player(name: string, team: string, kills: number, second: 'assists' | 'headshots', other: number, extra: Record<string, unknown> = {}) {
  const scope: 'map' | 'game' = second === 'headshots' ? 'map' : 'game';
  return {
    name,
    team,
    props: [
      { stat: 'kills' as const, mean: kills, projection: { scope, mean: kills, p10: Math.max(0, Math.round(kills / 2)), p50: Math.round(kills), p90: Math.round(kills * 1.6), dispersion: 1.5 }, recent: [kills - 1, kills + 2, kills, kills + 1], ...extra },
      { stat: second, mean: other, projection: { scope, mean: other, p10: 0, p50: Math.round(other), p90: Math.round(other * 2), dispersion: 2 } },
    ],
  };
}

function fixture(): EsportsDocument {
  const titles: EsportsTitle[] = [
    {
      title: 'CS2',
      source: 'BO3.gg',
      matches: [
        {
          id: 'c1',
          start_time: '2026-12-05T23:00:00Z',
          teams: ['Team Vitality', 'BIG'],
          competition: 'Cup',
          status: 'upcoming',
          winner: null,
          score: null,
          best_of: 3,
          ratings: [1700, 1500],
          players: [player('zywoo', 'Team Vitality', 18.4, 'headshots', 8.2), player('tabsen', 'BIG', 15.1, 'headshots', 7.4)],
        },
      ],
    },
    {
      title: 'Dota 2',
      source: 'OpenDota',
      matches: [
        {
          id: '99',
          start_time: '2026-12-05T18:00:00Z',
          teams: ['Team Spirit', 'Tundra Esports'],
          competition: 'DreamLeague',
          status: 'finished',
          winner: 'Team Spirit',
          score: null,
          players: [player('Yatoro', 'Team Spirit', 7.6, 'assists', 10.7, { actual: 9 }), player('Pure', 'Tundra Esports', 6.2, 'assists', 9.1, { actual: 3 })],
        },
      ],
    },
  ];
  const doc = esportsDocument(titles, NOW, [{ title: 'Dota 2', stat: 'kills', rows: 600, coverage: 0.8, mae: 3, dispersion: 2, bias: 1 }]);
  const parsed = parseEsportsDocument(JSON.stringify(doc));
  assert.ok(parsed, 'the fixture parses with ratings, dispersion and recent games');
  return parsed;
}

const LONG_DECIMAL = /\d\.\d{2,}/;

test('a calibrated count sums to one, keeps its mean, and two maps convolve', () => {
  for (const [mean, dispersion] of [[7.6, 2], [18.4, 1.5], [0.4, 1], [3, 4]] as const) {
    const p = countPmf(mean, dispersion);
    assert.ok(Math.abs(p.reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
    assert.ok(Math.abs(pmfMean(p) - mean) < 0.05, `${mean} ${pmfMean(p)}`);
  }
  const map = countPmf(18, 1.5);
  assert.ok(Math.abs(pmfMean(convolve(map, map)) - 36) < 0.1);
  const line = evenLine(map);
  assert.equal(line % 1, 0.5, 'a default line is a real half point');
  const chances = pmfChances(map, line);
  assert.ok(Math.abs(chances.over - 0.5) < 0.1);
  assert.equal(chances.push, 0);
});

test('a match plays from the ratings, and a CS2 best of three runs two or three maps', () => {
  const doc = fixture();
  const [cs, dota] = esportsGames(doc);
  const first = simulateMatch(doc, cs!.title, cs!.match, 4_000);
  const again = simulateMatch(doc, cs!.title, cs!.match, 4_000);
  assert.equal(first.winShare, again.winShare, 'the same seed plays the same games');
  assert.ok(first.chance! > 0.7 && first.winShare > 0.75, `a 200-point favorite takes most series: ${first.winShare}`);
  assert.ok([...first.maps].every((maps) => maps === 2 || maps === 3));
  const zywoo = first.players.find((row) => row.player.name === 'zywoo')!;
  const maps = [...first.maps].reduce((sum, value) => sum + value, 0) / first.draws;
  const series = [...zywoo.draws.kills!].reduce((sum, value) => sum + value, 0) / first.draws;
  assert.ok(Math.abs(series - 18.4 * maps) < 1, `series kills ${series} vs ${18.4 * maps}`);
  const unrated = simulateMatch(doc, dota!.title, dota!.match, 4_000);
  assert.equal(unrated.chance, null);
  assert.ok(Math.abs(unrated.winShare - 0.5) < 0.05);
  assert.ok([...unrated.maps].every((value) => value === 1));
});

test('the games tab shows cards with Simulate, a title filter, and no ranges', () => {
  const doc = fixture();
  const html = renderEsportsGames(doc, NOW);
  assert.match(html, /data-esp-simulate="CS2\|c1"/);
  assert.match(html, /data-esp-simulate="Dota 2\|99"/);
  assert.match(html, /<p class="game-notes">[^<]*Team Spirit won/);
  assert.match(html, /Cup, Best of 3/);
  assert.match(html, /data-esp-title="CS2"/);
  assert.doesNotMatch(html, /p10|p90|range|10th|90th|not fitted|How these/i);
  const only = renderEsportsGames(doc, NOW, 'Dota 2');
  assert.doesNotMatch(only, /data-esp-simulate="CS2/);
  assert.equal(teamTag('Team Vitality'), 'TV');
  assert.equal(teamTag('GamerLegion'), 'GL');
  assert.equal(teamTag('BIG'), 'BIG');
});

test('the box score shows the win chance, team and player lines, and no long decimals or ranges', () => {
  const doc = fixture();
  const game = esportsGames(doc)[0]!;
  const html = renderEsportsBox(game, simulateMatch(doc, game.title, game.match, 2_000));
  assert.match(html, /data-esp-back/);
  assert.match(html, /Win chance, series/);
  assert.match(html, /Goes 3 maps \d+%/);
  assert.match(html, /K\/MAP/);
  assert.match(html, /K\/SERIES/);
  assert.match(html, /data-esp-open="CS2\|c1\|zywoo"/);
  assert.match(html, /<span class="stat">18<\/span>/);
  const visible = html.replace(/(aria-label|style)="[^"]*"/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '');
  assert.doesNotMatch(visible, LONG_DECIMAL);
  assert.doesNotMatch(visible, /10th|90th|range/i);
  const dota = esportsGames(doc)[1]!;
  const finished = renderEsportsBox(dota, simulateMatch(doc, dota.title, dota.match, 2_000));
  assert.match(finished, /data-actual>had 9</);
  assert.match(finished, /don’t have enough results to rate yet/);
});

test('the projections board grades every player at a half-point line, and a pick opens his histogram and recent games', () => {
  const doc = fixture();
  let state = initialEsportsBoard();
  let html = renderEsportsBoard(doc, state);
  // Upcoming matches lead the board: only the CS2 match is open, read over maps 1-2 for a best of three.
  assert.match(html, /zywoo/);
  assert.doesNotMatch(html, /Yatoro/);
  assert.match(html, /maps 1–2/);
  assert.match(html, /<span class="pick-value">37<\/span>/);
  assert.match(html, /<span class="pick-label">Line<\/span><span class="pick-value">\d+\.5<\/span>/);
  assert.doesNotMatch(html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/style="[^"]*"/g, ''), LONG_DECIMAL);

  const { document } = parseHTML(`<div id="root">${html}</div>`);
  const pick = document.querySelector('[data-espb-player="CS2|c1|zywoo"]')!;
  state = esportsBoardClick(pick as unknown as Element, state, doc)!;
  assert.equal(state.player, 'CS2|c1|zywoo');
  html = renderEsportsBoard(doc, state);
  assert.match(html, /espb-detail/);
  assert.match(html, /data-espb-line/);
  assert.match(html, /in 10,000 simulations/);

  // A finished Dota 2 player opened from his box score shows his result against the line and his recent games.
  state = openEsportsPlayer(doc, 'Dota 2|99|Yatoro', state);
  assert.equal(state.title, 'Dota 2');
  html = renderEsportsBoard(doc, { ...state, line: '6.5' });
  assert.match(html, /Final: <strong>9<\/strong> kills, over 6\.5\./);
  assert.match(html, /L4 avg/);
  assert.match(html, /Had 9/);
  const searched = renderEsportsBoard(doc, { ...initialEsportsBoard(), title: 'Dota 2', query: 'tundra' });
  assert.match(searched, /Pure/);
  assert.doesNotMatch(searched, /Yatoro<\/span>/);
});

test('the build publishes ratings only when both teams are rated, and the last ten earlier values', () => {
  const ratings = eloRatings([
    { id: 'a', at: 1, a: 'X', b: 'Y', score: 1 },
    { id: 'b', at: 2, a: 'X', b: 'Y', score: 1 },
    { id: 'c', at: 3, a: 'Z', b: 'Y', score: 0 },
  ]);
  const both = matchRatings(ratings, 'X', 'Y', 10);
  assert.ok(both.ratings && both.ratings[0] > both.ratings[1]);
  assert.deepEqual(matchRatings(ratings, 'X', 'Z', 10), {}, 'Z has one result');
  assert.deepEqual(matchRatings(ratings, null, 'Y', 10), {});
  const rows = Array.from({ length: 14 }, (_, index) => ({ id: `g${index}`, start: index, value: index === 3 ? null : index + 0.25 }));
  const recent = recentValues([...rows, { id: 'shown', start: 50, value: 99 }], 'shown', 50);
  assert.equal(recent.length, 10);
  assert.deepEqual(recent.slice(-2), [12.3, 13.3]);
  assert.ok(!recent.includes(99));
});
