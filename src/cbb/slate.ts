import { frozenFields, frozenTag } from '../feed-freeze.ts';
import { bookLine } from '../format.ts';
import { chicagoDate, formatTip, shiftChicagoDate } from '../date.ts';
import { paletteStyle } from '../display.ts';
import { BASELINE_CHIP } from '../feed.ts';
import { escapeHtml } from '../slate.ts';
import { PLAYER_STATS, RATE_STATS, TEAM_STATS, type LeagueRates, type PublishedCbbCalibration, type TeamPlan } from './model.ts';

/** What the page reads from public/data/cbb.json. Chances and ranges come from results; no market number is used. */

export type CbbCardStatus = 'scheduled' | 'in_progress' | 'final';
export const CBB_PLAYER_STATS = ['min', 'pts', 'reb', 'ast', 'tpm', 'pra'] as const;
export type CbbPlayerStat = (typeof CBB_PLAYER_STATS)[number];

export interface CbbBand {
  mean: number;
  p10: number;
  p50: number;
  p90: number;
}

export interface CbbSlateSide {
  id: string;
  name: string;
  short_name: string;
  abbreviation: string;
  score: number | null;
  logo_url: string | null;
  color: string | null;
  alternate_color: string | null;
  record: string | null;
  rank: number | null;
  /** The major conference the team plays in, or null for an opponent from elsewhere. */
  conference: string | null;
}

export interface CbbPlayerCard {
  id: string;
  name: string;
  side: 'away' | 'home';
  position: string;
  /** Share of draws he played. */
  play: number;
  stats: Record<CbbPlayerStat, CbbBand>;
  /** What he recorded, once the game is final. Null when he did not play. */
  actual?: Partial<Record<CbbPlayerStat, number>> | null;
}

export interface CbbGameSim {
  draws: number;
  away_points: CbbBand;
  home_points: CbbBand;
  /** Home minus away. */
  margin: CbbBand;
  /** Both teams' points. */
  combined: CbbBand;
  home_win: number;
  players: CbbPlayerCard[];
  /** What the page needs to play the game itself: both team plans, expected points and the calibration. Older files omit it. */
  plan?: CbbFeedPlan | null;
}

export interface CbbFeedPlan {
  neutral: boolean;
  home_points: number;
  away_points: number;
  league: Pick<LeagueRates, 'team'>;
  home: TeamPlan;
  away: TeamPlan;
  calibration: PublishedCbbCalibration;
}

export interface CbbCard {
  id: string;
  /** Generation time of the pre-start forecast this card still shows, once the game has started. */
  frozen_at?: string;
  /** Started with no saved pre-start forecast. */
  rebuilt?: true;
  start_time: string;
  status: CbbCardStatus;
  venue: string | null;
  neutral_site: boolean;
  conference_game: boolean;
  away: CbbSlateSide;
  home: CbbSlateSide;
  sim: CbbGameSim | null;
  note: string;
}

/** A major-conference team's rating: points it scores and allows against an average Division I team on a neutral floor. */
export interface CbbRatingRow {
  id: string;
  abbreviation: string;
  name: string;
  conference: string;
  record: string | null;
  games: number;
  offense: number;
  defense: number;
  net: number;
}

export interface CbbValidation {
  games: number;
  from: string | null;
  through: string | null;
  win_brier: number;
  base_brier: number;
  margin_mae: number;
  combined_mae: number;
  player_rows: number;
  coverage: Partial<Record<CbbPlayerStat | 'margin' | 'combined', number>>;
  mae: Partial<Record<CbbPlayerStat, number>>;
}

export interface CbbModel {
  fitted: boolean;
  name: string;
  note: string;
  validation: CbbValidation | null;
}

export interface CbbSlate {
  sport: 'cbb';
  source: string;
  generated_at: string;
  timezone: 'America/Chicago';
  dates: [string, string];
  conferences: string[];
  games: CbbCard[];
  later: CbbCard[];
  ratings: CbbRatingRow[];
  model: CbbModel;
}

