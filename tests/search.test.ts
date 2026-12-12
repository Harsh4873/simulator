import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCbbSlate } from '../src/cbb/slate.ts';
import { parseEsportsDocument } from '../src/esports/props.ts';
import { parseFeedSlate } from '../src/feed.ts';
import { parseNhlSlate } from '../src/nhl/feed.ts';
import { buildSearchIndex, matchScore, normalize, searchEntries, type SearchEntry, type SearchPlayer, type SearchTeam } from '../src/search/index.ts';
import { actualText, openTargetFor, projText, renderSearch, renderSearchResults } from '../src/search/view.ts';
import type { RateCard, Slate } from '../src/types.ts';

const data = (name: string) => readFileSync(new URL(`../public/data/${name}`, import.meta.url), 'utf8');

function index(): SearchEntry[] {
  return buildSearchIndex({
    nba: { slate: JSON.parse(data('slate.json')) as Slate, card: JSON.parse(data('rate-card.json')) as RateCard, sim: () => null },
    nhl: parseNhlSlate(data('nhl.json')),
    nfl: parseFeedSlate(data('nfl.json'), 'nfl'),
    cbb: parseCbbSlate(data('cbb.json')),
    esports: parseEsportsDocument(data('esports.json')),
  });
}

test('the index holds players and teams from every league with a card', () => {
  const entries = index();
  const leagues = new Set(entries.map((entry) => entry.league));
  const nhl = parseNhlSlate(data('nhl.json'));
  const cbb = parseCbbSlate(data('cbb.json'));
  const slate = JSON.parse(data('slate.json')) as Slate;
  if (slate.games.length) assert.ok(leagues.has('nba'));
  if (nhl && nhl.games.length + nhl.later.length) assert.ok(leagues.has('nhl'));
  if (cbb && cbb.games.length + cbb.later.length) assert.ok(leagues.has('cbb'));
  assert.ok(entries.some((entry) => entry.kind === 'team'));
  assert.ok(entries.some((entry) => entry.kind === 'player'));
  const keys = entries.map((entry) => entry.key);
  assert.equal(new Set(keys).size, keys.length, 'keys are unique');
});

test('a player found by name opens with his games and lines', (t) => {
  const entries = index();
  const player = entries.find((entry): entry is SearchPlayer => entry.kind === 'player' && entry.league === 'nhl' && entry.appearances.length > 0);
  if (!player) return t.skip('no NHL players on the committed card');
  const hits = searchEntries(entries, player.name.toUpperCase());
  assert.equal(hits[0]?.key, player.key);
  const html = renderSearchResults(entries, { query: player.name, open: player.key });
  assert.match(html, /search-detail/);
  assert.match(html, /SOG|SV/);
  assert.match(html, /<em>Win chances<\/em> \w+ \d+% · \w+ \d+%/);
  assert.doesNotMatch(html, /Sim score|\d\.\d/);
});

test('NHL search shows both win chances when rounded goal averages coincide', () => {
  const team: SearchTeam = {
    kind: 'team', key: 'nhl:BOS', league: 'nhl', group: null, name: 'Boston Bruins', abbr: 'BOS',
    logo: null, record: null, open: { kind: 'sport', league: 'nhl' },
    games: [{
      league: 'nhl', id: '1', start: '2026-12-10T23:00:00Z', team: 'BOS', opp: 'TOR', home: false,
      status: 'final', teamScore: 2, oppScore: 4, win: 0.45, projTeam: 2.9, projOpp: 3.2, competition: null, box: [],
    }],
  };
  const render = () => renderSearchResults([team], { query: 'Boston', open: team.key });
  const html = render();
  assert.match(html, /Win chances<\/em> BOS 45% · TOR 55%/);
  assert.match(html, /L 2–4/);
  assert.doesNotMatch(html, /avg goals|Sim score|3–3/);
  team.games[0]!.projOpp = 3.6;
  assert.match(render(), /Rounded avg goals<\/em> BOS 3 · TOR 4/);
});

test('a team opens with each game and its box score or sim lines', (t) => {
  const entries = index();
  const team = entries.find((entry): entry is SearchTeam => entry.kind === 'team' && entry.league === 'cbb' && entry.games.some((game) => game.box.length > 0));
  if (!team) return t.skip('no college games on the committed card');
  assert.equal(searchEntries(entries, team.abbr)[0]?.key === team.key || searchEntries(entries, team.name)[0]?.key === team.key, true);
  const html = renderSearchResults(entries, { query: team.name, open: team.key });
  assert.match(html, /search-box/);
  if (team.games.some(game => game.projTeam !== null && game.projOpp !== null)) assert.match(html, /Avg points<\/em>/);
  assert.match(html, /data-search-open/);
  assert.doesNotMatch(html, /\d\.\d/);
  assert.deepEqual(openTargetFor(entries, team.key, -1), { kind: 'sport', league: 'cbb' });
});

test('matching ignores accents and case, and prefers name starts', () => {
  assert.equal(normalize('Jokić  Nikola'), 'jokic nikola');
  const make = (name: string, team = 'DEN'): SearchPlayer => ({ kind: 'player', key: name, league: 'nba', group: null, name, team, teamName: 'Denver Nuggets', position: 'C', headshot: null, logo: null, appearances: [], last: null });
  assert.equal(matchScore(make('Nikola Jokić'), 'jokic'), 2);
  assert.equal(matchScore(make('Nikola Jokić'), 'nik'), 1);
  assert.equal(matchScore(make('Nikola Jokić'), 'nuggets'), 4);
  assert.equal(matchScore(make('Nikola Jokić'), 'zz'), null);
  assert.equal(matchScore(make('Nikola Jokić'), ''), null);
});

test('numbers print whole', () => {
  assert.equal(projText(3.456), '3');
  assert.equal(projText(228.6), '229');
  assert.equal(projText(null), '–');
  assert.equal(actualText(4), '4');
  assert.equal(actualText(18.25), '18');
});

test('short queries list nothing and the page renders its field', () => {
  const entries = index();
  const html = renderSearch(entries, { query: 'a', open: null }, false);
  assert.match(html, /data-search-input/);
  assert.doesNotMatch(html, /search-hit/);
});
