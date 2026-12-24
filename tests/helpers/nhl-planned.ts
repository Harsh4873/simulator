import { publishedSim } from '../../scripts/build-nhl-slate.ts';
import { chicagoDate, shiftChicagoDate } from '../../src/date.ts';
import type { NhlFeedGame, NhlFeedSlate } from '../../src/nhl/feed.ts';
import { IDENTITY_CALIBRATION, nhlSeed, planGame, publishCalibration, publishPlan, simulateGame, type NhlCalibration } from '../../src/nhl/projection.ts';
import { nhlSeason } from './nhl-season.ts';

export const CALIBRATION: NhlCalibration = { ...IDENTITY_CALIBRATION, sigma: 0.15, temperature: 0.8, goal: { a: -0.05, b: 0.95 }, spread: { shots: 1.1, saves: 0.9 }, bias: { 'C:shots': 0.97 } };

/** A game card with a published plan, built the way the NHL builder builds one. */
export function plannedGame(now: Date, status: NhlFeedGame['status'] = 'scheduled'): NhlFeedGame {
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

export function slateWith(game: NhlFeedGame, now: Date): NhlFeedSlate {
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
