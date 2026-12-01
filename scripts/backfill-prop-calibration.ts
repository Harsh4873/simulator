// Rebuilds every archived pre-tip card from before the current family's first live day with the current source (the
// stored roster, injury report, training events and cutoff, as `npm run picks:backfill` does), compares the last card
// before each tip with the lines the feed had posted when that card was built, settles them on the box scores, and
// writes the calibration rows to data/prop-backfill/<family>.json. The prop fit scores those days alongside the
// family's live days, so a new family does not wait for weeks of its own lines. Prices are read after the draws exist
// and never reach the simulation. Run it after bumping MODEL_VERSION, before the release ships.
import { mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simulate } from '../src/simulate.ts';
import { fnv1a } from '../src/rng.ts';
import { attachPlayCache } from './play-cache.ts';
import { fitPlayers } from '../src/fit.ts';
import { fitMatchup, fitCurrentRoles, eligibleEvents, MODEL_VERSION } from '../src/team-model.ts';
import { addEvidence } from '../src/model-evidence.ts';
import { aggregateShooting } from '../src/event-cache.ts';
import { fitShootingPriors } from '../src/shooting-priors.ts';
import { availabilityHistory } from '../src/availability-history.ts';
import { fillThinRoster, rosterIssue } from '../src/roster-capacity.ts';
import { eventOutcomes } from './build-rate-card.ts';
import { fetchPriceDay, readLedgers } from './build-picks.ts';
import { bookKey, postedLines, type BookLine } from '../src/book-lines.ts';
import { chicagoDate } from '../src/date.ts';
import { emptyLedger, mergeOpen, openRows, settle, updateClose } from '../src/pick-ledger.ts';
import type { LedgerFile } from '../src/picks.ts';
import { packBackfill, rowsFromLedger } from '../src/prop-calibration.ts';
import type { ForecastArchive } from '../src/forecast-archive.ts';
import type { CompletedEvent } from '../src/parse-summary.ts';
import type { ShootingCache } from '../src/types.ts';

const draws = Number(process.env.BACKFILL_DRAWS ?? 10000);
if (!Number.isInteger(draws) || draws < 1000) throw new Error('BACKFILL_DRAWS must be an integer of at least 1000');
const cache = JSON.parse(readFileSync('data/shooting-cache.json', 'utf8')) as ShootingCache;
attachPlayCache(cache, 'data/shooting-cache.json');
const events = cache.events ?? [];
const byId = new Map<string, CompletedEvent>(events.map((event) => [event.event_id, event]));
const archiveDir = 'data/forecast-archive';
const archives = (existsSync(archiveDir) ? readdirSync(archiveDir, { recursive: true }).map(String) : [])
  .filter((file) => file.endsWith('.json') && !file.split('/').at(-1)!.startsWith('inputs-'))
  .sort()
  .map((file) => ({ file, data: JSON.parse(readFileSync(join(archiveDir, file), 'utf8')) as ForecastArchive }));

// Days the family has logged live are scored on what it showed then; the backfill stops the day before the first.
const live = rowsFromLedger([...readLedgers('data/pick-ledger').values()], MODEL_VERSION);
const before = live[0]?.date ?? chicagoDate(new Date());

// The last card published before each tip is the forecast that gets compared.
const latest = new Map<string, { file: string; archive: ForecastArchive; game: ForecastArchive['slate']['games'][number] }>();
for (const { file, data } of archives) {
  for (const game of data.slate.games) {
    if (game.date >= before || !(Date.parse(data.card.generated_at!) < Date.parse(game.start_time)) || !data.source_lineage?.roster || !data.source_lineage?.injuries || !byId.has(game.event_id)) continue;
    const previous = latest.get(game.event_id);
    if (!previous || Date.parse(data.card.generated_at!) > Date.parse(previous.archive.card.generated_at!)) latest.set(game.event_id, { file, archive: data, game });
  }
}
const groups = new Map<string, { archive: ForecastArchive; games: ForecastArchive['slate']['games'] }>();
for (const { file, archive, game } of latest.values()) {
  const group = groups.get(file) ?? { archive, games: [] };
  group.games.push(game);
  groups.set(file, group);
}
const dates = [...new Set([...latest.values()].map((item) => item.game.date))].sort();
const feedByDate = new Map<string, BookLine[]>();
for (const date of dates) feedByDate.set(date, await fetchPriceDay(date));

const ledgers = new Map<string, LedgerFile>();
let games = 0;
for (const [, { archive, games: slateGames }] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
  if (!slateGames.some((game) => feedByDate.get(game.date)?.length)) continue;
  const cutoff = archive.card.generated_at!;
  const lineage = archive.source_lineage!;
  const ids = new Set(lineage.training_event_ids);
  const training = eligibleEvents(events.filter((event) => ids.has(event.event_id)), cutoff);
  const season = slateGames[0].season;
  const prior = archives.map((item) => item.data).filter((item) => Date.parse(item.card.generated_at!) < Date.parse(cutoff));
  const fitted = fitPlayers({ roster: lineage.roster!, injuries: lineage.injuries!, outcomes: eventOutcomes(training), shooting: aggregateShooting(training), skillModel: fitShootingPriors(training, season), activeSeason: season });
  fitCurrentRoles(fitted.players, training, season, availabilityHistory(prior, training, cutoff), cutoff);
  addEvidence(fitted.players, training, cutoff);
  for (const game of slateGames) {
    const feed = feedByDate.get(game.date);
    if (!feed?.length) continue;
    // Only prices from the feed's last capture before the card was built: older rows are markets the book had pulled.
    const posted = new Map<string, BookLine>();
    for (const line of postedLines(feed, cutoff).values()) if (line.event_id === game.event_id) posted.set(bookKey(line), line);
    if (!posted.size) continue;
    const rate = fillThinRoster({ event_id: game.event_id, away_team_id: game.away.team_id, home_team_id: game.home.team_id, players: fitted.players.filter((player) => player.team_id === game.away.team_id || player.team_id === game.home.team_id), context: fitMatchup(training, game, cutoff) });
    if (rosterIssue(rate)) continue;
    const sim = simulate(rate, fnv1a(`${game.event_id}:${cutoff}`), draws);
    const ledger = ledgers.get(game.date) ?? emptyLedger(game.date, 'replay');
    mergeOpen(ledger, openRows(game, rate, sim.playerDraws, posted, cutoff, undefined, MODEL_VERSION));
    ledgers.set(game.date, ledger);
    games += 1;
    if (games % 10 === 0) console.error(`${games} games rebuilt`);
  }
}
for (const ledger of ledgers.values()) {
  updateClose(ledger, feedByDate.get(ledger.date) ?? []);
  settle(ledger, byId);
}
const rows = rowsFromLedger([...ledgers.values()], MODEL_VERSION, ['replay']);
const file = packBackfill(rows, { model_version: MODEL_VERSION, built_at: new Date().toISOString(), draws, games });
mkdirSync('data/prop-backfill', { recursive: true });
writeFileSync(join('data/prop-backfill', `${MODEL_VERSION}.json`), `${JSON.stringify(file)}\n`);
const byGroup: Record<string, number> = {};
for (const row of rows) byGroup[row.group] = (byGroup[row.group] ?? 0) + 1;
console.log(JSON.stringify({ family: MODEL_VERSION, before, draws, games, days: ledgers.size, from: file.from, through: file.through, rows: rows.length, groups: byGroup }));
