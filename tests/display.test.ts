import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  empiricalPercent,
  nextPanelAthlete,
  playerHeadshotUrl,
  shownPercent,
  teamLogoUrl,
  sportFromStorage,
  themeFromStorage,
  typicalityBucket,
  winCounts,
} from '../src/display.ts';

test('empirical percent is the share at or below the shown integer', () => {
  assert.equal(empiricalPercent([], 4), 50);
  assert.equal(empiricalPercent([1, 2, 2, 4], 2), 75);
  assert.equal(empiricalPercent([1, 2, 2, 4], 0), 0);
  assert.equal(empiricalPercent([1, 2, 2, 4], 4), 100);
  assert.equal(shownPercent([1, 2, 2, 4], 2), 75);
  assert.equal(shownPercent([1, 2, 3], 1), 33);
  assert.equal(shownPercent([1, 2, 3], 2), 67);
});

test('typicality bucket is pure', () => {
  const cases: [number, boolean, number][] = [
    [50, false, 0],
    [43, false, 0],
    [57, false, 0],
    [42, false, 1],
    [58, false, 1],
    [35, false, 1],
    [65, false, 1],
    [34, false, 2],
    [66, false, 2],
    [26, false, 3],
    [74, false, 3],
    [18, false, 4],
    [82, false, 4],
    [10, false, 5],
    [90, false, 5],
    [4, false, 6],
    [96, false, 6],
    [0, false, 6],
    [100, false, 6],
    [100, true, 0],
    [0, true, 0],
  ];
  for (const [percent, constant, bucket] of cases) {
    assert.equal(typicalityBucket(percent, constant), bucket);
    assert.equal(typicalityBucket(percent, constant), typicalityBucket(percent, constant));
  }
});

test('win counts sum to the draws', () => {
  const away = [10, 8, 7, 5];
  const home = [9, 8, 9, 6];
  const counts = winCounts(away, home);
  assert.equal(counts.away + counts.tie + counts.home, away.length);
  assert.equal(counts.away, 1);
  assert.equal(counts.tie, 1);
  assert.equal(counts.home, 2);

  const manyAway = new Array<number>(10000).fill(5);
  const manyHome = new Array<number>(10000).fill(4);
  manyHome[0] = 5;
  manyHome[1] = 9;
  const many = winCounts(manyAway, manyHome);
  assert.equal(many.away + many.tie + many.home, 10000);
  assert.equal(many.tie, 1);
  assert.equal(many.home, 1);
  assert.equal(many.away, 9998);
});

test('theme follows an exact stored value, then the light preference', () => {
  assert.equal(themeFromStorage(null, false), 'dark');
  assert.equal(themeFromStorage(null, true), 'light');
  assert.equal(themeFromStorage('light', false), 'light');
  assert.equal(themeFromStorage('dark', true), 'dark');
  assert.equal(themeFromStorage('system', false), 'dark');
  assert.equal(themeFromStorage('system', true), 'light');
  assert.equal(themeFromStorage('', true), 'light');
  assert.equal(themeFromStorage('Light', false), 'dark');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('simulator.theme'));
  assert.ok(html.includes('prefers-color-scheme'));
  assert.ok(html.includes('data-theme-toggle'));
});

test('sport follows an exact stored value and treats anything else as nba', () => {
  assert.equal(sportFromStorage('cbb'), 'cbb');
  assert.equal(sportFromStorage('nfl'), 'nfl');
  assert.equal(sportFromStorage('esports'), 'esports');
  assert.equal(sportFromStorage('junk'), 'nba');
  assert.equal(sportFromStorage(null), 'nba');
  assert.equal(sportFromStorage(''), 'nba');
  assert.equal(sportFromStorage('NFL'), 'nba');
  assert.equal(sportFromStorage('nba'), 'nba');
  assert.equal(
    sportFromStorage(() => {
      throw new Error('storage blocked');
    }),
    'nba',
  );
});

test('team logos prefer an ESPN url and otherwise derive a two- or three-letter mark', () => {
  const stored = 'https://a.espncdn.com/i/teamlogos/nba/500/bkn.png';
  assert.equal(teamLogoUrl({ abbreviation: 'BOS', logo_url: stored }), stored);
  assert.equal(
    teamLogoUrl({ abbreviation: 'BKN', logo_url: 'https://example.test/bkn.png' }),
    'https://a.espncdn.com/i/teamlogos/nba/500/scoreboard/bkn.png',
  );
  assert.equal(teamLogoUrl({ abbreviation: 'NY' }), 'https://a.espncdn.com/i/teamlogos/nba/500/scoreboard/ny.png');
  assert.equal(teamLogoUrl({ abbreviation: 'SA' }), 'https://a.espncdn.com/i/teamlogos/nba/500/scoreboard/sa.png');
  assert.equal(teamLogoUrl({ abbreviation: '' }), null);
  assert.equal(teamLogoUrl({ abbreviation: '', logo_url: 'https://example.test/x.png' }), null);
});

test('headshots prefer an ESPN url and otherwise derive a numeric id', () => {
  assert.equal(
    playerHeadshotUrl({ athlete_id: '3064514' }),
    'https://a.espncdn.com/i/headshots/nba/players/full/3064514.png',
  );
  const stored = 'https://a.espncdn.com/i/headshots/nba/players/full/99.png';
  assert.equal(playerHeadshotUrl({ athlete_id: '1', headshot_url: stored }), stored);
  assert.equal(playerHeadshotUrl({ athlete_id: 'abc' }), null);
  assert.equal(playerHeadshotUrl({ athlete_id: 'abc', headshot_url: 'https://example.test/a.png' }), null);
});

test('the panel toggles, swaps, and closes', () => {
  assert.equal(nextPanelAthlete('a', 'a'), null);
  assert.equal(nextPanelAthlete('a', 'b'), 'b');
  assert.equal(nextPanelAthlete('a', null), null);
  assert.equal(nextPanelAthlete(null, 'b'), 'b');
});
