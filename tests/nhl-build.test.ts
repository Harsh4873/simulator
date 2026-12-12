import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chicagoDate } from '../src/date.ts';
import type { NhlBoxGame } from '../src/nhl/boxscore.ts';
import { parseNhlCache } from '../src/nhl/boxscore.ts';
import { parseNhlSlate, renderNhlSlate } from '../src/nhl/feed.ts';
import { buildNhlSlate } from '../scripts/build-nhl-slate.ts';
import { nhlSeason, summaryOf } from './helpers/nhl-season.ts';

const teamId = (abbr: string) => String(abbr.charCodeAt(1));

function event(id: string, start: string, home: string, away: string, state: 'pre' | 'post', scores: [number, number] | null, detail = 'Final') {
  const side = (abbr: string, homeAway: 'home' | 'away', score: number | null) => ({
    homeAway,
    ...(score === null ? {} : { score: String(score) }),
    team: { id: teamId(abbr), displayName: `${abbr} Club`, abbreviation: abbr, color: '112233' },
    records: [{ type: 'ytd', summary: '10-8-2' }],
  });
  return {
    id,
    date: start,
    season: { year: 2027, type: 2 },
    competitions: [{
      status: { type: { state, completed: state === 'post', shortDetail: state === 'post' ? detail : '7:00 PM' } },
      venue: { fullName: `${home} Arena` },
      competitors: [side(home, 'home', scores ? scores[0] : null), side(away, 'away', scores ? scores[1] : null)],
    }],
  };
}