const STATUSES = new Set<CbbCardStatus>(['scheduled', 'in_progress', 'final']);
const BANNED_KEY = /^(odds|spread|moneyline|price|total|decimal|vig|book|line)$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX = /^#[0-9a-f]{6}$/i;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function banned(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (BANNED_KEY.test(key) || banned(child, depth + 1)) return true;
  }
  return false;
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const chance = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const nullableText = (value: unknown): string | null | undefined => (value === null ? null : text(value) ?? undefined);

function bandOf(value: unknown): CbbBand | null {
  const row = record(value);
  if (!row || !finite(row.mean) || !finite(row.p10) || !finite(row.p50) || !finite(row.p90)) return null;
  if (row.p10 > row.p50 || row.p50 > row.p90) return null;
  return { mean: row.mean, p10: row.p10, p50: row.p50, p90: row.p90 };
}

function sideOf(value: unknown): CbbSlateSide | null {
  const row = record(value);
  if (!row) return null;
  const id = text(row.id);
  const name = text(row.name);
  const shortName = text(row.short_name);
  const abbreviation = text(row.abbreviation);
  if (!id || !name || !shortName || !abbreviation) return null;
  if (!(row.score === null || (finite(row.score) && row.score >= 0))) return null;
  const color = row.color === null ? null : typeof row.color === 'string' && HEX.test(row.color) ? row.color : undefined;
  const alternate = row.alternate_color === null ? null : typeof row.alternate_color === 'string' && HEX.test(row.alternate_color) ? row.alternate_color : undefined;
  const logo = row.logo_url === null ? null : typeof row.logo_url === 'string' && row.logo_url.startsWith('https://a.espncdn.com/') ? row.logo_url : undefined;
  const recordText = nullableText(row.record);
  const conference = nullableText(row.conference);
  const rank = row.rank === null ? null : finite(row.rank) && row.rank >= 1 && row.rank <= 25 ? row.rank : undefined;
  if (color === undefined || alternate === undefined || logo === undefined || recordText === undefined || conference === undefined || rank === undefined) return null;
  return { id, name, short_name: shortName, abbreviation, score: row.score as number | null, logo_url: logo, color, alternate_color: alternate, record: recordText, rank, conference };
}

function statsOf(value: unknown): Record<CbbPlayerStat, CbbBand> | null {
  const row = record(value);
  if (!row) return null;
  const out = {} as Record<CbbPlayerStat, CbbBand>;
  for (const stat of CBB_PLAYER_STATS) {
    const band = bandOf(row[stat]);
    if (!band) return null;
    out[stat] = band;
  }
  return out;
}

function playerOf(value: unknown): CbbPlayerCard | null {
  const row = record(value);
  if (!row) return null;
  const id = text(row.id);
  const name = text(row.name);
  const position = text(row.position);
  const stats = statsOf(row.stats);
  if (!id || !name || !position || !stats || (row.side !== 'away' && row.side !== 'home') || !chance(row.play)) return null;
  let actual: CbbPlayerCard['actual'];
  if (row.actual === null) actual = null;
  else if (row.actual !== undefined) {
    const values = record(row.actual);
    if (!values) return null;
    actual = {};
    for (const [stat, amount] of Object.entries(values)) {
      if (!(CBB_PLAYER_STATS as readonly string[]).includes(stat) || !finite(amount) || amount < 0) return null;
      actual[stat as CbbPlayerStat] = amount;
    }
  }
  return { id, name, side: row.side, position, play: row.play, stats, ...(actual !== undefined ? { actual } : {}) };
}

const within = (value: unknown, lo: number, hi: number): value is number => finite(value) && value >= lo && value <= hi;
const POSITIONS = new Set(['G', 'F', 'C']);
const RANGE_KEYS = new Set<string>([...PLAYER_STATS, 'margin', 'combined', 'points']);

