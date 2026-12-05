import type { NflRosterPlayer } from '../nfl/espn.ts';

export type NhlRosterPlayer = NflRosterPlayer;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Every player on a team's roster, skaters and goalies, with his latest dated injury note. */
export function parseNhlRoster(payload: unknown, expectedTeamId?: string): NhlRosterPlayer[] {
  if (expectedTeamId && String(record(record(payload)?.team)?.id) !== expectedTeamId) throw new Error('Wrong NHL roster team');
  const groups = record(payload)?.athletes;
  if (!Array.isArray(groups)) throw new Error('Invalid NHL roster');
  const players: NhlRosterPlayer[] = [];
  for (const item of groups) {
    const group = record(item);
    if (!Array.isArray(group?.items)) continue;
    for (const entry of group.items) {
      const athlete = record(entry);
      const id = typeof athlete?.id === 'string' || typeof athlete?.id === 'number' ? String(athlete.id) : null;
      const name = typeof athlete?.displayName === 'string' ? athlete.displayName.trim() : '';
      const position = record(athlete?.position)?.abbreviation;
      if (!id || !name || typeof position !== 'string') continue;
      const player: NhlRosterPlayer = { id, name, position };
      for (const source of Array.isArray(athlete?.injuries) ? athlete.injuries : []) {
        const row = record(source);
        const reported = Date.parse(String(row?.date ?? ''));
        const status = typeof row?.status === 'string' ? row.status.trim() : '';
        if (status && Number.isFinite(reported) && (!player.injury || reported > player.injury.reported)) player.injury = { status, reported };
      }
      players.push(player);
    }
  }
  return players;
}

/**
 * Each player's status for a game: the game summary's injury report, else the roster's own injury note. A hockey
 * injury note stands until it is lifted, so an old one still counts.
 */
export function nhlStatuses(summaryInjuries: ReadonlyMap<string, string>, roster: readonly NhlRosterPlayer[]): Map<string, string> {
  const statuses = new Map<string, string>(summaryInjuries);
  for (const player of roster) if (player.injury && !statuses.has(player.id)) statuses.set(player.id, player.injury.status);
  return statuses;
}

/** Scoreboard dates as YYYYMMDD from `from` through `to`, both Chicago calendar dates. */
export function datesBetween(from: string, to: string, limit = 400): string[] {
  const out: string[] = [];
  const start = Date.parse(`${from}T12:00:00Z`);
  const end = Date.parse(`${to}T12:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return out;
  for (let at = start; at <= end && out.length < limit; at += 86_400_000) out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}
