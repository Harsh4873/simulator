// Grades the NHL model against the books from data/nhl-lines and the finals in data/nhl-cache.json, at each game's last
// snapshot before puck drop. Read only: prints a summary and changes nothing.
import { matchesNhlFinal, nhlForwardScores, type PregameNhlRecord } from '../src/nhl/forecast-record.ts';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { americanBreakEven, profitPerStake } from '../src/props.ts';
import { parseNhlCache, unpackGame, type NhlBoxGame, type NhlLine } from '../src/nhl/boxscore.ts';
import { parseNhlLineArchive, type ArchivedGame } from '../src/nhl/line-archive.ts';

const DIR = 'data/nhl-lines';
const cache = parseNhlCache(existsSync('data/nhl-cache.json') ? readFileSync('data/nhl-cache.json', 'utf8') : '');
const finals = new Map<string, NhlBoxGame>((cache?.games ?? []).map((game) => unpackGame(game, cache!)).map((game) => [game.id, game]));
const games: ArchivedGame[] = existsSync(DIR)
  ? readdirSync(DIR).filter((name) => name.endsWith('.json')).flatMap((name) => parseNhlLineArchive(readFileSync(`${DIR}/${name}`, 'utf8'), name.slice(0, -5)).games)
  : [];

/** Two prices to the chance of the first side without the book's margin. */
function fair(first: number | null, second: number | null): number | null {
  const a = first === null ? null : americanBreakEven(first);
  const b = second === null ? null : americanBreakEven(second);
  return a === null || b === null ? null : a / (a + b);
}

const chanceAbove = (counts: readonly [number, number][], line: number) => {
  let above = 0;
  let decided = 0;
  for (const [value, count] of counts) {
    if (value !== line) decided += count;
    if (value > line) above += count;
  }
  return decided ? above / decided : null;
};

function statOf(line: NhlLine, market: string): number {
  if (market === 'points') return line.goals + line.assists;
  return market === 'shots' ? line.shots : market === 'assists' ? line.assists : line.saves;
}

interface Tally { n: number; model: number; market: number; plays: number; won: number; units: number }
const tally = (): Tally => ({ n: 0, model: 0, market: 0, plays: 0, won: 0, units: 0 });
/** Scores one two-way market: Brier for the model and the fair market chance, then a flat bet on the side the model favors by 3+ points. */
function add(row: Tally, model: number, market: number, yes: boolean, yesOdds: number, noOdds: number): void {
  const y = yes ? 1 : 0;
  row.n += 1;
  row.model += (model - y) ** 2;
  row.market += (market - y) ** 2;
  const edge = model - market;
  if (Math.abs(edge) < 0.03) return;
  const backYes = edge > 0;
  const won = backYes === yes;
  row.plays += 1;
  row.won += won ? 1 : 0;
  row.units += won ? profitPerStake(backYes ? yesOdds : noOdds) ?? 0 : -1;
}

const rows: Record<string, Tally> = {};
let unpricedTotals = 0;
let unpricedSquaredError = 0;
let settled = 0;
const of = (key: string) => (rows[key] ??= tally());
for (const game of games) {
  const final = finals.get(game.event_id);
  if (!final || !matchesNhlFinal(final, game.event_id, game.start, game.home, game.away)) continue;
  const snap = game.last;
  if (!(Date.parse(snap.at) < Date.parse(game.start))) continue;
  settled++;
  const margin = final.home.score - final.away.score;
  const total = final.home.score + final.away.score;
  const market = snap.markets.find((row) => row.book.replace(/\s/g, '').toLowerCase() === 'draftkings') ?? snap.markets[0];
  if (market) {
    const ml = fair(market.home_ml, market.away_ml);
    if (ml !== null) add(of('moneyline'), snap.model.home_win, ml, margin > 0, market.home_ml!, market.away_ml!);
    const pl = fair(market.home_spread_odds, market.away_spread_odds);
    const covers = market.home_spread === null ? null : chanceAbove(snap.model.margins, -market.home_spread);
    if (pl !== null && covers !== null && margin + market.home_spread! !== 0) add(of('puck line'), covers, pl, margin + market.home_spread! > 0, market.home_spread_odds!, market.away_spread_odds!);
    const over = market.total === null ? null : chanceAbove(snap.model.totals, market.total);
    if (over !== null && market.total !== null && total !== market.total) {
      const above = total > market.total;
      const fairOver = fair(market.total_over_odds ?? null, market.total_under_odds ?? null);
      if (fairOver !== null) add(of('priced total'), over, fairOver, above, market.total_over_odds!, market.total_under_odds!);
      else {
        unpricedTotals++;
        unpricedSquaredError += (over - Number(above)) ** 2;
      }
    }
  }
  const lines = new Map([...final.home.players, ...final.away.players].map((line) => [line.id, line]));
  for (const [athlete, kind, line, overOdds, underOdds, chance] of snap.props) {
    const played = lines.get(athlete);
    const fairOver = fair(overOdds, underOdds);
    if (!played || fairOver === null) continue;
    const value = statOf(played, kind);
    if (value === line) continue;
    add(of(`prop ${kind}`), chance, fairOver, value > line, overOdds, underOdds);
  }
}

console.log(`NHL against the books: ${games.length} games archived, ${settled} final.`);
for (const [key, row] of Object.entries(rows)) {
  if (!row.n) continue;
  console.log(
    `${key}: ${row.n} graded, Brier model ${(row.model / row.n).toFixed(4)} vs market ${(row.market / row.n).toFixed(4)}; ` +
      `model leans of 3+ points ${row.won}-${row.plays - row.won}, ${row.units >= 0 ? '+' : ''}${row.units.toFixed(2)} units`,
  );
}

if (unpricedTotals) {
  console.log(`Unpriced totals: ${unpricedTotals} graded, model Brier ${(unpricedSquaredError / unpricedTotals).toFixed(4)}, 50% reference 0.2500. Market Brier and units unavailable.`);
}

const forwardDir = 'data/nhl-forecasts';
const records: PregameNhlRecord[] = existsSync(forwardDir)
  ? readdirSync(forwardDir).filter(name => name.endsWith('.json')).flatMap(name => JSON.parse(readFileSync(`${forwardDir}/${name}`, 'utf8')))
  : [];
for (const [version, s] of nhlForwardScores(records, finals)) {
  console.log(`Pregame ${version}: ${s.settled} settled of ${s.saved} saved with matching schedule and teams.`);
  if (!s.settled) continue;
  const rate = (sum: number) => (sum / s.settled).toFixed(4);
  console.log(`Winner Brier ${rate(s.brier)} vs home prior ${rate(s.priorBrier)}. Average goals ${rate(s.observedGoals + s.bias)} projected and ${rate(s.observedGoals)} observed. Total goals MAE ${rate(s.totalError)}, bias ${rate(s.bias)}, interval coverage ${rate(s.covered)}. Prior total MAE ${s.priorGames ? (s.priorError / s.priorGames).toFixed(4) : 'unavailable'} on ${s.priorGames}.`);
}