function countsOf<K extends string>(value: unknown, keys: readonly K[], hi: number): Record<K, number> | null {
  const row = record(value);
  if (!row) return null;
  const out = {} as Record<K, number>;
  for (const key of keys) {
    if (!within(row[key], 0, hi)) return null;
    out[key] = row[key] as number;
  }
  return out;
}

function teamPlanOf(value: unknown): TeamPlan | null {
  const row = record(value);
  const id = text(row?.id);
  const abbr = text(row?.abbr);
  if (!row || !id || !abbr || !Number.isInteger(row.games) || (row.games as number) < 0 || !Array.isArray(row.players) || row.players.length > 20) return null;
  const made = countsOf(row.made, TEAM_STATS, 150);
  const allowed = countsOf(row.allowed, TEAM_STATS, 150);
  if (!made || !allowed) return null;
  const players: TeamPlan['players'] = [];
  for (const item of row.players) {
    const player = record(item);
    const playerId = text(player?.id);
    const name = text(player?.name);
    const rates = countsOf(player?.rates, RATE_STATS, 5);
    if (!player || !playerId || !name || typeof player.position !== 'string' || !POSITIONS.has(player.position) || !rates) return null;
    if (!chance(player.play) || !within(player.min, 0, 60) || !within(player.min_sd, 0, 40)) return null;
    players.push({ id: playerId, name, position: player.position as TeamPlan['players'][number]['position'], play: player.play, min: player.min, min_sd: player.min_sd, rates });
  }
  return { id, abbr, games: row.games as number, players, made, allowed };
}

function calibrationOf(value: unknown): PublishedCbbCalibration | null {
  const row = record(value);
  const bias = record(row?.bias);
  const ranges = record(row?.ranges);
  if (!row || !bias || !ranges || !within(row.shared_sd, 0, 40) || !within(row.side_sd, 0, 40) || !within(row.temperature, 0.1, 5)) return null;
  const biasOut: PublishedCbbCalibration['bias'] = {};
  for (const [key, item] of Object.entries(bias)) {
    if (!(PLAYER_STATS as readonly string[]).includes(key) || !within(item, 0.2, 5)) return null;
    biasOut[key as CbbPlayerStat] = item;
  }
  const rangeOut: PublishedCbbCalibration['ranges'] = {};
  for (const [key, item] of Object.entries(ranges)) {
    if (!RANGE_KEYS.has(key) || !within(item, 0.1, 5)) return null;
    rangeOut[key as keyof PublishedCbbCalibration['ranges']] = item;
  }
  return { shared_sd: row.shared_sd, side_sd: row.side_sd, temperature: row.temperature, bias: biasOut, ranges: rangeOut };
}

function planOf(value: unknown): CbbFeedPlan | null | undefined {
  if (value === null) return null;
  const row = record(value);
  if (!row || typeof row.neutral !== 'boolean' || !within(row.home_points, 10, 200) || !within(row.away_points, 10, 200)) return undefined;
  const league = countsOf(record(row.league)?.team, TEAM_STATS, 150);
  const home = teamPlanOf(row.home);
  const away = teamPlanOf(row.away);
  const calibration = calibrationOf(row.calibration);
  if (!league || !home || !away || !calibration) return undefined;
  return { neutral: row.neutral, home_points: row.home_points, away_points: row.away_points, league: { team: league }, home, away, calibration };
}

function simOf(value: unknown): CbbGameSim | null | undefined {
  if (value === null) return null;
  const row = record(value);
  // The page replays this many draws when Simulate is pressed.
  if (!row || !Number.isInteger(row.draws) || (row.draws as number) < 1 || (row.draws as number) > 20_000 || !chance(row.home_win) || !Array.isArray(row.players)) return undefined;
  const bands = ['away_points', 'home_points', 'margin', 'combined'].map((key) => bandOf(row[key]));
  if (bands.some((band) => !band)) return undefined;
  const players = row.players.map(playerOf);
  if (players.some((player) => !player)) return undefined;
  const [away, home, margin, combined] = bands as CbbBand[];
  const plan = row.plan === undefined ? undefined : planOf(row.plan);
  if (row.plan !== undefined && plan === undefined) return undefined;
  return {
    draws: row.draws as number,
    away_points: away!,
    home_points: home!,
    margin: margin!,
    combined: combined!,
    home_win: row.home_win,
    players: players as CbbPlayerCard[],
    ...(plan !== undefined ? { plan } : {}),
  };
}