test('the NHL build reads the season once, caches its box scores and publishes team and player projections', async () => {
  const { games, teams } = nhlSeason(24, 21, 16);
  const byDay = new Map<string, NhlBoxGame[]>();
  for (const game of games) {
    const day = chicagoDate(new Date(game.start_time));
    byDay.set(day, [...(byDay.get(day) ?? []), game]);
  }
  const lastDay = [...byDay.keys()].sort().at(-1)!;
  // "Now" is the afternoon after the last game day, with two games scheduled tonight.
  const now = new Date(Date.parse(`${lastDay}T12:00:00Z`) + 86_400_000 + 8 * 3_600_000);
  const today = chicagoDate(now);
  const tonight = [
    event('900001', new Date(now.getTime() + 6 * 3_600_000).toISOString(), teams[15]!.abbr, teams[0]!.abbr, 'pre', null),
    event('900002', new Date(now.getTime() + 7 * 3_600_000).toISOString(), teams[1]!.abbr, teams[14]!.abbr, 'pre', null),
  ];
  const summaries = new Map(games.map((game) => [game.id, summaryOf(game)]));
  const calls: string[] = [];
  const original = globalThis.fetch;
  const actualNow = Date.now;
  let slowProps = false;
  let elapsed = 0;
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'nhl-build-'));
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const date = /scoreboard\?dates=(\d{8})$/.exec(url)?.[1];
    if (date) {
      const day = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
      const played = (byDay.get(day) ?? []).map((game) => event(game.id, game.start_time, game.home.abbr, game.away.abbr, 'post', [game.home.score, game.away.score], game.periods === 5 ? 'Final/SO' : 'Final'));
      return json({ leagues: [{ season: { year: 2027, startDate: '2026-10-07T07:00Z' } }], events: day === today ? tonight : played });
    }
    if (url.includes('/events/900001/') && url.includes('/propBets') && slowProps) {
      elapsed += 6 * 3_600_000 + 1;
      return json({ items: [] });
    }
    const summaryId = /summary\?event=(\d+)$/.exec(url)?.[1];
    if (summaryId) {
      if (summaryId.startsWith('9000')) return json({ header: { competitions: [{ status: { type: { state: 'pre' } } }] }, injuries: [{ injuries: [{ athlete: { id: `${teams[15]!.abbr}-0` }, status: 'Out' }] }] });
      return json(summaries.get(summaryId));
    }
    const roster = /teams\/(\d+)\/roster$/.exec(url)?.[1];
    if (roster) {
      const team = teams.find((item) => teamId(item.abbr) === roster)!;
      const items = Array.from({ length: 18 }, (_, index) => ({ id: `${team.abbr}-${index}`, displayName: `${team.abbr} Skater ${index}`, position: { abbreviation: index < 12 ? (index % 3 === 0 ? 'C' : 'RW') : 'D' }, injuries: [] }));
      items.push({ id: `${team.abbr}-g0`, displayName: `${team.abbr} Goalie 0`, position: { abbreviation: 'G' }, injuries: [] }, { id: `${team.abbr}-g1`, displayName: `${team.abbr} Goalie 1`, position: { abbreviation: 'G' }, injuries: [] });
      return json({ team: { id: roster }, athletes: [{ position: 'Skaters', items }] });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
  try {
    process.chdir(dir);
    await buildNhlSlate(now);
    const cache = parseNhlCache(readFileSync('data/nhl-cache.json', 'utf8'));
    assert.ok(cache);
    assert.equal(cache.games.length, games.length);
    assert.equal(cache.through, lastDay);
    const slate = parseNhlSlate(readFileSync('public/data/nhl.json', 'utf8'));
    assert.ok(slate, 'published slate parses');
    const saved = JSON.parse(readFileSync('data/nhl-forecasts/2027.json', 'utf8')) as {id: string; tip: string; last: {at: string; home_win: number}}[];
    const issued = saved.find(row => row.id === '900001')!;
    assert.ok(Date.parse(issued.last.at) < Date.parse(issued.tip));
    assert.equal(issued.last.home_win, slate.games.find(g => g.id === issued.id)!.sim!.home_win);
    assert.ok(!saved.some(row => games.some(g => g.id === row.id)), 'already played games are never archived as pregame');

    assert.equal(slate.games.length, 2 + (byDay.get(lastDay)?.length ?? 0));
    assert.ok(slate.model.validation && slate.model.validation.games > 100);
    assert.ok(slate.model.validation.overtime && slate.model.validation.one_goal);
    const markup = renderNhlSlate(slate, now);
    assert.match(markup, /tied after 60 minutes in [\d.]+% of simulations and [\d.]+% of actual games/);
    assert.match(markup, /One goal separated the teams/);
    assert.match(markup, /winning margin was at least four goals/);
    assert.match(markup, /Teams won by an average/);
    const invalid = structuredClone(slate);
    invalid.model.validation!.overtime!.projected = 1.2;
    assert.equal(parseNhlSlate(JSON.stringify(invalid)), null);
    // Whether or not this random season passes the check, every card carries a forecast (a baseline one when it misses).
    const tonightCard = slate.games.find((game) => game.id === '900001')!;
    assert.ok(tonightCard.sim);
    assert.equal(tonightCard.sim.plan?.scoring, 'v5');
    assert.equal(tonightCard.sim.players.some((player) => player.id === `${teams[15]!.abbr}-0`), false, 'a player listed out does not dress');
    assert.equal(tonightCard.sim.players.filter((player) => player.side === 'home' && player.position !== 'G').length, 17, 'the other seventeen skaters dress');
    assert.ok(tonightCard.sim.players.some((player) => player.position === 'G'));
    const final = slate.games.find((game) => game.status === 'final' && game.sim)!;
    assert.ok(final.sim!.players.every((player) => player.actual !== undefined));
    // A second run reads only today's window: no season scoreboards and no box scores again.
    calls.length = 0;
    // The second run's prop response arrives after the first puck drop.
    const beforeLines = JSON.parse(readFileSync(`data/nhl-lines/${today}.json`, 'utf8'));
    const firstLine = beforeLines.games.find((row: {event_id: string}) => row.event_id === '900001');
    assert.ok(firstLine);
    slowProps = true;
    Date.now = () => actualNow() + elapsed;
    await buildNhlSlate(new Date(now.getTime() + 600_000));
    const afterLines = JSON.parse(readFileSync(`data/nhl-lines/${today}.json`, 'utf8'));
    assert.deepEqual(afterLines.games.find((row: {event_id: string}) => row.event_id === '900001'), firstLine);
    const afterScores = JSON.parse(readFileSync('data/nhl-forecasts/2027.json', 'utf8'));
    assert.deepEqual(afterScores.find((row: {id: string}) => row.id === '900001'), issued);
    const afterSlate = parseNhlSlate(readFileSync('public/data/nhl.json', 'utf8'))!;
    assert.equal(afterSlate.games.find((g) => g.id === '900001')!.frozen_at, slate.generated_at);
    assert.ok(Date.parse(afterSlate.generated_at) >= Date.parse(issued.tip));
    assert.equal(calls.filter((url) => url.includes('summary?event=4')).length, 0);
    assert.ok(calls.filter((url) => url.includes('scoreboard?dates=')).length <= 3);
  } finally {
    Date.now = actualNow;
    process.chdir(cwd);
    globalThis.fetch = original;
    rmSync(dir, { recursive: true, force: true });
  }
});
