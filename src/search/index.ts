import type { CbbSlate } from '../cbb/slate.ts';
import { cbbHeadshotUrl, nflHeadshotUrl, nhlHeadshotUrl, playerHeadshotUrl, teamLogoUrl } from '../display.ts';
import type { EsportsDocument } from '../esports/props.ts';
import type { FeedSide, FeedSlate, FeedStat } from '../feed.ts';
import type { NhlFeedSlate, NhlFeedStat } from '../nhl/feed.ts';
import { distMean } from '../nhl/props.ts';
import { NBA_TEAMS, unpackPlayerGames, type PlayerGameRow } from '../projection-context.ts';
import type { Simulation } from '../simulate.ts';
import type { RateCard, Slate } from '../types.ts';

export type SearchLeague = 'nba' | 'cbb' | 'nfl' | 'nhl' | 'esports';
export type SearchStatus = 'scheduled' | 'in_progress' | 'final';

export const LEAGUE_LABEL: Readonly<Record<SearchLeague, string>> = { nba: 'NBA', cbb: 'CBB', nfl: 'NFL', nhl: 'NHL', esports: 'Esports' };

/** One stat for one player in one game: the simulated mean and, once played, what happened. */
export interface StatCell {
  label: string;
  proj: number | null;
  actual: number | null;
}

/** Where the "open" button on a result goes. */
export type OpenTarget =
  | { kind: 'nba-player'; eventId: string; athleteId: string }
  | { kind: 'nhl-player'; gameId: string; playerId: string; goalie: boolean }
  | { kind: 'nfl-player'; eventId: string; athleteId: string }
  | { kind: 'sport'; league: SearchLeague };

export interface BoxRow {
  name: string;
  position: string;
  stats: StatCell[];
}

/** A game as seen from one team. */
export interface SearchGame {
  league: SearchLeague;
  id: string;
  start: string;
  status: SearchStatus;
  team: string;
  opp: string;
  /** Null for esports and neutral listings. */
  home: boolean | null;
  teamScore: number | null;
  oppScore: number | null;
  /** The simulation's chance this team wins. */
  win: number | null;
  projTeam: number | null;
  projOpp: number | null;
  competition: string | null;
  /** This team's players in the game. */
  box: BoxRow[];
}

export interface PlayerAppearance {
  game: SearchGame;
  position: string;
  status: string | null;
  play: number | null;
  stats: StatCell[];
  open: OpenTarget | null;
}

export interface SearchPlayer {
  kind: 'player';
  key: string;
  league: SearchLeague;
  /** Dota 2 / League of Legends for esports. */
  group: string | null;
  name: string;
  team: string;
  teamName: string;
  position: string;
  headshot: string | null;
  logo: string | null;
  appearances: PlayerAppearance[];
  /** NBA only: his latest box score line. */
  last: { date: string; opp: string; home: boolean; stats: StatCell[] } | null;
}

export interface SearchTeam {
  kind: 'team';
  key: string;
  league: SearchLeague;
  group: string | null;
  name: string;
  abbr: string;
  logo: string | null;
  record: string | null;
  games: SearchGame[];
  open: OpenTarget;
}

export type SearchEntry = SearchPlayer | SearchTeam;

export interface SearchSources {
  nba?: { slate: Slate; card: RateCard; sim: (eventId: string) => Simulation | null } | null;
  nhl?: NhlFeedSlate | null;
  nfl?: FeedSlate | null;
  cbb?: CbbSlate | null;
  esports?: EsportsDocument | null;
}

class Collector {
  readonly players = new Map<string, SearchPlayer>();
  readonly teams = new Map<string, SearchTeam>();

  team(entry: Omit<SearchTeam, 'games' | 'kind'>, game: SearchGame): void {
    const existing = this.teams.get(entry.key);
    if (existing) {
      if (!existing.games.some((item) => item.id === game.id)) existing.games.push(game);
      if (!existing.record && entry.record) existing.record = entry.record;
      if (!existing.logo && entry.logo) existing.logo = entry.logo;
      return;
    }
    this.teams.set(entry.key, { kind: 'team', ...entry, games: [game] });
  }