function cardOf(value: unknown): CbbCard | null {
  const row = record(value);
  if (!row) return null;
  const id = text(row.id);
  const start = text(row.start_time);
  if (!id || !start || Number.isNaN(Date.parse(start)) || !STATUSES.has(row.status as CbbCardStatus)) return null;
  const away = sideOf(row.away);
  const home = sideOf(row.home);
  const sim = simOf(row.sim);
  const venue = nullableText(row.venue);
  const note = typeof row.note === 'string' ? row.note : null;
  if (!away || !home || sim === undefined || venue === undefined || note === null) return null;
  if (typeof row.neutral_site !== 'boolean' || typeof row.conference_game !== 'boolean') return null;
  return { id, start_time: new Date(start).toISOString(), status: row.status as CbbCardStatus, venue, neutral_site: row.neutral_site, conference_game: row.conference_game, away, home, sim, note, ...frozenFields(row) };
}

function ratingOf(value: unknown): CbbRatingRow | null {
  const row = record(value);
  if (!row) return null;
  const id = text(row.id);
  const abbreviation = text(row.abbreviation);
  const name = text(row.name);
  const conference = text(row.conference);
  const recordText = nullableText(row.record);
  if (!id || !abbreviation || !name || !conference || recordText === undefined) return null;
  if (!finite(row.games) || !finite(row.offense) || !finite(row.defense) || !finite(row.net)) return null;
  return { id, abbreviation, name, conference, record: recordText, games: row.games, offense: row.offense, defense: row.defense, net: row.net };
}

function validationOf(value: unknown): CbbValidation | null | undefined {
  if (value === null) return null;
  const row = record(value);
  if (!row) return undefined;
  const numbers = ['games', 'win_brier', 'base_brier', 'margin_mae', 'combined_mae', 'player_rows'] as const;
  if (!numbers.every((key) => finite(row[key]))) return undefined;
  const from = nullableText(row.from);
  const through = nullableText(row.through);
  const coverage = record(row.coverage);
  const mae = record(row.mae);
  if (from === undefined || through === undefined || !coverage || !mae) return undefined;
  if (!Object.values(coverage).every(chance) || !Object.values(mae).every(finite)) return undefined;
  return {
    games: row.games as number,
    from,
    through,
    win_brier: row.win_brier as number,
    base_brier: row.base_brier as number,
    margin_mae: row.margin_mae as number,
    combined_mae: row.combined_mae as number,
    player_rows: row.player_rows as number,
    coverage: coverage as CbbValidation['coverage'],
    mae: mae as CbbValidation['mae'],
  };
}

