import { chicagoDate } from '../date.ts';
import type { NhlBoxGame, NhlLine, NhlTeamBox } from './boxscore.ts';
import type { NhlDist, NhlFeedStat, NhlRecentGame } from './feed.ts';
import type { SimulatedGame } from './projection.ts';

/** Stats the projections tab shows for a skater and for a goalie. */
export const SKATER_PROPS: readonly NhlFeedStat[] = ['shots', 'points', 'goals', 'assists', 'blocks'];
export const GOALIE_PROPS: readonly NhlFeedStat[] = ['saves', 'goals_against'];
/** Team games in a player's recent log. */
export const RECENT_GAMES = 10;

const round3 = (value: number) => Math.round(value * 1_000) / 1_000;

/**
 * The share of played draws at each whole value, from `lo` up. Shares under 1 in 1,000 at either end are dropped so a
 * goalie's saves do not carry thirty empty slots. When `atLeastOne` is given (a calibrated chance of one or more), the
 * zero slot is set to its complement and the rest rescaled, so the chart agrees with the goal, assist and point chances.
 */
export function distOf(values: readonly number[], atLeastOne?: number): NhlDist | null {
  if (!values.length) return null;
  const counts = new Map<number, number>();
  for (const value of values) {
    const whole = Math.max(0, Math.round(value));
    counts.set(whole, (counts.get(whole) ?? 0) + 1);
  }
  const max = Math.max(...counts.keys());
  let shares = Array.from({ length: max + 1 }, (_, index) => (counts.get(index) ?? 0) / values.length);
  if (atLeastOne !== undefined && Number.isFinite(atLeastOne)) {
    const above = 1 - shares[0]!;
    const target = Math.min(1, Math.max(0, atLeastOne));
    if (above > 0) shares = shares.map((share, index) => (index === 0 ? 1 - target : (share / above) * target));
  }
  let lo = 0;
  while (lo < shares.length - 1 && shares[lo]! < 0.001) lo += 1;
  let hi = shares.length - 1;
  while (hi > lo && shares[hi]! < 0.001) hi -= 1;
  return { lo, p: shares.slice(lo, hi + 1).map(round3) };
}

/** Per-player histograms from a simulated game's draws, keyed by player id. */
export function playerDists(result: SimulatedGame): Map<string, Partial<Record<NhlFeedStat, NhlDist>>> {
  const out = new Map<string, Partial<Record<NhlFeedStat, NhlDist>>>();
  for (const player of result.projection.players) {
    const tally = result.raw.tally.get(player.id);
    if (!tally) continue;
    const played: number[] = [];
    for (let draw = 0; draw < tally.active.length; draw += 1) if (tally.active[draw]) played.push(draw);
    if (!played.length) continue;
    const goalie = player.position === 'G';
    const dists: Partial<Record<NhlFeedStat, NhlDist>> = {};
    for (const stat of goalie ? GOALIE_PROPS : SKATER_PROPS) {
      const values = played.map((draw) => (stat === 'points' ? tally.goals[draw]! + tally.assists[draw]! : tally[stat as Exclude<NhlFeedStat, 'points'>][draw]!));
      const chance = stat === 'goals' ? player.goal : stat === 'assists' ? player.assist : stat === 'points' ? player.point : undefined;
      const dist = distOf(values, chance);
      if (dist) dists[stat] = dist;
    }
    out.set(player.id, dists);
  }
  return out;
}

function sideOf(game: NhlBoxGame, abbr: string): { mine: NhlTeamBox; theirs: NhlTeamBox; home: boolean } | null {
  if (game.home.abbr === abbr) return { mine: game.home, theirs: game.away, home: true };
  if (game.away.abbr === abbr) return { mine: game.away, theirs: game.home, home: false };
  return null;
}

export function lineValue(line: NhlLine, stat: NhlFeedStat): number {
  if (stat === 'points') return line.goals + line.assists;
  if (stat === 'goals_against') return Math.max(0, line.shots_against - line.saves);
  return line[stat];
}

/**
 * A team's last finished games before `asOf`, oldest first, and each listed player's value in them (null when he did
 * not dress, or for a goalie, did not play).
 */
export function recentLog(
  games: readonly NhlBoxGame[],
  abbr: string,
  asOf: number,
  players: readonly { id: string; position: string }[],
  count = RECENT_GAMES,
): { games: NhlRecentGame[]; values: Map<string, Partial<Record<NhlFeedStat, (number | null)[]>>> } {
  const mine = games
    .filter((game) => Date.parse(game.start_time) < asOf)
    .map((game) => ({ game, side: sideOf(game, abbr) }))
    .filter((row): row is { game: NhlBoxGame; side: NonNullable<ReturnType<typeof sideOf>> } => row.side !== null)
    .sort((a, b) => a.game.start_time.localeCompare(b.game.start_time))
    .slice(-count);
  const recent: NhlRecentGame[] = mine.map(({ game, side }) => ({ date: chicagoDate(new Date(game.start_time)), opp: side.theirs.abbr, home: side.home }));
  const values = new Map<string, Partial<Record<NhlFeedStat, (number | null)[]>>>();
  for (const player of players) {
    const stats = player.position === 'G' ? GOALIE_PROPS : SKATER_PROPS;
    const row: Partial<Record<NhlFeedStat, (number | null)[]>> = {};
    let any = false;
    for (const stat of stats) row[stat] = [];
    for (const { side } of mine) {
      const line = side.mine.players.find((item) => item.id === player.id);
      // A goalie who dressed but never faced a shot did not play.
      const played = line && (player.position !== 'G' || line.shots_against > 0 || line.toi > 0);
      if (played) any = true;
      for (const stat of stats) row[stat]!.push(played ? lineValue(line!, stat) : null);
    }
    if (any) values.set(player.id, row);
  }
  return { games: recent, values };
}
