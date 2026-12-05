import type { CbbResult } from '../../src/cbb/cache.ts';
import type { CbbBoxGame, CbbLine } from '../../src/cbb/espn.ts';
import { mulberry32, normal, poisson } from '../../src/rng.ts';

// A small synthetic season: teams with known strengths, box scores for games with a major team.
export function cbbSeason(seed = 11, teams = 60, majors = 20, days = 32) {
  const rng = mulberry32(seed);
  const strength = Array.from({ length: teams }, (_, i) => (i < majors ? 6 : -3) + 5 * normal(rng));
  const offense = strength.map((value) => value / 2 + 1.5 * normal(rng));
  const ids = strength.map((_, i) => String(100 + i));
  const roster = ids.map((team) =>
    Array.from({ length: 11 }, (_, k) => ({ id: `${team}-${k}`, name: `Player ${team}-${k}`, position: (k % 5 < 2 ? 'G' : k % 5 < 4 ? 'F' : 'C') as CbbLine['position'], min: Math.max(3, 33 - 3 * k), ppm: 0.22 + 0.16 * rng() })),
  );
  const results: CbbResult[] = [];
  const games: CbbBoxGame[] = [];
  let next = 1;
  for (let day = 0; day < days; day += 1) {
    const start = new Date(Date.UTC(2026, 10, 3 + day, 1)).toISOString();
    const order = ids.map((_, i) => i).sort(() => rng() - 0.5);
    for (let at = 0; at + 1 < order.length; at += 2) {
      if (rng() < 0.55) continue;
      const h = order[at]!;
      const a = order[at + 1]!;
      const neutral = rng() < 0.1;
      const edge = neutral ? 0 : 1.6;
      const shared = 5 * normal(rng);
      let hs = Math.round(71 + offense[h]! - (strength[a]! - offense[a]!) + edge + shared + 8 * normal(rng));
      const as = Math.round(71 + offense[a]! - (strength[h]! - offense[h]!) - edge + shared + 8 * normal(rng));
      if (hs === as) hs += 1;
      const id = String(next++);
      results.push({ id, start_time: start, home: ids[h]!, away: ids[a]!, home_score: hs, away_score: as, neutral });
      if (h >= majors && a >= majors) continue;
      const side = (team: number, points: number) => {
        const players = roster[team]!.filter((player) => player.min > 8 || rng() > 0.2);
        const weights = players.map((player) => player.min * player.ppm);
        const sum = weights.reduce((x, y) => x + y, 0);
        const lines: CbbLine[] = players.map((player, k) => {
          const pts = poisson((points * weights[k]!) / sum, rng);
          return { id: player.id, name: player.name, position: player.position, starter: k < 5, min: player.min, pts, fgm: 0, fga: 0, tpm: poisson(pts / 12, rng), tpa: 0, ftm: 0, fta: 0, oreb: poisson(player.min * 0.04, rng), dreb: poisson(player.min * 0.1, rng), ast: poisson(player.min * 0.06, rng), stl: 0, blk: 0, tov: 0, pf: 0 };
        });
        return { id: ids[team]!, abbr: `T${team}`, points, players: lines };
      };
      games.push({ id, start_time: start, season: 2027, season_type: 2, neutral, home: side(h, hs), away: side(a, as) });
    }
  }
  return { ids, strength, results, games, majors: new Set(ids.slice(0, majors)) };
}