export function parseCbbSlate(raw: string): CbbSlate | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const row = record(value);
  if (!row || row.sport !== 'cbb' || row.timezone !== 'America/Chicago' || banned(row)) return null;
  const source = text(row.source);
  const generated = text(row.generated_at);
  const dates = row.dates;
  if (!source || !generated || Number.isNaN(Date.parse(generated))) return null;
  if (!Array.isArray(dates) || dates.length !== 2 || !dates.every((day) => typeof day === 'string' && DAY.test(day))) return null;
  if (!Array.isArray(row.conferences) || !row.conferences.every((name) => typeof name === 'string')) return null;
  if (!Array.isArray(row.games) || !Array.isArray(row.later) || !Array.isArray(row.ratings)) return null;
  const games = row.games.map(cardOf);
  const later = row.later.map(cardOf);
  const ratings = row.ratings.map(ratingOf);
  if (games.some((game) => !game) || later.some((game) => !game) || ratings.some((rating) => !rating)) return null;
  const model = record(row.model);
  const name = text(model?.name);
  const note = typeof model?.note === 'string' ? model.note : null;
  const validation = validationOf(model?.validation);
  if (!model || typeof model.fitted !== 'boolean' || !name || note === null || validation === undefined) return null;
  return {
    sport: 'cbb',
    source,
    generated_at: new Date(generated).toISOString(),
    timezone: 'America/Chicago',
    dates: [dates[0] as string, dates[1] as string],
    conferences: row.conferences as string[],
    games: games as CbbCard[],
    later: later as CbbCard[],
    ratings: ratings as CbbRatingRow[],
    model: { fitted: model.fitted, name, note, validation },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------------------------------

const STAT_LABEL: Record<CbbPlayerStat, string> = { min: 'MIN', pts: 'PTS', reb: 'REB', ast: 'AST', tpm: '3PM', pra: 'PRA' };
const STAT_NAME: Record<CbbPlayerStat, string> = { min: 'minutes', pts: 'points', reb: 'rebounds', ast: 'assists', tpm: 'threes made', pra: 'points, rebounds and assists' };

function whole(value: number): string {
  return String(Math.max(0, Math.round(value)));
}

function logoMarkup(side: CbbSlateSide): string {
  const url = side.logo_url;
  const mono = `<span class="mono"${url ? ' hidden' : ''}>${escapeHtml(side.abbreviation)}</span>`;
  const image = url ? `<img referrerpolicy="no-referrer" alt="${escapeHtml(side.name)}" src="${escapeHtml(url)}" width="56" height="56">` : '';
  return `<span class="logo">${image}${mono}</span>`;
}

function sideMarkup(side: CbbSlateSide, role: 'Away' | 'Home'): string {
  const rank = side.rank ? `<span class="cbb-rank">${side.rank}</span> ` : '';
  const extra = [side.record, side.conference].filter(Boolean).join(' · ');
  const extraHtml = extra ? `<span class="side-role" data-record>${escapeHtml(extra)}</span>` : '';
  return `<span class="side">${logoMarkup(side)}<span class="side-copy"><span class="side-role">${role}</span><span class="abbr">${rank}${escapeHtml(side.abbreviation)}</span><span class="name">${escapeHtml(side.short_name)}</span>${extraHtml}</span></span>`;
}

function chip(status: CbbCardStatus): string {
  if (status === 'final') return '<span class="chip" data-state="post">Final</span>';
  if (status === 'in_progress') return '<span class="chip" data-state="live">In progress</span>';
  return '<span class="chip" data-state="pre">Scheduled</span>';
}

function tipClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(date);
}

function signedMargin(card: CbbCard, sim: CbbGameSim): string {
  const mean = sim.margin.mean;
  if (Math.abs(mean) < 0.5) return 'Even';
  return `${mean > 0 ? card.home.abbreviation : card.away.abbreviation} by ${bookLine(Math.abs(mean))}`;
}

function playerRow(player: CbbPlayerCard): string {
  const cells = CBB_PLAYER_STATS.map((stat) => {
    const band = player.stats[stat];
    const did = player.actual && typeof player.actual[stat] === 'number' ? `<span class="cbb-actual" data-actual>${whole(player.actual[stat]!)}</span>` : '';
    return `<td aria-label="${escapeHtml(`${STAT_NAME[stat]} ${whole(band.p50)}`)}"><span class="cbb-mid">${whole(band.p50)}</span>${did}</td>`;
  }).join('');
  const sits = player.play < 0.8 ? `<span class="cbb-play">plays in ${Math.round(player.play * 100)}%</span>` : '';
  const sat = player.actual === null ? '<span class="cbb-play">did not play</span>' : '';
  return `<tr data-cbb-player="${escapeHtml(player.id)}"><th scope="row"><span class="cbb-name">${escapeHtml(player.name)}</span><span class="cbb-pos">${escapeHtml(player.position)}</span>${sits}${sat}</th>${cells}</tr>`;
}

