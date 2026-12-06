import type { FeedSide } from '../feed.ts';
import { fnv1a, mulberry32, type Rng } from '../rng.ts';
import { overdispersedCount, winChance } from './projection.ts';
import type { EsportsDocument, EsportsMatch, EsportsPlayer, EsportsProp, EsportsStat, EsportsTitle } from './props.ts';

/**
 * The esports engine the page runs: each player's calibrated count (a gamma-Poisson at his published mean and the
 * title's fitted spread), and a match played 10,000 times from the two teams' ratings. CS2 series are played map by map
 * until a side has enough maps, so a player's series total covers the maps that series ran.
 */

export type TitleName = EsportsTitle['title'];

export const ESPORTS_DRAWS = 10_000;
const DEFAULT_DISPERSION = 1.5;
const PMF_TAIL = 0.9995;

export const STAT_LABEL: Record<EsportsStat, string> = { kills: 'Kills', deaths: 'Deaths', assists: 'Assists', cs: 'CS', headshots: 'Headshots' };
export const STAT_SHORT: Record<EsportsStat, string> = { kills: 'K', deaths: 'D', assists: 'A', cs: 'CS', headshots: 'HS' };

/** The stats each title projects, in board order. */
export const TITLE_STATS: Record<TitleName, readonly EsportsStat[]> = {
  CS2: ['kills', 'headshots'],
  'Dota 2': ['kills', 'assists'],
  'League of Legends': ['kills', 'assists'],
};

export const TITLE_SHORT: Record<TitleName, string> = { CS2: 'CS2', 'Dota 2': 'Dota 2', 'League of Legends': 'LoL' };

/** A short tag for a team name: its initials when it has several words, else its first letters. */
export function teamTag(name: string): string {
  const clean = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (clean.replace(/\s/g, '').length <= 4) return clean.replace(/\s/g, '').toUpperCase() || name.slice(0, 4).toUpperCase();
  if (words.length >= 2) return words.map((word) => Array.from(word)[0]!).join('').slice(0, 4).toUpperCase();
  const capitals = Array.from(clean).filter((letter) => /\p{Lu}/u.test(letter));
  if (capitals.length >= 2) return capitals.slice(0, 4).join('');
  return Array.from(clean).slice(0, 3).join('').toUpperCase();
}

/** A team as the shared card markup reads a side. Esports feeds carry no logos or colors. */
export function teamSide(name: string): FeedSide {
  return { name, abbreviation: teamTag(name), score: null, logo_url: null, color: null, alternate_color: null };
}

/** Variance over mean for a stat: the projection's own, else the title's check, else a mild default. */
export function dispersionOf(doc: Pick<EsportsDocument, 'model'>, title: TitleName, prop: EsportsProp): number {
  const own = prop.projection?.dispersion;
  if (typeof own === 'number' && own >= 1) return own;
  const check = doc.model.checks?.find((row) => row.title === title && row.stat === prop.stat);
  return check && check.dispersion >= 1 ? check.dispersion : DEFAULT_DISPERSION;
}

/** Probabilities of 0, 1, 2, ... for a gamma-Poisson count, cut once 99.95% is covered. */
export function countPmf(mean: number, dispersion: number): number[] {
  if (!(mean > 0)) return [1];
  const out: number[] = [];
  let cumulative = 0;
  if (dispersion <= 1.0001) {
    let p = Math.exp(-mean);
    for (let k = 0; k < 600 && cumulative < PMF_TAIL; k += 1) {
      out.push(p);
      cumulative += p;
      p *= mean / (k + 1);
    }
  } else {
    const r = mean / (dispersion - 1);
    const q = (dispersion - 1) / dispersion;
    let p = Math.exp(r * Math.log(1 / dispersion));
    for (let k = 0; k < 600 && cumulative < PMF_TAIL; k += 1) {
      out.push(p);
      cumulative += p;
      p *= ((k + r) / (k + 1)) * q;
    }
  }
  const total = out.reduce((sum, value) => sum + value, 0) || 1;
  return out.map((value) => value / total);
}

export function convolve(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i += 1) for (let j = 0; j < b.length; j += 1) out[i + j]! += a[i]! * b[j]!;
  return out;
}

export type PropScope = 'game' | 'map' | 'maps12';

/** The scope a prop is read at on the board: CS2 best of three or five over maps 1-2, a best of one per map. */
export function boardScope(title: TitleName, match: Pick<EsportsMatch, 'best_of'>, prop: EsportsProp): PropScope | null {
  const projection = prop.projection;
  if (!projection) return null;
  if (title !== 'CS2') return 'game';
  if (projection.scope === 'maps12') return 'maps12';
  return (match.best_of ?? 3) >= 3 ? 'maps12' : 'map';
}

/** The calibrated distribution of a prop at a scope. Null when the player has no projection. */
export function propPmf(doc: Pick<EsportsDocument, 'model'>, title: TitleName, prop: EsportsProp, scope: PropScope): number[] | null {
  const projection = prop.projection;
  if (!projection) return null;
  const dispersion = dispersionOf(doc, title, prop);
  if (projection.scope === 'maps12') return scope === 'maps12' ? countPmf(projection.mean, dispersion) : null;
  const one = countPmf(projection.mean, dispersion);
  return scope === 'maps12' ? convolve(one, one) : one;
}