  player(entry: Omit<SearchPlayer, 'appearances' | 'kind' | 'last'>, appearance: PlayerAppearance | null, last: SearchPlayer['last'] = null): void {
    let existing = this.players.get(entry.key);
    if (!existing) {
      existing = { kind: 'player', ...entry, appearances: [], last };
      this.players.set(entry.key, existing);
    }
    if (appearance && !existing.appearances.some((item) => item.game.id === appearance.game.id)) existing.appearances.push(appearance);
    if (!existing.last && last) existing.last = last;
  }

  entries(): SearchEntry[] {
    const byStart = (a: SearchGame, b: SearchGame) => Date.parse(a.start) - Date.parse(b.start);
    for (const team of this.teams.values()) team.games.sort(byStart);
    for (const player of this.players.values()) player.appearances.sort((a, b) => byStart(a.game, b.game));
    return [...this.teams.values(), ...this.players.values()];
  }
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** NHL */

const NHL_SKATER: readonly [NhlFeedStat, string][] = [
  ['shots', 'SOG'],
  ['goals', 'G'],
  ['assists', 'A'],
  ['points', 'PTS'],
  ['blocks', 'BLK'],
];
const NHL_GOALIE: readonly [NhlFeedStat, string][] = [
  ['saves', 'SV'],
  ['goals_against', 'GA'],
];

function addNhl(out: Collector, slate: NhlFeedSlate): void {
  for (const game of [...slate.games, ...slate.later]) {
    const sides = { away: game.away, home: game.home } as const;
    const box: Record<'away' | 'home', BoxRow[]> = { away: [], home: [] };
    const cells: { side: 'away' | 'home'; player: NonNullable<typeof game.sim>['players'][number]; stats: StatCell[] }[] = [];
    for (const player of game.sim?.players ?? []) {
      const list = player.position === 'G' ? NHL_GOALIE : NHL_SKATER;
      const stats = list.map(([stat, label]) => {
        const dist = player.dist?.[stat];
        const proj = dist ? distMean(dist) : finite(player.stats[stat]?.mean);
        return { label, proj, actual: finite(player.actual?.[stat]) };
      });
      box[player.side].push({ name: player.name, position: player.position, stats });
      cells.push({ side: player.side, player, stats });
    }
    const winHome = game.sim?.home_win ?? game.projection?.home_win ?? null;
    const view = (side: 'away' | 'home'): SearchGame => {
      const other = side === 'away' ? 'home' : 'away';
      const goals = side === 'away' ? game.sim?.away_goals : game.sim?.home_goals;
      const against = side === 'away' ? game.sim?.home_goals : game.sim?.away_goals;
      return {
        league: 'nhl',
        id: game.id,
        start: game.start_time,
        status: game.status,
        team: sides[side].abbreviation,
        opp: sides[other].abbreviation,
        home: game.neutral_site ? null : side === 'home',
        teamScore: sides[side].score,
        oppScore: sides[other].score,
        win: winHome === null ? null : side === 'home' ? winHome : 1 - winHome,
        projTeam: goals?.mean ?? null,
        projOpp: against?.mean ?? null,
        competition: null,
        box: box[side],
      };
    };
    const views = { away: view('away'), home: view('home') };
    for (const side of ['away', 'home'] as const) {
      out.team(teamEntry('nhl', null, sides[side], { kind: 'sport', league: 'nhl' }), views[side]);
    }
    for (const { side, player, stats } of cells) {
      const goalie = player.position === 'G';
      out.player(
        {
          key: `nhl:${player.id}`,
          league: 'nhl',
          group: null,
          name: player.name,
          team: sides[side].abbreviation,
          teamName: sides[side].name,
          position: player.position,
          headshot: nhlHeadshotUrl(player.id),
          logo: sides[side].logo_url,
        },
        {
          game: views[side],
          position: player.position,
          status: player.status,
          play: player.play,
          stats,
          open: game.status === 'scheduled' ? { kind: 'nhl-player', gameId: game.id, playerId: player.id, goalie } : { kind: 'sport', league: 'nhl' },
        },
      );
    }
  }
}

function teamEntry(league: SearchLeague, group: string | null, side: FeedSide & { id?: string }, open: OpenTarget): Omit<SearchTeam, 'games' | 'kind'> {
  return {
    key: `${league}:team:${side.id ?? side.abbreviation}`,
    league,
    group,
    name: side.name,
    abbr: side.abbreviation,
    logo: side.logo_url,
    record: side.record ?? null,
    open,
  };
}

/** NFL */

const NFL_LABELS: Readonly<Record<FeedStat, string>> = {
  pass_yds: 'PASS YDS',
  pass_td: 'PASS TD',
  int: 'INT',
  pass_cmp: 'CMP',
  rush_yds: 'RUSH YDS',
  car: 'CAR',
  rec: 'REC',
  rec_yds: 'REC YDS',
  tgt: 'TGT',
};
const NFL_BY_POSITION: Readonly<Record<string, readonly FeedStat[]>> = {
  QB: ['pass_yds', 'pass_td', 'pass_cmp', 'int', 'rush_yds'],
  RB: ['rush_yds', 'car', 'rec', 'rec_yds'],
  WR: ['rec', 'rec_yds', 'tgt'],
  TE: ['rec', 'rec_yds', 'tgt'],
};

function addNfl(out: Collector, slate: FeedSlate): void {
  for (const game of [...slate.games, ...slate.later]) {
    const sides = { away: game.away, home: game.home } as const;
    const box: Record<'away' | 'home', BoxRow[]> = { away: [], home: [] };
    const cells: { side: 'away' | 'home'; player: NonNullable<typeof game.sim>['players'][number]; stats: StatCell[] }[] = [];
    for (const player of game.sim?.players ?? []) {
      const list = NFL_BY_POSITION[player.position] ?? (Object.keys(player.stats) as FeedStat[]);
      const stats = list.map((stat) => ({ label: NFL_LABELS[stat], proj: finite(player.stats[stat]?.mean), actual: finite(player.actual?.[stat]) }));
      box[player.side].push({ name: player.name, position: player.position, stats });
      cells.push({ side: player.side, player, stats });
    }
    const winHome = game.sim?.home_win ?? game.projection?.home_win ?? null;
    const view = (side: 'away' | 'home'): SearchGame => {
      const other = side === 'away' ? 'home' : 'away';
      return {
        league: 'nfl',
        id: game.id,
        start: game.start_time,
        status: game.status,
        team: sides[side].abbreviation,
        opp: sides[other].abbreviation,
        home: game.neutral_site || game.listed ? null : side === 'home',
        teamScore: sides[side].score,
        oppScore: sides[other].score,
        win: winHome === null ? null : side === 'home' ? winHome : 1 - winHome,
        projTeam: (side === 'away' ? game.sim?.away_points.mean : game.sim?.home_points.mean) ?? null,
        projOpp: (side === 'away' ? game.sim?.home_points.mean : game.sim?.away_points.mean) ?? null,
        competition: game.competition,
        box: box[side],
      };
    };
    const views = { away: view('away'), home: view('home') };
    for (const side of ['away', 'home'] as const) out.team(teamEntry('nfl', null, sides[side], { kind: 'sport', league: 'nfl' }), views[side]);
    for (const { side, player, stats } of cells) {
      out.player(
        {
          key: `nfl:${player.id}`,
          league: 'nfl',
          group: null,
          name: player.name,
          team: sides[side].abbreviation,
          teamName: sides[side].name,
          position: player.position,
          headshot: nflHeadshotUrl(player.id),
          logo: sides[side].logo_url,
        },
        {
          game: views[side],
          position: player.position,
          status: player.status,
          play: player.play,
          stats,
          open: game.status === 'scheduled' ? { kind: 'nfl-player', eventId: game.id, athleteId: player.id } : { kind: 'sport', league: 'nfl' },
        },
      );
    }
  }
}

/** College basketball */

const CBB_STATS = [
  ['min', 'MIN'],
  ['pts', 'PTS'],
  ['reb', 'REB'],
  ['ast', 'AST'],
  ['tpm', '3PM'],
] as const;

function addCbb(out: Collector, slate: CbbSlate): void {
  for (const game of [...slate.games, ...slate.later]) {
    const sides = { away: game.away, home: game.home } as const;
    const box: Record<'away' | 'home', BoxRow[]> = { away: [], home: [] };
    const cells: { side: 'away' | 'home'; player: NonNullable<typeof game.sim>['players'][number]; stats: StatCell[] }[] = [];
    for (const player of game.sim?.players ?? []) {
      const stats = CBB_STATS.map(([stat, label]) => ({ label, proj: finite(player.stats[stat]?.mean), actual: finite(player.actual?.[stat]) }));
      box[player.side].push({ name: player.name, position: player.position, stats });
      cells.push({ side: player.side, player, stats });
    }
    const winHome = game.sim?.home_win ?? null;
    const view = (side: 'away' | 'home'): SearchGame => {
      const other = side === 'away' ? 'home' : 'away';
      return {
        league: 'cbb',
        id: game.id,
        start: game.start_time,
        status: game.status,
        team: sides[side].abbreviation,
        opp: sides[other].abbreviation,
        home: game.neutral_site ? null : side === 'home',
        teamScore: sides[side].score,
        oppScore: sides[other].score,
        win: winHome === null ? null : side === 'home' ? winHome : 1 - winHome,
        projTeam: (side === 'away' ? game.sim?.away_points.mean : game.sim?.home_points.mean) ?? null,
        projOpp: (side === 'away' ? game.sim?.home_points.mean : game.sim?.away_points.mean) ?? null,
        competition: null,
        box: box[side],
      };
    };
    const views = { away: view('away'), home: view('home') };
    for (const side of ['away', 'home'] as const) {
      const team = sides[side];
      out.team(
        {
          key: `cbb:team:${team.id}`,
          league: 'cbb',
          group: team.conference,
          name: team.name,
          abbr: team.abbreviation,
          logo: team.logo_url,
          record: team.record,
          open: { kind: 'sport', league: 'cbb' },
        },
        views[side],
      );
    }
    for (const { side, player, stats } of cells) {
      out.player(
        {
          key: `cbb:${player.id}`,
          league: 'cbb',
          group: null,
          name: player.name,
          team: sides[side].abbreviation,
          teamName: sides[side].name,
          position: player.position,
          headshot: cbbHeadshotUrl(player.id),
          logo: sides[side].logo_url,
        },
        { game: views[side], position: player.position, status: null, play: player.play, stats, open: { kind: 'sport', league: 'cbb' } },
      );
    }
  }
}

/** Esports */

const ESPORTS_LABELS: Readonly<Record<string, string>> = {
  kills: 'K',
  deaths: 'D',
  assists: 'A',
  last_hits: 'LH',
  cs: 'CS',
  gpm: 'GPM',
  adr: 'ADR',
  headshots: 'HS',
};

function esportsLabel(stat: string): string {
  return ESPORTS_LABELS[stat] ?? stat.replace(/_/g, ' ').toUpperCase();
}

function esportsStatus(status: string | undefined): SearchStatus {
  if (status === 'finished') return 'final';
  if (status === 'live') return 'in_progress';
  return 'scheduled';
}

function addEsports(out: Collector, doc: EsportsDocument): void {
  for (const title of doc.titles) {
    for (const match of title.matches) {
      const box = new Map<string, BoxRow[]>(match.teams.map((team) => [team, []]));
      const rows = match.players.map((player) => {
        const stats = player.props.map((prop) => ({ label: esportsLabel(prop.stat), proj: finite(prop.projection?.mean ?? prop.mean), actual: finite(prop.actual) }));
        box.get(player.team)?.push({ name: player.name, position: '', stats });
        return { player, stats };
      });
      const view = (index: 0 | 1): SearchGame => {
        const team = match.teams[index];
        const opp = match.teams[index === 0 ? 1 : 0];
        const decided = match.winner ?? null;
        return {
          league: 'esports',
          id: match.id,
          start: match.start_time,
          status: esportsStatus(match.status),
          team,
          opp,
          home: null,
          teamScore: match.score ? match.score[index] : decided ? (decided === team ? 1 : 0) : null,
          oppScore: match.score ? match.score[index === 0 ? 1 : 0] : decided ? (decided === opp ? 1 : 0) : null,
          win: null,
          projTeam: null,
          projOpp: null,
          competition: match.competition,
          box: box.get(team) ?? [],
        };
      };
      const views = new Map<string, SearchGame>([
        [match.teams[0], view(0)],
        [match.teams[1], view(1)],
      ]);
      for (const [name, game] of views) {
        out.team(
          { key: `esports:team:${title.title}:${name.toLowerCase()}`, league: 'esports', group: title.title, name, abbr: name, logo: null, record: null, open: { kind: 'sport', league: 'esports' } },
          game,
        );
      }
      for (const { player, stats } of rows) {
        const game = views.get(player.team);
        if (!game) continue;
        out.player(
          {
            key: `esports:${title.title}:${player.name.toLowerCase()}:${player.team.toLowerCase()}`,
            league: 'esports',
            group: title.title,
            name: player.name,
            team: player.team,
            teamName: player.team,
            position: '',
            headshot: null,
            logo: null,
          },
          { game, position: '', status: null, play: null, stats, open: { kind: 'sport', league: 'esports' } },
        );
      }
    }
  }
}

/** NBA */

function nbaRowStats(row: PlayerGameRow | null): StatCell[] {
  return [
    { label: 'MIN', proj: null, actual: row ? row.min : null },
    { label: 'PTS', proj: null, actual: row ? row.pts : null },
    { label: 'REB', proj: null, actual: row ? row.reb : null },
    { label: 'AST', proj: null, actual: row ? row.ast : null },
    { label: '3PM', proj: null, actual: row ? row.tpm : null },
  ];
}

function nbaStatus(state: string, completed: boolean | null): SearchStatus {
  if (completed || state === 'post') return 'final';
  if (state === 'in') return 'in_progress';
  return 'scheduled';
}

function addNba(out: Collector, source: NonNullable<SearchSources['nba']>): void {
  const { slate, card } = source;
  const context = card.projection_context?.players ?? {};
  const logs = new Map<string, PlayerGameRow[]>();
  const log = (id: string): PlayerGameRow[] => {
    let rows = logs.get(id);
    if (!rows) {
      rows = unpackPlayerGames(context[id]?.games);
      logs.set(id, rows);
    }
    return rows;
  };
  for (const game of slate.games) {
    const rates = card.games.find((item) => item.event_id === game.event_id);
    const sim = source.sim(game.event_id);
    const status = nbaStatus(game.status_state, game.completed);
    const sides = { away: game.away, home: game.home } as const;
    const box: Record<'away' | 'home', BoxRow[]> = { away: [], home: [] };
    const score: Record<'away' | 'home', number | null> = { away: null, home: null };
    const cells: { side: 'away' | 'home'; id: string; name: string; position: string; status: string; headshot: string | null; stats: StatCell[]; last: SearchPlayer['last'] }[] = [];
    for (const player of rates?.players ?? []) {
      const side = player.team_id === game.home.team_id ? 'home' : player.team_id === game.away.team_id ? 'away' : null;
      if (!side) continue;
      const rows = log(player.athlete_id);
      const played = status === 'final' ? (rows.find((row) => row.date === game.date) ?? null) : null;
      if (played && score[side] === null) {
        score[side] = played.teamPts;
        score[side === 'home' ? 'away' : 'home'] = played.oppPts;
      }
      const simPlayer = sim?.[side].players.find((item) => item.athlete_id === player.athlete_id);
      const expect = simPlayer?.expectation;
      const stats = nbaRowStats(played);
      if (expect) {
        stats[0]!.proj = expect.minMean;
        stats[1]!.proj = expect.ptsMean;
        stats[2]!.proj = expect.rebMean;
        stats[3]!.proj = expect.astMean;
        stats[4]!.proj = finite(expect.counts?.tpm);
      }
      const latest = rows.filter((row) => row.date < game.date || (status === 'final' && row.date === game.date)).at(-1) ?? null;
      const last = latest ? { date: latest.date, opp: NBA_TEAMS[latest.opp]?.abbr ?? latest.opp, home: latest.home, stats: nbaRowStats(latest) } : null;
      if (status !== 'final' || played) box[side].push({ name: player.name, position: player.position, stats });
      cells.push({ side, id: player.athlete_id, name: player.name, position: player.position, status: player.injury_status, headshot: playerHeadshotUrl(player), stats, last });
    }
    const winHome = sim ? sim.wins.home / Math.max(1, sim.wins.away + sim.wins.home + sim.wins.tie) : null;
    const view = (side: 'away' | 'home'): SearchGame => {
      const other = side === 'away' ? 'home' : 'away';
      const means = sim?.forecast ? { away: sim.forecast.awayMean, home: sim.forecast.homeMean } : null;
      return {
        league: 'nba',
        id: game.event_id,
        start: game.start_time,
        status,
        team: sides[side].abbreviation,
        opp: sides[other].abbreviation,
        home: game.neutral_site ? null : side === 'home',
        teamScore: score[side],
        oppScore: score[other],
        win: winHome === null ? null : side === 'home' ? winHome : 1 - winHome,
        projTeam: means ? means[side] : null,
        projOpp: means ? means[other] : null,
        competition: null,
        box: box[side],
      };
    };
    const views = { away: view('away'), home: view('home') };
    for (const side of ['away', 'home'] as const) {
      const team = sides[side];
      out.team(
        {
          key: `nba:team:${team.team_id}`,
          league: 'nba',
          group: null,
          name: team.name,
          abbr: team.abbreviation,
          logo: teamLogoUrl(team),
          record: null,
          open: { kind: 'sport', league: 'nba' },
        },
        views[side],
      );
    }
    for (const cell of cells) {
      const team = sides[cell.side];
      out.player(
        {
          key: `nba:${cell.id}`,
          league: 'nba',
          group: null,
          name: cell.name,
          team: team.abbreviation,
          teamName: team.name,
          position: cell.position,
          headshot: cell.headshot,
          logo: teamLogoUrl(team),
        },
        {
          game: views[cell.side],
          position: cell.position,
          status: cell.status === 'healthy' ? null : cell.status,
          play: null,
          stats: cell.stats,
          open: { kind: 'nba-player', eventId: game.event_id, athleteId: cell.id },
        },
        cell.last,
      );
    }
  }
}

/** Every player and team on the loaded cards, across leagues. */
export function buildSearchIndex(sources: SearchSources): SearchEntry[] {
  const out = new Collector();
  const steps: [unknown, () => void][] = [
    [sources.nba, () => addNba(out, sources.nba!)],
    [sources.cbb, () => addCbb(out, sources.cbb!)],
    [sources.nfl, () => addNfl(out, sources.nfl!)],
    [sources.nhl, () => addNhl(out, sources.nhl!)],
    [sources.esports, () => addEsports(out, sources.esports!)],
  ];
  for (const [present, run] of steps) {
    if (!present) continue;
    try {
      run();
    } catch {
      // One league's odd file never empties the others.
    }
  }
  return out.entries();
}

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function haystack(entry: SearchEntry): string[] {
  return entry.kind === 'team' ? [entry.name, entry.abbr] : [entry.name, entry.team, entry.teamName];
}

/** Lower is better; null is no match. */
export function matchScore(entry: SearchEntry, query: string): number | null {
  const q = normalize(query);
  if (!q) return null;
  const tokens = q.split(' ');
  const [primary, ...rest] = haystack(entry).map(normalize);
  const name = primary ?? '';
  if (name === q) return 0;
  if (entry.kind === 'team' && normalize(entry.abbr) === q) return 0;
  if (name.startsWith(q)) return 1;
  const words = name.split(' ');
  if (tokens.every((token) => words.some((word) => word.startsWith(token)))) return 2;
  if (name.includes(q)) return 3;
  const all = [name, ...rest].join(' ').split(' ');
  if (tokens.every((token) => all.some((word) => word.startsWith(token)))) return 4;
  return null;
}

export function searchEntries(entries: readonly SearchEntry[], query: string, limit = 40): SearchEntry[] {
  const hits: { entry: SearchEntry; score: number }[] = [];
  for (const entry of entries) {
    const score = matchScore(entry, query);
    if (score !== null) hits.push({ entry, score });
  }
  const order: Record<SearchLeague, number> = { nba: 0, cbb: 1, nfl: 2, nhl: 3, esports: 4 };
  hits.sort((a, b) => a.score - b.score || (a.entry.kind === b.entry.kind ? 0 : a.entry.kind === 'team' ? -1 : 1) || order[a.entry.league] - order[b.entry.league] || a.entry.name.localeCompare(b.entry.name));
  return hits.slice(0, limit).map((hit) => hit.entry);
}