function playersTable(card: CbbCard, sim: CbbGameSim): string {
  const body = (['away', 'home'] as const)
    .map((side) => {
      const players = sim.players.filter((player) => player.side === side);
      if (!players.length) return '';
      const team = side === 'away' ? card.away : card.home;
      return `<tr class="team-row"><th colspan="${CBB_PLAYER_STATS.length + 1}" scope="rowgroup">${escapeHtml(team.short_name)}</th></tr>${players.map(playerRow).join('')}`;
    })
    .join('');
  if (!body) return '';
  const head = CBB_PLAYER_STATS.map((stat) => `<th scope="col">${STAT_LABEL[stat]}</th>`).join('');
  return `<details class="nfl-players cbb-players"><summary>Player projections</summary><div class="table-scroll"><table class="esports-table cbb-table"><thead><tr><th scope="col">Player</th>${head}</tr></thead><tbody>${body}</tbody></table></div></details>`;
}

function simMarkup(card: CbbCard, sim: CbbGameSim): string {
  const awayWin = 1 - sim.home_win;
  const away = escapeHtml(card.away.abbreviation);
  const home = escapeHtml(card.home.abbreviation);
  // Ten thousand draws cannot tell 0% from a long shot.
  const percent = (share: number) => (share < 0.005 ? '<1%' : share > 0.995 ? '>99%' : `${Math.round(share * 100)}%`);
  return `<div class="nfl-sim" data-sim>
    <p class="feed-proj-score"><span class="feed-proj-label">Projected</span><span class="feed-proj-line">${away} ${whole(sim.away_points.mean)} <span class="feed-proj-dash">–</span> ${whole(sim.home_points.mean)} ${home}</span></p>
    <div class="winbar feed-winbar" role="img" aria-label="Win chance ${away} ${percent(awayWin)}, ${home} ${percent(sim.home_win)}"><span class="seg seg-away" style="flex-grow: ${awayWin}"></span><span class="seg seg-home" style="flex-grow: ${sim.home_win}"></span></div>
    <p class="feed-proj-chances"><span>${away} ${percent(awayWin)}</span><span>${escapeHtml(signedMargin(card, sim))}</span><span>${home} ${percent(sim.home_win)}</span></p>
    <p class="feed-proj-range">Total ${bookLine(sim.combined.mean)} points</p>
    ${playersTable(card, sim)}
  </div>`;
}

function renderCard(card: CbbCard, baseline: boolean): string {
  // The arena is not news; a neutral site is.
  const where = card.neutral_site ? (card.venue ? `${card.venue} · neutral site` : 'Neutral site') : '';
  const tag = card.conference_game && card.home.conference ? `<p class="tag">${escapeHtml(card.home.conference)} game</p>` : '';
  const score =
    card.status === 'scheduled' || card.away.score === null || card.home.score === null
      ? ''
      : `<p class="status">${card.status === 'final' ? 'Final' : 'In progress'} · ${escapeHtml(card.away.abbreviation)} ${card.away.score}, ${escapeHtml(card.home.abbreviation)} ${card.home.score}</p>`;
  const accent = (side: CbbSlateSide) => ({ color: side.color ?? undefined, alternate_color: side.alternate_color ?? undefined });
  // A game with a published plan reads like an NBA, NFL or NHL card: the matchup, then Simulate, which opens the box score.
  const body = card.sim?.plan
    ? `<div class="card-actions"><button type="button" data-cbb-simulate="${escapeHtml(card.id)}">Simulate</button></div>`
    : card.sim
      ? simMarkup(card, card.sim)
      : '';
  return `<article class="game-card cbb-card" data-cbb-game="${escapeHtml(card.id)}" style="${paletteStyle(accent(card.away), accent(card.home))}">
    <div class="card-top"><span class="chip chip-time">${escapeHtml(tipClock(card.start_time))}</span>${baseline && card.sim ? BASELINE_CHIP : ''}${chip(card.status)}</div>
    ${frozenTag(card, tipClock)}
    <h2 class="matchup">${sideMarkup(card.away, 'Away')}<span class="at">@</span>${sideMarkup(card.home, 'Home')}</h2>
    ${where ? `<p class="where">${escapeHtml(where)}</p>` : ''}
    ${score}
    ${tag}
    ${body}
  </article>`;
}

