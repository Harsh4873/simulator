import type { CbbSlate } from '../../src/cbb/slate.ts';
import { chicagoDate, shiftChicagoDate } from '../../src/date.ts';

/** A published college file with one game still to start. */
export function slateFile(now: Date): CbbSlate {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const side = (id: string, name: string, abbreviation: string, conference: string | null) => ({ id, name: `${name} Mascots`, short_name: name, abbreviation, score: null, logo_url: null, color: '#112233', alternate_color: null, record: '5-2', rank: null, conference });
  const band = (p50: number) => ({ mean: p50, p10: Math.max(0, p50 - 4), p50, p90: p50 + 5 });
  const stats = { min: band(31), pts: band(15), reb: band(6), ast: band(3), tpm: band(2), pra: band(24) };
  return {
    sport: 'cbb',
    source: 'ESPN',
    generated_at: now.toISOString(),
    timezone: 'America/Chicago',
    dates: [yesterday, today],
    conferences: ['ACC', 'Big East', 'Big Ten', 'Big 12', 'SEC'],
    games: [{
      id: '9001',
      start_time: new Date(now.getTime() + 3_600_000).toISOString(),
      status: 'scheduled',
      venue: 'Allen Fieldhouse',
      neutral_site: false,
      conference_game: true,
      away: side('2', 'Auburn', 'AUB', 'SEC'),
      home: { ...side('3', 'Kansas', 'KU', 'Big 12'), rank: 7 },
      sim: {
        draws: 10000,
        away_points: band(70),
        home_points: band(76),
        margin: { mean: 6, p10: -8, p50: 6, p90: 20 },
        combined: band(146),
        home_win: 0.68,
        players: [{ id: '55', name: 'Jay Guard', side: 'home', position: 'G', play: 0.95, stats }],
      },
      note: 'Simulated from results before this game.',
    }],
    later: [],
    ratings: [{ id: '3', abbreviation: 'KU', name: 'Kansas', conference: 'Big 12', record: '5-2', games: 7, offense: 9.1, defense: -6.2, net: 15.3 }],
    model: { fitted: true, name: 'cbb-sim-v1', note: 'Each game is played 10,000 times.', validation: { games: 300, from: '2026-11-17', through: today, win_brier: 0.17, base_brier: 0.24, margin_mae: 8.9, combined_mae: 12.1, player_rows: 5000, coverage: { margin: 0.8, pts: 0.79 }, mae: { pts: 3.9 } } },
  };
}
