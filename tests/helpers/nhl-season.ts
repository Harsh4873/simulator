import type { NhlBoxGame, NhlLine, NhlPosition, NhlTeamBox } from '../../src/nhl/boxscore.ts';
import { binomial, mulberry32, poisson, type Rng } from '../../src/rng.ts';

export function nhlLine(id: string, name: string, position: NhlPosition, patch: Partial<NhlLine> = {}): NhlLine {
  return { id, name, position, toi: position === 'G' ? 60 : position === 'D' ? 20 : 15, goals: 0, assists: 0, shots: 0, blocks: 0, shots_against: 0, saves: 0, ...patch };
}

export interface SyntheticTeam {
  abbr: string;
  attack: number;
  /** Shot share per skater, forwards first. */
  shares: number[];
  savePct: [number, number];
}

const SKATERS = 18;

function pick(weights: readonly number[], rng: Rng): number {
  const sum = weights.reduce((total, weight) => total + weight, 0);
  let target = rng() * sum;
  for (let index = 0; index < weights.length; index += 1) {
    target -= weights[index]!;
    if (target < 0) return index;
  }
  return weights.length - 1;
}

/**
 * A synthetic season among `teamCount` teams with known strengths: each skater shoots his share of his team's shots and
 * scores at 10%, two assists on most goals, and the first goalie starts three games in four.
 */
export function nhlSeason(days: number, seed = 5, teamCount = 8): { games: NhlBoxGame[]; teams: SyntheticTeam[] } {
  const rng = mulberry32(seed);
  const teams: SyntheticTeam[] = Array.from({ length: teamCount }, (_, index) => {
    const raw = Array.from({ length: SKATERS }, (_, slot) => (slot < 12 ? 1.6 - slot * 0.08 : 0.8 - (slot - 12) * 0.06));
    const sum = raw.reduce((total, value) => total + value, 0);
    return {
      abbr: `T${String.fromCharCode(65 + index)}`,
      attack: 0.8 + (index / (teamCount - 1)) * 0.4,
      shares: raw.map((value) => value / sum),
      savePct: [0.915 - index * 0.002, 0.895],
    };
  });
  const games: NhlBoxGame[] = [];
  const side = (team: SyntheticTeam, opp: SyntheticTeam, home: boolean, starter: 0 | 1, gameId: string): { box: NhlTeamBox; goals: number } => {
    const shotMean = 28 * team.attack * (home ? 1.03 : 0.97);
    const shots = poisson(shotMean, rng);
    const save = opp.savePct[starter];
    const goals = binomial(shots, 1 - save, rng);
    const shotSplit = new Array<number>(SKATERS).fill(0);
    for (let shot = 0; shot < shots; shot += 1) shotSplit[pick(team.shares, rng)]! += 1;
    const goalSplit = new Array<number>(SKATERS).fill(0);
    const assistSplit = new Array<number>(SKATERS).fill(0);
    for (let goal = 0; goal < goals; goal += 1) {
      const scorer = pick(shotSplit.map((count, index) => Math.max(0, count - goalSplit[index]!)), rng);
      goalSplit[scorer]! += 1;
      const count = rng() < 0.7 ? 2 : rng() < 0.8 ? 1 : 0;
      const taken = new Set([scorer]);
      for (let a = 0; a < count; a += 1) {
        const helper = pick(team.shares.map((share, index) => (taken.has(index) ? 0 : share)), rng);
        taken.add(helper);
        assistSplit[helper]! += 1;
      }
    }
    const players: NhlLine[] = team.shares.map((_, index) =>
      nhlLine(`${team.abbr}-${index}`, `${team.abbr} Skater ${index}`, index < 12 ? (index % 3 === 0 ? 'C' : 'W') : 'D', {
        goals: goalSplit[index]!,
        assists: assistSplit[index]!,
        shots: shotSplit[index]!,
        blocks: index >= 12 ? 1 : 0,
        toi: index < 12 ? 20 - index * 0.6 : 22 - (index - 12),
      }),
    );
    void gameId;
    return { box: { id: team.abbr, abbr: team.abbr, score: goals, goals, shots, pp_goals: 0, pp_chances: 3, players }, goals };
  };
  let serial = 1;
  for (let day = 0; day < days; day += 1) {
    const order = teams.map((team) => ({ team, key: rng() })).sort((a, b) => a.key - b.key).map((item) => item.team);
    for (let index = 0; index + 1 < order.length; index += 2) {
      const homeTeam = order[index]!;
      const awayTeam = order[index + 1]!;
      const id = String(400000000 + serial++);
      const homeStarter: 0 | 1 = rng() < 0.75 ? 0 : 1;
      const awayStarter: 0 | 1 = rng() < 0.75 ? 0 : 1;
      const home = side(homeTeam, awayTeam, true, awayStarter, id);
      const away = side(awayTeam, homeTeam, false, homeStarter, id);
      const goalie = (team: SyntheticTeam, slot: 0 | 1, against: NhlTeamBox) =>
        nhlLine(`${team.abbr}-g${slot}`, `${team.abbr} Goalie ${slot}`, 'G', { shots_against: against.shots, saves: against.shots - against.goals });
      home.box.players.push(goalie(homeTeam, homeStarter, away.box));
      away.box.players.push(goalie(awayTeam, awayStarter, home.box));
      let periods = 3;
      if (home.goals === away.goals) {
        periods = 5;
        if (rng() < 0.5) home.box.score += 1;
        else away.box.score += 1;
      }
      games.push({ id, start_time: new Date(Date.UTC(2026, 9, 8 + day, 0)).toISOString(), season: 2027, season_type: 2, periods, neutral: false, home: home.box, away: away.box });
    }
  }
  return { games, teams };
}