export function pmfMean(p: readonly number[]): number {
  return p.reduce((sum, share, value) => sum + share * value, 0);
}

export function pmfChances(p: readonly number[], line: number): { over: number; under: number; push: number } {
  let over = 0;
  let under = 0;
  let push = 0;
  p.forEach((share, value) => {
    if (value > line) over += share;
    else if (value < line) under += share;
    else push += share;
  });
  const total = over + under + push || 1;
  return { over: over / total, under: under / total, push: push / total };
}

/** The half-point line whose over chance is closest to even. */
export function evenLine(p: readonly number[]): number {
  let best = 0.5;
  let gap = Infinity;
  for (let value = 0; value < p.length; value += 1) {
    const line = value + 0.5;
    const away = Math.abs(pmfChances(p, line).over - 0.5);
    if (away < gap - 1e-9) {
      gap = away;
      best = line;
    }
  }
  return best;
}

/** The distribution as draws, for the shared chart helpers. */
export function pmfValues(p: readonly number[], count = 2_000): number[] {
  const values: number[] = [];
  p.forEach((share, value) => {
    const n = Math.round(share * count);
    for (let k = 0; k < n; k += 1) values.push(value);
  });
  return values;
}

/** Team a's chance in one game or map, from the published ratings. Null when either side is unrated. */
export function gameChance(match: Pick<EsportsMatch, 'ratings'>): number | null {
  return match.ratings ? winChance(match.ratings[0], match.ratings[1]) : null;
}

export interface SimPlayer {
  player: EsportsPlayer;
  side: 0 | 1;
  /** Per stat: his count in each draw (series totals for CS2). */
  draws: Partial<Record<EsportsStat, Float64Array>>;
  /** Per stat: his per-game (CS2 per-map) mean. */
  perUnit: Partial<Record<EsportsStat, number>>;
}

export interface SimMatch {
  match: EsportsMatch;
  title: TitleName;
  draws: number;
  /** Chance team a takes the game or the series, null when either team is unrated. */
  chance: number | null;
  /** Team a's share of draws won. */
  winShare: number;
  /** Maps played in each draw; 1 for a single game. */
  maps: Uint8Array;
  /** Per draw: team totals for the title's first stat (kills). */
  totals: [Float64Array, Float64Array];
  players: SimPlayer[];
}

/** Maps a side needs to take a best of `bestOf`. */
function mapsToWin(bestOf: number): number {
  return Math.floor(bestOf / 2) + 1;
}

export function esportsSeed(doc: Pick<EsportsDocument, 'generated_at'>, match: Pick<EsportsMatch, 'id'>): number {
  return fnv1a(`esports:${match.id}:${doc.generated_at}`);
}

/** Plays a match `draws` times. Deterministic for a seed, so a reopened box score matches. */
export function simulateMatch(doc: Pick<EsportsDocument, 'model' | 'generated_at'>, title: TitleName, match: EsportsMatch, draws = ESPORTS_DRAWS, rng: Rng = mulberry32(esportsSeed(doc, match))): SimMatch {
  const chance = gameChance(match);
  const p = chance ?? 0.5;
  const series = title === 'CS2' && (match.best_of ?? 1) > 1;
  const need = series ? mapsToWin(match.best_of!) : 1;
  const stats = TITLE_STATS[title];
  const players: SimPlayer[] = match.players.map((player) => {
    const side: 0 | 1 = player.team === match.teams[1] ? 1 : 0;
    const out: SimPlayer = { player, side, draws: {}, perUnit: {} };
    for (const stat of stats) {
      const prop = player.props.find((item) => item.stat === stat);
      const projection = prop?.projection;
      if (!prop || !projection) continue;
      // An older CS2 file published maps 1-2 only; half of it is the map.
      out.perUnit[stat] = projection.scope === 'maps12' ? projection.mean / 2 : projection.mean;
      out.draws[stat] = new Float64Array(draws);
    }
    return out;
  });
  const dispersions = players.map((row) => Object.fromEntries(stats.map((stat) => [stat, dispersionOf(doc, title, row.player.props.find((item) => item.stat === stat) ?? { stat, mean: null })])) as Record<EsportsStat, number>);
  const maps = new Uint8Array(draws);
  const totals: [Float64Array, Float64Array] = [new Float64Array(draws), new Float64Array(draws)];
  const lead = stats[0]!;
  let aWins = 0;
  for (let draw = 0; draw < draws; draw += 1) {
    let a = 0;
    let b = 0;
    let played = 0;
    while (a < need && b < need) {
      if (rng() < p) a += 1;
      else b += 1;
      played += 1;
    }
    if (a > b) aWins += 1;
    maps[draw] = played;
    players.forEach((row, index) => {
      for (const stat of stats) {
        const values = row.draws[stat];
        const mean = row.perUnit[stat];
        if (!values || mean === undefined) continue;
        let count = 0;
        for (let map = 0; map < played; map += 1) count += overdispersedCount(mean, dispersions[index]![stat], rng);
        values[draw] = count;
        if (stat === lead) totals[row.side][draw]! += count;
      }
    });
  }
  return { match, title, draws, chance, winShare: aWins / Math.max(1, draws), maps, totals, players };
}

export function meanOf(values: ArrayLike<number>): number {
  let sum = 0;
  for (let index = 0; index < values.length; index += 1) sum += values[index]!;
  return values.length ? sum / values.length : 0;
}
