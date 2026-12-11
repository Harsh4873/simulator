/**
 * Once a game starts, a feed card keeps the forecast it carried before the start instead of a rebuild that may have
 * seen the game's own box score or injury news. Only results (scores, player actuals) come from the new build.
 */
export interface FreezableCard {
  id: string;
  start_time: string;
  status: string;
  home?: unknown;
  away?: unknown;
  sim?: unknown;
  /** Generation time of the pre-start forecast this card still shows. */
  frozen_at?: string;
  /** Started with no saved pre-start forecast: the forecast was built after the start. */
  rebuilt?: true;
}

/** The previously published file, as its parser returned it. */
export interface PublishedFile {
  generated_at?: unknown;
  games?: unknown;
  later?: unknown;
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

function playersOf(sim: unknown): Row[] {
  return isRow(sim) && Array.isArray(sim.players) ? sim.players.filter(isRow) : [];
}

/** The pre-start forecast of a game in the previously published file, with the time it was made. */
function preStart(previous: PublishedFile | null, game: FreezableCard): { row: Row; at: string } | null {
  if (!previous) return null;
  const rows = [previous.games, previous.later as unknown].flatMap((list) => (Array.isArray(list) ? list.filter(isRow) : []));
  const row = rows.find((item) => item.id === game.id);
  if (!row || typeof row.start_time !== 'string' || Date.parse(row.start_time) !== Date.parse(game.start_time)) return null;
  for (const side of ['home', 'away'] as const) {
    const priorTeam = row[side];
    const currentTeam = game[side];
    if (isRow(currentTeam) && typeof currentTeam.abbreviation === 'string' &&
        (!isRow(priorTeam) || priorTeam.abbreviation !== currentTeam.abbreviation)) return null;
  }
  if (typeof row.frozen_at === 'string' && Date.parse(row.frozen_at) < Date.parse(game.start_time)) return { row, at: row.frozen_at };
  const generated = typeof previous.generated_at === 'string' ? previous.generated_at : null;
  if (row.status === 'scheduled' && row.rebuilt !== true && generated && Date.parse(generated) < Date.parse(game.start_time)) return { row, at: generated };
  return null;
}

/**
 * Replaces each started game's forecast fields (`keys`) with the ones it carried before the start, and copies the new
 * build's player actuals onto the frozen players. A started game with nothing saved is marked rebuilt.
 */
export function freezeStarted<G extends FreezableCard>(games: G[], previous: PublishedFile | null, keys: readonly (keyof G & string)[], issuedAt?: Date): G[] {
  return games.map((game) => {
    if (game.status === 'scheduled' && (!issuedAt || issuedAt.getTime() < Date.parse(game.start_time))) return game;
    const saved = preStart(previous, game);
    if (!saved) return { ...game, frozen_at: undefined, rebuilt: true };
    const out: G = { ...game, rebuilt: undefined, frozen_at: saved.at };
    for (const key of keys) (out as Row)[key] = saved.row[key];
    if (keys.includes('sim' as keyof G & string) && isRow(out.sim)) {
      const actuals = new Map(playersOf(game.sim).map((player) => [player.id, player.actual]));
      out.sim = { ...out.sim, players: playersOf(out.sim).map((player) => (actuals.has(player.id) ? { ...player, actual: actuals.get(player.id) } : player)) };
    }
    return out;
  }).map((game) => JSON.parse(JSON.stringify(game)) as G);
}

/** Frozen-card fields as a parser keeps them. */
export function frozenFields(row: Row): Pick<FreezableCard, 'frozen_at' | 'rebuilt'> {
  if (typeof row.frozen_at === 'string' && Number.isFinite(Date.parse(row.frozen_at))) return { frozen_at: row.frozen_at };
  return row.rebuilt === true ? { rebuilt: true } : {};
}

/** The card label for a started game's forecast. */
export function frozenTag(game: Pick<FreezableCard, 'frozen_at' | 'rebuilt'>, clock: (iso: string) => string): string {
  // A forecast frozen before the start is the normal case and needs no label.
  void clock;
  if (game.frozen_at) return '';
  return game.rebuilt ? '<p class="tag">Rebuilt after start</p>' : '';
}