const SKATER_KEYS = ['blockedShots', 'hits', 'takeaways', 'plusMinus', 'timeOnIce', 'powerPlayTimeOnIce', 'shortHandedTimeOnIce', 'evenStrengthTimeOnIce', 'shifts', 'goals', 'ytdGoals', 'assists', 'shotsTotal', 'shotsMissed', 'shootoutGoals', 'faceoffsWon', 'faceoffsLost', 'faceoffPercent', 'giveaways', 'penalties', 'penaltyMinutes'];
const GOALIE_KEYS = ['goalsAgainst', 'shotsAgainst', 'shootoutSaves', 'shootoutShotsAgainst', 'saves', 'savePct', 'evenStrengthSaves', 'powerPlaySaves', 'shortHandedSaves', 'timeOnIce', 'ytdGoals', 'penaltyMinutes'];

const clock = (minutes: number) => `${Math.floor(minutes)}:${String(Math.round((minutes % 1) * 60)).padStart(2, '0')}`;

/** An ESPN-shaped summary for a box game, the way the endpoint lays it out. */
export function summaryOf(game: NhlBoxGame, detail = game.periods === 5 ? 'Final/SO' : game.periods === 4 ? 'Final/OT' : 'Final'): unknown {
  const team = (side: NhlTeamBox) => ({ id: side.id, abbreviation: side.abbr });
  const skater = (line: NhlLine) => {
    const value: Record<string, string> = { blockedShots: String(line.blocks), timeOnIce: clock(line.toi), goals: String(line.goals), assists: String(line.assists), shotsTotal: String(line.shots) };
    return { athlete: { id: line.id, displayName: line.name, position: { abbreviation: line.position === 'W' ? 'LW' : line.position } }, stats: SKATER_KEYS.map((key) => value[key] ?? '0') };
  };
  const goalie = (line: NhlLine) => {
    const value: Record<string, string> = { goalsAgainst: String(line.shots_against - line.saves), shotsAgainst: String(line.shots_against), saves: String(line.saves), timeOnIce: clock(line.toi) };
    return { athlete: { id: line.id, displayName: line.name, position: { abbreviation: 'G' } }, stats: GOALIE_KEYS.map((key) => value[key] ?? '0') };
  };
  const groups = (side: NhlTeamBox) => [
    { name: 'forwards', keys: SKATER_KEYS, athletes: side.players.filter((line) => line.position === 'C' || line.position === 'W').map(skater) },
    { name: 'defenses', keys: SKATER_KEYS, athletes: side.players.filter((line) => line.position === 'D').map(skater) },
    { name: 'skaters', keys: SKATER_KEYS, athletes: [] },
    { name: 'goalies', keys: GOALIE_KEYS, athletes: side.players.filter((line) => line.position === 'G').map(goalie) },
  ];
  return {
    header: {
      id: game.id,
      season: { year: game.season, type: game.season_type },
      competitions: [{
        date: game.start_time,
        neutralSite: game.neutral,
        status: { type: { state: 'post', completed: true, shortDetail: detail } },
        competitors: [
          { homeAway: 'home', score: String(game.home.score), team: team(game.home) },
          { homeAway: 'away', score: String(game.away.score), team: team(game.away) },
        ],
      }],
    },
    boxscore: {
      teams: [game.away, game.home].map((side) => ({ team: team(side), statistics: [{ name: 'shotsTotal', displayValue: String(side.shots) }, { name: 'powerPlayGoals', displayValue: String(side.pp_goals) }, { name: 'powerPlayOpportunities', displayValue: String(side.pp_chances) }] })),
      players: [game.away, game.home].map((side) => ({ team: team(side), statistics: groups(side) })),
    },
    odds: [{ details: 'never read' }],
  };
}