function section(title: string, cards: readonly CbbCard[], baseline: boolean): string {
  return `<section class="slate-day"><h2 class="slate-title">${escapeHtml(title)} <span class="cbb-count">${cards.length} ${cards.length === 1 ? 'game' : 'games'}</span></h2><div class="slate">${cards.map((card) => renderCard(card, baseline)).join('')}</div></section>`;
}

function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${whole(Math.abs(rounded))}`;
}

/** Major-conference teams by rating: what each scores and allows against an average Division I team on a neutral floor. */
function ratingsMarkup(slate: CbbSlate): string {
  if (!slate.ratings.length) return '';
  const rows = slate.ratings
    .map(
      (row, index) =>
        `<tr><th scope="row"><span class="cbb-name">${index + 1}. ${escapeHtml(row.name)}</span><span class="cbb-pos">${escapeHtml(row.conference)}</span></th><td>${escapeHtml(row.record ?? '–')}</td><td>${signed(row.offense)}</td><td>${signed(-row.defense)}</td><td><strong>${signed(row.net)}</strong></td></tr>`,
    )
    .join('');
  return `<details class="method-note cbb-ratings"><summary>Team ratings</summary><div class="table-scroll"><table class="esports-table cbb-table"><thead><tr><th scope="col">Team</th><th scope="col">Record</th><th scope="col">Offense</th><th scope="col">Defense</th><th scope="col">Net</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

/** "Sunday, Dec 6" for a Chicago date. */
function dayTitle(day: string): string {
  const noon = new Date(`${day}T18:00:00Z`);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long', month: 'short', day: 'numeric' }).format(noon);
}

export function renderCbbSlate(slate: CbbSlate, now: Date): string {
  const today = chicagoDate(now);
  const yesterday = shiftChicagoDate(today, -1);
  const current = slate.dates[0] === yesterday && slate.dates[1] === today;
  const stale = current
    ? ''
    : `<p class="state" role="alert">This college basketball slate was published for ${escapeHtml(slate.dates[0])} and ${escapeHtml(slate.dates[1])}, not the current Chicago window.</p>`;
  const cards = [...slate.games, ...slate.later.filter((card) => chicagoDate(new Date(card.start_time)) > slate.dates[1])]
    .filter((card) => chicagoDate(new Date(card.start_time)) >= yesterday)
    .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
  const byDay = new Map<string, CbbCard[]>();
  for (const card of cards) {
    const day = chicagoDate(new Date(card.start_time));
    byDay.set(day, [...(byDay.get(day) ?? []), card]);
  }
  const next = cards.find((card) => card.status === 'scheduled' && Date.parse(card.start_time) > now.getTime());
  const meta = [`College basketball · ${slate.conferences.join(', ')}`, next ? `next tip ${formatTip(next.start_time)}` : ''].filter(Boolean).join(' · ');
  const head = `<div class="feed-head"><div class="feed-titles"><p class="slate-meta">${escapeHtml(meta)}</p><p class="status captured">${escapeHtml(`Updated ${formatTip(slate.generated_at)}`)}</p></div></div>`;
  const windowHtml = [today, yesterday].map((day) => (byDay.has(day) ? section(day === today ? 'Today' : 'Yesterday', byDay.get(day)!, !slate.model.fitted) : '')).join('');
  const later = [...byDay.entries()].filter(([day]) => day > today).map(([day, rows]) => section(dayTitle(day), rows, !slate.model.fitted)).join('');
  const empty = windowHtml ? '' : `<p class="state">${current ? 'No major-conference games today or yesterday.' : 'This published slate has no games for today or yesterday.'}${later ? ' Upcoming games are below.' : ''}</p>`;
  return `${stale}${head}${ratingsMarkup(slate)}${windowHtml}${empty}${later}`;
}
