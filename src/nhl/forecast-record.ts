import type { NhlFeedSlate } from './feed.ts';
import type { NhlBoxGame } from './boxscore.ts';

interface Forecast {
  at: string;
  home_win: number;
  goals: number;
  low: number;
  high: number;
  prior_home_win: number;
  prior_goals: number | null;
}

export interface PregameNhlRecord {
  id: string;
  tip: string;
  home: string;
  away: string;
  version: string;
  first: Forecast;
  last: Forecast;
}

/** Record the actual pregame card, including baselines, whether or not a book offered a line. */
export function captureNhlForecasts(previous: PregameNhlRecord[], slate: NhlFeedSlate, boxes: NhlBoxGame[], savedAt: Date): PregameNhlRecord[] {
  const records = new Map<string, PregameNhlRecord>();
  const key = (r: Pick<PregameNhlRecord, 'id' | 'tip' | 'version'>) => JSON.stringify([r.id, r.tip, r.version]);
  for (const r of previous) records.set(key(r), r);
  const version = slate.model.fitted ? slate.model.name : `${slate.model.name}-baseline`;
  const at = savedAt.toISOString();
  if (!(Date.parse(slate.generated_at) <= savedAt.getTime())) return previous;
  const history = boxes.filter(game => Date.parse(game.start_time) < Date.parse(slate.generated_at));
  const priorHome = (5 + history.filter(g => g.home.score > g.away.score).length) / (10 + history.length);
  const priorGoals = history.length ? history.reduce((n, g) => n + g.home.score + g.away.score, 0) / history.length : null;
  for (const g of [...slate.games, ...(slate.later ?? [])]) {
    if (!g.sim || !g.projection || g.status !== 'scheduled' || g.frozen_at || g.rebuilt ||
        g.home.score !== null || g.away.score !== null || !(savedAt.getTime() < Date.parse(g.start_time))) continue;
    const tip = new Date(g.start_time).toISOString();
    const issued = {at, home_win: g.sim.home_win, goals: g.sim.combined.mean, low: g.sim.combined.p10, high: g.sim.combined.p90,
      prior_home_win: priorHome, prior_goals: priorGoals};
    const id = key({id: g.id, tip, version});
    const old = records.get(id);
    if (old && (Date.parse(old.last.at) >= savedAt.getTime() || old.home !== g.home.abbreviation || old.away !== g.away.abbreviation)) continue;
    records.set(id, {id: g.id, tip, version, home: g.home.abbreviation, away: g.away.abbreviation, first: old?.first ?? issued, last: issued});
  }
  return [...records.values()].sort((a, b) => a.tip.localeCompare(b.tip) || a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
}

/** A reschedule or a change of sides belongs to a different forecast. Normalize equivalent ISO timestamps. */
export function matchesNhlFinal(game: NhlBoxGame, id: string, tip: string, home: string, away: string): boolean {
  return game.id === id && Date.parse(game.start_time) === Date.parse(tip) && game.home.abbr === home && game.away.abbr === away;
}

export function nhlForwardScores(records: PregameNhlRecord[], finals: ReadonlyMap<string, NhlBoxGame>) {
  const scores = new Map<string, {saved: number; settled: number; brier: number; priorBrier: number; totalError: number; priorError: number; priorGames: number; observedGoals: number; bias: number; covered: number}>();
  for (const r of records) {
    const s = scores.get(r.version) ?? {saved: 0, settled: 0, brier: 0, priorBrier: 0, totalError: 0, priorError: 0, priorGames: 0, observedGoals: 0, bias: 0, covered: 0};
    scores.set(r.version, s);
    s.saved++;
    const game = finals.get(r.id);
    if (!game || !matchesNhlFinal(game, r.id, r.tip, r.home, r.away) ||
        !(Date.parse(r.last.at) < Date.parse(r.tip))) continue;
    const y = Number(game.home.score > game.away.score);
    const total = game.home.score + game.away.score;
    s.settled++;
    s.brier += (r.last.home_win - y) ** 2;
    s.priorBrier += (r.last.prior_home_win - y) ** 2;
    s.totalError += Math.abs(r.last.goals - total);
    s.observedGoals += total;
    s.bias += r.last.goals - total;
    s.covered += Number(r.last.low <= total && total <= r.last.high);
    if (r.last.prior_goals !== null) {
      s.priorGames++;
      s.priorError += Math.abs(r.last.prior_goals - total);
    }
  }
  return scores;
}
