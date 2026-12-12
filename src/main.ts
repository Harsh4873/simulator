import { pct } from './format.ts';
import './styles.css';
import './nhl/props.css';
import './search/search.css';
import {lineProbability} from './distributions.ts';
import {loadGeneration} from './load-generation.ts';
import type {RefreshHealth} from './generation.ts';
import { freshnessIssue } from './validate-card.ts';
import {
  cardForecast,
  DEFAULT_SIDE_SORTS,
  isColumnKey,
  marginsOf,
  nextBoxSort,
  DEFAULT_PROP_FORM,
  renderBoxScore,
  renderPlayerPanel,
  renderPropResults,
  type PanelTab,
  type PropFormState,
  type SideSorts,
} from './boxscore.ts';
import { nextPanelAthlete, sportFromStorage, themeFromStorage, type Sport } from './display.ts';
import { renderLineupEditor } from './lineup-editor.ts';
import { applyLineupOverrides, cleanOverrides, isLineupChoice, LINEUP_STORAGE_KEY, overridesKey, readStoredLineups, summarizeOverrides, type LineupOverrides } from './lineup-overrides.ts';
import { healthyCheck } from './generation.ts';
import { gameSeed } from './rng.ts';
import type { BookLine } from './book-lines.ts';
import { gameLeans, LEAN_BUCKETS, linesByKey, MIN_PLAY_SHARE, parsePicksFile, type Lean, type PicksFile } from './picks.ts';
import { gamePanelCalibration, parsePublishedPropCalibration, type PropCalibrationArtifact, type PropCalibrationCard, type PropCalibrationGroup, type PropPanelCalibration } from './prop-calibration.ts';
import {
  bookLineFor,
  defaultMarketLine,
  gameLogRowsHtml,
  historyChartBlockHtml,
  historySummaryHtml,
  historyWindowsHtml,
  isDefenseSlot,
  isBoardSort,
  isDvpFilter,
  isProjectionMode,
  isHistorySplit,
  isPropMarket,
  l10HistoricalValues,
  leanPanelHtml,
  measuredNoteHtml,
  modelChanceHtml,
  openLeanEvents,
  playedValues,
  postedLineHtml,
  boardInnerHtml,
  projectionChartHtml,
  renderProjections,
  searchHitsHtml,
  viewerLine,
  type BoardScope,
  type BoardSort,
  type DvpFilter,
  type DvpFocus,
  type ProjectionMode,
  type HistorySplit,
  type ProjectionView,
  type SupportMode,
} from './projections.ts';
import { unpackPlayerGames, type DefenseSlot } from './projection-context.ts';
import { dailyPanelState, leagueDailyPanelState, nflDailyPanelState, parseDailyFile, type DailyFile } from './daily-ledger.ts';
import type { LeagueGame } from './daily-price.ts';
import { renderDailyPanel } from './daily-panel.ts';
import { isPicksLeague, openPickCount, pickedEvents, renderPicksPage, type PicksLeague } from './picks-page.ts';
import { fetchPublishedIndex, fetchPublishedSimulation, type PublishedExpectation } from './published-sim.ts';
import { hydrateSimulationCache, persistSimulationEntry } from './simulation-cache.ts';
import { parseEsportsDocument, type EsportsDocument } from './esports/props.ts';
import { simulateMatch, type SimMatch } from './esports/sim.ts';
import {
  esportsBoardClick,
  findEsportsGame,
  initialEsportsBoard,
  isTitleName,
  openEsportsPlayer,
  parseEsportsLine,
  renderEsportsBoard,
  renderEsportsBox,
  renderEsportsGames,
  type EsportsBoardState,
  type EsportsGame,
} from './esports/view.ts';
import './esports/esports.css';
import { nextScoreExample } from './scoreboard.ts';
import { nhlGameLineValues, playNhlGame, renderNhlBox, type NhlBoxResult } from './nhl/box.ts';
import { parseNhlSlate, renderNhlSlate, type NhlFeedGame, type NhlFeedSlate } from './nhl/feed.ts';
import { defaultNhlForm, defaultNhlLine, findNhlPlayer, isNhlMarket, nhlMarketValues, renderNhlPlayerPanel, renderNhlPropResults, type NhlPanelTab, type NhlPropForm } from './nhl/panel.ts';
import { initialNhlPropsState, nhlPropsClick, parseNhlLine, renderNhlProps, type NhlPropsState } from './nhl/props.ts';
import {
  cbbGameLineValues,
  cbbMarketValues,
  defaultCbbForm,
  defaultCbbLine,
  findCbbPlayer,
  isCbbMarket,
  parseCbbSlate,
  playCbbGame,
  renderCbbBox,
  renderCbbPlayerPanel,
  renderCbbPropResults,
  renderCbbSlate,
  type CbbBoxResult,
  type CbbCard,
  type CbbPanelTab,
  type CbbPropForm,
  type CbbSlate,
} from './cbb/view.ts';
import { parseFeedSlate, renderFeedSlate, type FeedGame, type FeedSlate } from './feed.ts';
import { nflGameLineValues, playNflGame, renderNflBox, type NflBoxResult } from './nfl/box.ts';
import { defaultNflForm, defaultNflLine, findNflPlayer, isNflMarket, marketsFor, nflMarketValues, renderNflPlayerPanel, renderNflPropResults, type NflPanelTab, type NflPropForm } from './nfl/panel.ts';
import {
  initialNflProjectionState,
  isNflBoardMarket,
  isNflBoardSort,
  nflBoardGames,
  nflBoardInnerHtml,
  nflDefaultLine,
  nflDetailResultsHtml,
  nflGameById,
  nflHistoryHtml,
  openedPlayer,
  renderNflProjections,
  validNflLine,
  type NflProjectionView,
} from './nfl/props-board.ts';
import type { NflPosition } from './nfl/projection.ts';
import { buildSearchIndex, type OpenTarget, type SearchEntry } from './search/index.ts';
import { initialSearchState, openTargetFor, renderSearch, renderSearchResults, type SearchState } from './search/view.ts';
import { escapeHtml, renderSlate, type SlateFilter } from './slate.ts';
import { ITERATIONS, type Simulation } from './simulate.ts';
import type { RateCard, RateGame, Slate, SlateGame } from './types.ts';

const DATA_BASE = '/simulator/data/';
const THEME_KEY = 'simulator.theme';
const LAYOUT_KEY = 'simulator.layout';
const SPORT_KEY = 'simulator.sport';
const SECTION_KEY = 'simulator.sections';
const MEMORY_CACHE_LIMIT = 24;

const desk = document.querySelector<HTMLElement>('#desk');
const slateRoot = document.querySelector<HTMLElement>('#slate');
const boxRoot = document.querySelector<HTMLElement>('#boxscore');
const stageFrame = document.querySelector<HTMLElement>('[data-region="stage"]');
const playerFrame = document.querySelector<HTMLElement>('[data-region="player"]');
const panelBody = document.querySelector<HTMLElement>('[data-panel-body]');
const projectionsRoot = document.querySelector<HTMLElement>('#projections');
const projectionsFrame = document.querySelector<HTMLElement>('[data-region="projections"]');

let slate: Slate | null = null;
let card: RateCard | null = null;
let health:RefreshHealth|null=null;
let bound = false;
let running = false;
let cancelRun: (()=>void) | null = null;
let prefetchWorker: Worker | null = null;
let cancelPrefetch: (()=>void) | null = null;
let prefetchTimer = 0;
let simulationEpoch = 0;
const simulationCache = new Map<string, Simulation>();
let panelAthlete: string | null = null;
let view: { game: SlateGame; rates: RateGame; result: Simulation } | null = null;
let sideSorts: SideSorts = DEFAULT_SIDE_SORTS;
let panelTab: PanelTab = 'forecast';
let propForm: PropFormState = { ...DEFAULT_PROP_FORM };
let lineupEdits: Record<string, LineupOverrides> = {};
let lineupEvent: string | null = null;
let lineupOrigin: 'slate' | 'projections' = 'slate';
let projectionQuery = '';
let projectionEvent: string | null = null;
let projectionAthlete: string | null = null;
let projectionHistorySplit: HistorySplit = 'all';
let projectionBoardSort: BoardSort = 'projection';
/** The board covers every game still to play until a game is picked. */
let projectionScope: BoardScope = 'all';
/** The every-game board shows its first cards until the viewer asks for the rest. */
const BOARD_LIMIT = 40;
let projectionBoardExpanded = false;
/** Players or Defense. */
let projectionMode: ProjectionMode = 'players';
let dvpFilter: DvpFilter = 'all';
let dvpFocus: DvpFocus | null = null;
let dvpSort: DefenseSlot = 'all';
let projectionSelectedBar: number | null = null;
let projectionSupportMode: SupportMode = 'avg';
let projectionTeammate: string | null = null;
let projectionDefenseSlot: DefenseSlot | null = null;
let projectionAutoLine = false;
/** True while the price boxes hold the posted price rather than something the viewer typed. */
let projectionAutoPrice = false;
/** Published lines, leans and record. Optional: the page works without it. */
let picks: PicksFile | null = null;
let bookLines: Map<string, BookLine> = new Map();
let propCalibration: { table: Map<PropCalibrationGroup, PropCalibrationCard>; artifacts: PropCalibrationArtifact[] } | null = null;
/** Leans compared in this browser, per cached simulation. Reset whenever the posted lines are reloaded. */
let localLeans = new WeakMap<Simulation, Lean[]>();
/** Games whose 10,000 draws were published with this card, so they are fetched instead of simulated. */
let publishedEvents = new Set<string>();
/** The posted NBA bets of the day and their record. Optional: the page works without it. */
let daily: DailyFile | null = null;
const publishedInFlight = new Map<string, Promise<Simulation | null>>();
let prefetchingPublished = false;
/** Set only while this game's worker is drawing. A cache hit never sets it. */
let drawingEvent: string | null = null;
let drawingProgress = 0;
let sport: Sport = 'nba';
let feedToken = 0;
/** The Games/Projections tab for a feed sport (NFL, NHL); reset to Games on a sport switch. NBA uses the URL hash. */
let feedTab: 'games' | 'projections' = 'games';
/** A page laid over the desk, Picks or Search. Declared up here because the first sport switch marks the tabs. */
let overlay: 'picks' | 'search' | null = null;
/** The NBA games list's status filter, kept across repaints. */
let slateFilter: SlateFilter = 'all';
let picksLeague: PicksLeague = 'all';
/** Feed sports whose desk shows the Games/Projections tabs. */
const FEED_PROJECTION_SPORTS: ReadonlySet<Sport> = new Set<Sport>(['nfl', 'nhl', 'esports']);
let espDoc: EsportsDocument | null = null;
let espTitle: EsportsGame['title'] | null = null;
let espBoard: EsportsBoardState = initialEsportsBoard();
let espView: { game: EsportsGame; sim: SimMatch } | null = null;
const espBoxes = new Map<string, SimMatch>();
let espRunning = false;
let nhlSlate: NhlFeedSlate | null = null;
let nhlProps: NhlPropsState = initialNhlPropsState();
/** The NFL file on screen, and each game it has played on this page, by file and game. */
let nflSlate: FeedSlate | null = null;
/** The NHL or college basketball games the open league's bets panel reads. */
let leagueGames: { sport: 'nhl' | 'cbb'; games: LeagueGame[] } | null = null;
const nflBoxes = new Map<string, NflBoxResult>();
let nflRunning = false;
/** The NFL box score on screen, and the player whose sheet is open beside it. */
let nflView: { game: FeedGame; box: NflBoxResult } | null = null;
let nflPanelPlayer: string | null = null;
let nflPanelTab: NflPanelTab = 'forecast';
let nflForm: NflPropForm | null = null;
let nflProj = initialNflProjectionState();
let nflDrawTimer: ReturnType<typeof setTimeout> | null = null;
/** Each NHL game played on this page, and the box score and player sheet open. */
const nhlBoxes = new Map<string, NhlBoxResult>();
let nhlRunning = false;
let nhlView: { game: NhlFeedGame; box: NhlBoxResult } | null = null;
let nhlPanelPlayer: string | null = null;
let nhlPanelTab: NhlPanelTab = 'forecast';
let nhlForm: NhlPropForm | null = null;
/** The loaded college basketball slate, each game played on this page, and the box score and player sheet open. */
let cbbSlate: CbbSlate | null = null;
const cbbBoxes = new Map<string, CbbBoxResult>();
let cbbRunning = false;
let cbbView: { card: CbbCard; box: CbbBoxResult } | null = null;
let cbbPanelPlayer: string | null = null;
let cbbPanelTab: CbbPanelTab = 'forecast';
let cbbForm: CbbPropForm | null = null;
let nbaFailed = false;

function storedLineups(): string | null {
  try {
    return localStorage.getItem(LINEUP_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveLineups(): void {
  try {
    localStorage.setItem(LINEUP_STORAGE_KEY, JSON.stringify(lineupEdits));
  } catch {
    // Calls still apply for this visit when storage is blocked.
  }
}

function editsFor(eventId: string): LineupOverrides {
  const base = rateGame(eventId);
  return base ? cleanOverrides(base, lineupEdits[eventId]) : {};
}

function setEdits(eventId: string, overrides: LineupOverrides): void {
  if (Object.keys(overrides).length) lineupEdits = { ...lineupEdits, [eventId]: overrides };
  else {
    const { [eventId]: _cleared, ...rest } = lineupEdits;
    lineupEdits = rest;
  }
  saveLineups();
}

function editCounts(): Record<string, number> {
  return Object.fromEntries(Object.keys(lineupEdits).map((id) => [id, Object.keys(editsFor(id)).length]));
}

function relativeAge(iso: string | null | undefined, now: Date): string | null {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((now.getTime() - at) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr ${minutes % 60} min ago`;
}

function paintFreshness(): void {
  const pill = document.querySelector<HTMLElement>('[data-fresh]');
  if (!pill) return;
  if (currentSport() !== 'nba') {
    pill.hidden = true;
    return;
  }
  if (!slate || !card) return;
  const now = new Date();
  const checked = healthyCheck(health, card, now.getTime()) ?? card.generated_at;
  const age = relativeAge(checked, now);
  if (!age) {
    pill.hidden = true;
    return;
  }
  const stale = freshnessIssue(slate, card, now, health) !== null;
  pill.hidden = false;
  pill.dataset.state = stale ? 'stale' : 'fresh';
  const full = stale ? `Out of date · updated ${age}` : `Updated ${age}`;
  // On a phone the pill is short so the header stays one row; the dot's color and the title carry the rest.
  pill.textContent = window.matchMedia('(max-width: 560px)').matches ? (stale ? `Old · ${age}` : age) : full;
  pill.title = full;
}

/** The detail opens above the board and the board sits below the leans, so bring the one just opened into view. */
function reveal(selector: string): void {
  const target = projectionsRoot?.querySelector<HTMLElement>(selector);
  if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start', behavior: 'auto' });
}

function rateGame(eventId: string): RateGame | null {
  return card?.games.find((game) => game.event_id === eventId) ?? null;
}

function gamesFrame(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-region="games"]');
}

function generationKey(): string {
  return `${card?.input_hash ?? card?.generated_at}:${card?.model_hash ?? card?.model_version ?? 'legacy'}`;
}

function simulationKey(eventId: string, overrides: LineupOverrides): string {
  return `${eventId}:${generationKey()}:${overridesKey(overrides)}`;
}

function storeCachedSimulation(key: string, result: Simulation): void {
  simulationCache.delete(key);
  simulationCache.set(key, result);
  while (simulationCache.size > MEMORY_CACHE_LIMIT) {
    simulationCache.delete(simulationCache.keys().next().value!);
  }
  // A published game is a small file to fetch again. Storing it would only copy its arrays into the browser's database.
  if (card && !result.published) void persistSimulationEntry(key, generationKey(), result);
}

async function getData(name: string): Promise<string | null> {
  const response = await fetch(`${DATA_BASE}${name}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  return response.ok ? response.text() : null;
}

function publishedExpectation(eventId: string): PublishedExpectation | null {
  if (!card) return null;
  return {
    event_id: eventId,
    generated_at: card.generated_at,
    input_hash: card.input_hash ?? null,
    model_hash: card.model_hash ?? null,
    seed: gameSeed(card.games.find((g) => g.event_id === eventId) ?? { event_id: eventId }, card.generated_at),
    iterations: ITERATIONS,
  };
}

async function loadPublishedIndex(): Promise<void> {
  publishedEvents = new Set();
  publishedInFlight.clear();
  const expected = publishedExpectation('0');
  if (!expected) return;
  const { event_id: _event, seed: _seed, ...rest } = expected;
  void _event;
  void _seed;
  publishedEvents = await fetchPublishedIndex(getData, rest);
}

/**
 * The game's 10,000 draws as published with this card, or null to draw them here. A viewer's lineup calls change the
 * game, so a called game is always drawn here.
 */
function publishedSimulation(eventId: string): Promise<Simulation | null> {
  const expected = publishedExpectation(eventId);
  if (!expected || !publishedEvents.has(eventId) || Object.keys(editsFor(eventId)).length) return Promise.resolve(null);
  let pending = publishedInFlight.get(eventId);
  if (!pending) {
    pending = fetchPublishedSimulation(getData, expected).then((result) => {
      publishedInFlight.delete(eventId);
      // A file that could not be read is not asked for again; the game is drawn here.
      if (!result) publishedEvents.delete(eventId);
      return result;
    });
    publishedInFlight.set(eventId, pending);
  }
  return pending;
}

function cachedSimulation(eventId: string): Simulation | null {
  if (!card) return null;
  return simulationCache.get(simulationKey(eventId, editsFor(eventId))) ?? null;
}

function cachedSimulations(): Map<string, Simulation> {
  const ready = new Map<string, Simulation>();
  if (!slate || !card) return ready;
  for (const g of slate.games) {
    const result = cachedSimulation(g.event_id);
    if (result) ready.set(g.event_id, result);
  }
  return ready;
}

function readyEventIdSet(): Set<string> {
  const ready = new Set<string>();
  if (!slate || !card) return ready;
  for (const g of slate.games) {
    if (cachedSimulation(g.event_id)) ready.add(g.event_id);
  }
  return ready;
}

function unmountProjections(): void {
  if (projectionsFrame) projectionsFrame.hidden = true;
  projectionsRoot?.replaceChildren();
}

function unmountSheet(): void {
  panelAthlete = null;
  panelBody?.replaceChildren();
  desk?.classList.remove('panel-open');
  if (playerFrame) playerFrame.hidden = true;
}

/** Score, empty, error, loading, and lineups stay on the Games tab. */
function deskTabName(): 'games' | 'projections' {
  if (currentSport() !== 'nba') return feedTab;
  return desk?.dataset.mode === 'projections' ? 'projections' : 'games';
}

function paintDailyPanel(): void {
  const root = document.getElementById('daily-panel');
  if (!root || !slate || !card || currentSport() !== 'nba' || !['games', 'empty', 'projections'].includes(desk?.dataset.mode ?? '')) return;
  const now = new Date();
  // Games carries the team bets of the day; Projections carries the player props.
  const state = dailyPanelState(daily, slate, picks, now, desk?.dataset.mode === 'projections' ? 'prop' : 'spread');
  root.innerHTML = renderDailyPanel(state);
}

/** The NFL team bets of the day sit above the NFL games, inside the games frame, so the box score hides them. */
function nflDailyMarkup(feed: FeedSlate, now: Date): string {
  return renderDailyPanel(nflDailyPanelState(daily, [...feed.games, ...feed.later], now));
}

function paintNflDailyPanel(): void {
  const root = document.getElementById('nfl-daily-panel');
  if (!root || !nflSlate || currentSport() !== 'nfl') return;
  root.innerHTML = nflDailyMarkup(nflSlate, new Date());
}

/** NHL Games carries the team bets (puck lines), NHL Projections the player props; college basketball has the team bets. */
function leagueCategory(league: 'nhl' | 'cbb'): 'nhl_spread' | 'cbb_spread' | 'nhl_prop' {
  return league === 'cbb' ? 'cbb_spread' : feedTab === 'projections' ? 'nhl_prop' : 'nhl_spread';
}

/** The NHL and college basketball bets of the day sit above the league's games or projections. */
function leagueDailyMarkup(league: 'nhl' | 'cbb', games: LeagueGame[], now: Date): string {
  leagueGames = { sport: league, games };
  return `<div id="league-daily-panel">${renderDailyPanel(leagueDailyPanelState(daily, leagueCategory(league), games, now))}</div>`;
}

function paintLeagueDailyPanel(): void {
  const root = document.getElementById('league-daily-panel');
  if (!root || !leagueGames || currentSport() !== leagueGames.sport) return;
  root.innerHTML = renderDailyPanel(leagueDailyPanelState(daily, leagueCategory(leagueGames.sport), leagueGames.games, new Date()));
}

function markDeskTabs(): void {
  paintDailyPanel();
  const selected = overlay ?? deskTabName();
  document.querySelectorAll<HTMLButtonElement>('[data-desk-tab], [data-nav]').forEach((button) => {
    const id = button.dataset.deskTab ?? button.dataset.nav;
    button.setAttribute('aria-selected', id === selected ? 'true' : 'false');
  });
  paintPicksCount();
}

/** Open picks across every league, on the Picks tab. */
function paintPicksCount(): void {
  const badge = document.querySelector<HTMLElement>('[data-picks-count]');
  if (!badge) return;
  const count = openPickCount(daily, new Date());
  badge.hidden = count === 0;
  badge.textContent = count ? String(count) : '';
  badge.title = count ? `${count} open pick${count === 1 ? '' : 's'}` : '';
}

/** College basketball has no Projections tab; every other sport does. */
function setProjectionsTab(on: boolean): void {
  const button = document.querySelector<HTMLElement>('[data-desk-tab="projections"]');
  if (button) button.hidden = !on;
}

/** Projected score and win chance on each NBA game card, from the draws published with the card. */
function paintCardForecasts(): void {
  if (!slateRoot || !slate || currentSport() !== 'nba') return;
  for (const game of slate.games) {
    const slot = slateRoot.querySelector<HTMLElement>(`[data-card-forecast="${CSS.escape(game.event_id)}"]`);
    if (!slot) continue;
    const cached = cachedSimulation(game.event_id);
    if (cached) {
      slot.innerHTML = cardForecast(game, cached);
      continue;
    }
    if (!publishedEvents.has(game.event_id)) continue;
    const key = simulationKey(game.event_id, editsFor(game.event_id));
    void publishedSimulation(game.event_id).then((result) => {
      if (!result || !card || key !== simulationKey(game.event_id, editsFor(game.event_id))) return;
      if (!cachedSimulation(game.event_id)) storeCachedSimulation(key, result);
      const live = slateRoot.querySelector<HTMLElement>(`[data-card-forecast="${CSS.escape(game.event_id)}"]`);
      if (live) live.innerHTML = cardForecast(game, result);
    });
  }
}

function projectionView(): ProjectionView | null {
  if (!slate || !card) return null;
  const form = propForm.market === 'dd' || propForm.market === 'td' ? { ...propForm, line: '0.5' } : propForm;
  return {
    slate,
    card,
    now: new Date(),
    query: projectionQuery,
    eventId: projectionEvent,
    athleteId: projectionAthlete,
    form,
    simulation: projectionEvent ? cachedSimulation(projectionEvent) : null,
    drawing: projectionEvent !== null && drawingEvent === projectionEvent && !cachedSimulation(projectionEvent),
    drawProgress: drawingProgress,
    readyEventIds: readyEventIdSet(),
    overrides: projectionEvent ? editsFor(projectionEvent) : {},
    historySplit: projectionHistorySplit,
    boardSort: projectionBoardSort,
    selectedGameIndex: projectionSelectedBar,
    supportMode: projectionSupportMode,
    selectedTeammateId: projectionTeammate,
    defenseSlot: projectionDefenseSlot,
    lines: bookLines,
    ...slateLeans(),
    record: picks?.record ?? null,
    book: picks?.book ?? null,
    calibrationForGame: panelCalibration,
    scope: projectionScope === 'game' && projectionEvent ? 'game' : 'all',
    simulations: cachedSimulations(),
    boardLimit: projectionBoardExpanded ? null : BOARD_LIMIT,
    mode: projectionMode,
    dvpFilter,
    dvpFocus,
    dvpSort,
  };
}

/** Repaints only the board, as a game's draws arrive or the line changes, so the rest of the page keeps its place. */
function paintBoardCards(): void {
  const board = projectionsRoot?.querySelector<HTMLElement>('[data-projection-board]');
  if (!board) return;
  const viewModel = projectionView();
  if (viewModel) board.innerHTML = boardInnerHtml(viewModel);
}

function panelCalibration(game: SlateGame | null, rate: RateGame | null): PropPanelCalibration | null {
  if (!game || !rate) return null;
  return gamePanelCalibration(game, rate, card?.model_version ?? null, propCalibration, new Date());
}

function postedLine(eventId: string | null, athleteId: string | null, market: PropFormState['market']): BookLine | null {
  return bookLineFor(bookLines, eventId, athleteId, market);
}

/**
 * Leans for games that have not started. A game simulated in this browser is compared here, so a lineup call shows
 * up in its leans. Any other game uses the leans published with the same card. A game with neither is still waiting.
 */
function slateLeans(): { leans: Lean[]; leansWaiting: number } {
  const leans: Lean[] = [];
  let leansWaiting = 0;
  if (!slate || !card) return { leans, leansWaiting };
  const published = picks !== null && picks.generated_at === card.generated_at && picks.model_hash === (card.model_hash ?? null);
  for (const eventId of openLeanEvents(slate, bookLines, new Date())) {
    const game = slate.games.find((item) => item.event_id === eventId);
    const base = rateGame(eventId);
    if (!game || game.completed || !base || base.simulation_error || base.frozen_at || base.rebuilt) continue;
    const overrides = editsFor(eventId);
    const simulation = cachedSimulation(eventId);
    if (simulation) {
      let mine = localLeans.get(simulation);
      if (!mine) {
        const panel = panelCalibration(game, base);
        mine = gameLeans(game, applyLineupOverrides(base, overrides), simulation.playerDraws, bookLines, panel?.table, panel?.modelVersion).filter(
          (lean) => lean.claimed >= LEAN_BUCKETS[1] && lean.play >= MIN_PLAY_SHARE,
        );
        localLeans.set(simulation, mine);
      }
      leans.push(...mine);
    } else if (published && Object.keys(overrides).length === 0) {
      for (const lean of picks!.leans) if (lean.event_id === eventId) leans.push(lean);
    } else leansWaiting += 1;
  }
  return { leans, leansWaiting };
}

function paintModelSides(): void {
  const el = projectionsRoot?.querySelector<HTMLElement>('[data-model-sides]');
  if (!el || !slate || !card) return;
  const open = el.querySelectorAll<HTMLDetailsElement>('details[open]');
  const keep = new Set(Array.from(open, (item) => item.className));
  el.innerHTML = leanPanelHtml({
    slate,
    now: new Date(),
    lines: bookLines,
    ...slateLeans(),
    record: picks?.record ?? null,
    book: picks?.book ?? null,
    calibration: { artifacts: propCalibration?.artifacts ?? [], family: card.model_version ?? null },
  });
  for (const details of el.querySelectorAll<HTMLDetailsElement>('details')) if (keep.has(details.className)) details.open = true;
}

/** Fills the line, and the price when one is posted, for the player and stat now in view. */
function applyDefaultLine(market: PropFormState['market'], sample: Parameters<typeof defaultMarketLine>[1], eventId: string | null, athleteId: string | null): void {
  const posted = postedLine(eventId, athleteId, market);
  const auto = defaultMarketLine(market, sample, card?.projection_context, athleteId, posted);
  projectionAutoLine = sample === null && auto !== null && !posted;
  // A line carried over from the last player or stat would grade this one at someone else's number.
  const line = auto !== null ? String(auto) : market === 'dd' || market === 'td' ? '0.5' : '';
  if (posted) {
    const over = propForm.side !== 'under';
    propForm = { ...propForm, market, line, style: 'american', odds: String(over ? posted.over_odds : posted.under_odds), opposite: String(over ? posted.under_odds : posted.over_odds) };
    projectionAutoPrice = true;
  } else {
    propForm = projectionAutoPrice ? { ...propForm, market, line, odds: '', opposite: '' } : { ...propForm, market, line };
    projectionAutoPrice = false;
  }
}

function lockMilestoneLine(): void {
  if (propForm.market !== 'dd' && propForm.market !== 'td') return;
  propForm = { ...propForm, line: '0.5' };
  const line = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-line]');
  if (line) {
    line.value = '0.5';
    line.readOnly = true;
  }
}

function projectionCaret(): { selector: string; start: number | null; end: number | null } | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement) || !projectionsRoot?.contains(active)) return null;
  const selector = active.matches('[data-prop-line]')
    ? '[data-prop-line]'
    : active.matches('[data-prop-odds]')
      ? '[data-prop-odds]'
      : active.matches('[data-prop-opposite]')
        ? '[data-prop-opposite]'
        : null;
  if (!selector) return null;
  return { selector, start: active.selectionStart, end: active.selectionEnd };
}

function restoreProjectionCaret(caret: { selector: string; start: number | null; end: number | null } | null): void {
  if (!caret || !projectionsRoot) return;
  const input = projectionsRoot.querySelector<HTMLInputElement>(caret.selector);
  if (!input) return;
  input.focus();
  const start = caret.start ?? input.value.length;
  const end = caret.end ?? start;
  try {
    input.setSelectionRange(start, end);
  } catch {
    // Some input modes reject a selection range. Focus still lands in the field.
  }
}

function paintProjection(): void {
  const viewModel = projectionView();
  if (!projectionsRoot || !viewModel) return;
  const caret = projectionCaret();
  const keep = new Set(Array.from(projectionsRoot.querySelectorAll<HTMLDetailsElement>('[data-model-sides] details[open]'), (item) => item.className));
  projectionsRoot.innerHTML = renderProjections(viewModel);
  for (const details of projectionsRoot.querySelectorAll<HTMLDetailsElement>('[data-model-sides] details')) if (keep.has(details.className)) details.open = true;
  lockMilestoneLine();
  restoreProjectionCaret(caret);
  applyHiddenSections(projectionsRoot);
}

function paintProjectionFigures(): void {
  if (!projectionsRoot || !slate || !card || !projectionEvent) return;
  const rate = rateGame(projectionEvent);
  const game = slate.games.find((item) => item.event_id === projectionEvent) ?? null;
  const simulation = cachedSimulation(projectionEvent);
  const sample = projectionAthlete ? simulation?.playerDraws.get(projectionAthlete) ?? null : null;
  const form = propForm.market === 'dd' || propForm.market === 'td' ? { ...propForm, line: '0.5' } : propForm;
  const chances = projectionsRoot.querySelector<HTMLElement>('[data-model-chances]');
  if (chances) chances.innerHTML = modelChanceHtml(sample, form.market, form.line);
  const chart = projectionsRoot.querySelector<HTMLElement>('[data-projection-chart]');
  if (chart) chart.innerHTML = projectionChartHtml(sample, form.market, form.line);
  paintBoardCards();
  const postedEl = projectionsRoot.querySelector<HTMLElement>('[data-posted]');
  if (postedEl) postedEl.innerHTML = postedLineHtml(postedLine(projectionEvent, projectionAthlete, form.market), form);
  const measuredEl = projectionsRoot.querySelector<HTMLElement>('[data-measured]');
  if (measuredEl) measuredEl.innerHTML = measuredNoteHtml(sample, form, picks?.record ?? null, panelCalibration(game, rate));
  const player = projectionAthlete ? rate?.players.find((item) => item.athlete_id === projectionAthlete) ?? null : null;
  const results = projectionsRoot.querySelector<HTMLElement>('[data-prop-results]');
  if (results && simulation && projectionAthlete) {
    const open = results.querySelector('details.prop-advanced');
    const keepOpen = open instanceof HTMLDetailsElement && open.open;
    results.innerHTML = renderPropResults(simulation, projectionAthlete, form, player, picks?.record ?? null, panelCalibration(game, rate));
    const details = results.querySelector('details.prop-advanced');
    if (keepOpen && details instanceof HTMLDetailsElement) details.open = true;
  }
  const context = card.projection_context;
  if (context && player && game) {
    const allRows = unpackPlayerGames(context.players[player.athlete_id]?.games);
    const filtered =
      projectionHistorySplit === 'home'
        ? allRows.filter((r) => r.home)
        : projectionHistorySplit === 'away'
          ? allRows.filter((r) => !r.home)
          : allRows;
    const teamSide = player.team_id === game.away.team_id ? game.away : game.home;
    const oppSide = player.team_id === game.away.team_id ? game.home : game.away;
    const teamAbbr = teamSide.abbreviation.trim() || teamSide.name.trim() || 'Team';
    const summaryEl = projectionsRoot.querySelector<HTMLElement>('[data-history-summary]');
    if (summaryEl) summaryEl.innerHTML = historySummaryHtml(filtered, allRows, form, context.active_season);
    const histChartEl = projectionsRoot.querySelector<HTMLElement>('[data-history-chart]');
    if (histChartEl) histChartEl.innerHTML = historyChartBlockHtml(filtered, form, projectionSelectedBar, teamAbbr, slate, context);
    const windowsEl = projectionsRoot.querySelector<HTMLElement>('[data-history-windows]');
    if (windowsEl) windowsEl.innerHTML = historyWindowsHtml(filtered, form, context.active_season, oppSide.team_id, allRows);
    const logBody = projectionsRoot.querySelector<HTMLElement>('[data-gamelog-body]');
    if (logBody) logBody.innerHTML = gameLogRowsHtml(filtered, form, slate, context);
  }
}

function paintProjectionProgress(progress: number): void {
  drawingProgress = Math.min(1, Math.max(0, progress));
  if (desk?.dataset.mode !== 'projections' || !projectionsRoot) return;
  const pct = Math.round(drawingProgress * 100);
  const fill = projectionsRoot.querySelector<HTMLElement>('[data-projection-progress]');
  if (fill) fill.style.width = `${pct}%`;
  const text = projectionsRoot.querySelector<HTMLElement>('[data-projection-pct]');
  if (text) text.textContent = `${pct}%`;
  const bar = fill?.closest('[role="progressbar"]');
  if (bar) bar.setAttribute('aria-valuenow', String(pct));
}

function stopPrefetch(): void {
  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = 0;
  }
  cancelPrefetch?.();
}

/** What the page does when a game's draws arrive in the background, whether fetched or simulated. */
function prefetched(eventId: string, key: string, result: Simulation): void {
  storeCachedSimulation(key, result);
  if (desk?.dataset.mode !== 'projections') return;
  if (projectionEvent === eventId) {
    if (projectionAthlete && (propForm.line.trim() === '' || projectionAutoLine)) {
      applyDefaultLine(propForm.market, result.playerDraws.get(projectionAthlete) ?? null, projectionEvent, projectionAthlete);
      projectionAutoLine = false;
    }
    paintProjection();
  } else {
    const btn = projectionsRoot?.querySelector<HTMLElement>(`button[data-projection-game="${CSS.escape(eventId)}"] .game-row-head`);
    if (btn && !btn.querySelector('.ready-dot')) {
      btn.insertAdjacentHTML('beforeend', '<span class="ready-dot" title="10,000 simulations cached" aria-label="Simulated">✓</span>');
    }
    paintModelSides();
    if (projectionScope === 'all') paintBoardCards();
  }
  scheduleNextPrefetch();
}

function scheduleNextPrefetch(): void {
  if (prefetchTimer || prefetchWorker || prefetchingPublished || running || desk?.dataset.mode !== 'projections') return;
  // A browser without IndexedDB still fills the board: published games are small downloads and draws stay in memory.
  // Waiting for a database it cannot open left every projection blank.
  if (!slate || !card || freshnessIssue(slate, card, new Date(), health)) return;
  const candidates = [...slate.games].sort((a, b) => {
    const aPriority = a.event_id === projectionEvent ? 0 : a.completed ? 2 : 1;
    const bPriority = b.event_id === projectionEvent ? 0 : b.completed ? 2 : 1;
    return aPriority - bPriority || a.start_time.localeCompare(b.start_time);
  });
  const nextGame = candidates.find((g) => {
    const base = rateGame(g.event_id);
    return Boolean(base && !base.simulation_error && !cachedSimulation(g.event_id));
  });
  if (!nextGame) return;
  prefetchTimer = window.setTimeout(() => {
    prefetchTimer = 0;
    if (running || prefetchWorker || desk?.dataset.mode !== 'projections' || !slate || !card) return;
    if (cachedSimulation(nextGame.event_id)) {
      scheduleNextPrefetch();
      return;
    }
    const base = rateGame(nextGame.event_id);
    if (!base || base.simulation_error) return;
    const overrides = editsFor(nextGame.event_id);
    const rates = applyLineupOverrides(base, overrides);
    const key = simulationKey(nextGame.event_id, overrides);
    if (publishedEvents.has(nextGame.event_id) && !Object.keys(overrides).length) {
      prefetchingPublished = true;
      void publishedSimulation(nextGame.event_id).then((result) => {
        prefetchingPublished = false;
        if (result && !cachedSimulation(nextGame.event_id)) prefetched(nextGame.event_id, key, result);
        else scheduleNextPrefetch();
      });
      return;
    }
    const worker = new Worker(new URL('./simulation-worker.ts', import.meta.url), { type: 'module' });
    prefetchWorker = worker;
    const finish = () => {
      worker.terminate();
      if (prefetchWorker === worker) prefetchWorker = null;
      cancelPrefetch = null;
    };
    cancelPrefetch = finish;
    worker.onmessage = (event: MessageEvent<{ result?: Simulation; error?: string; progress?: number }>) => {
      if (event.data.progress !== undefined) return;
      finish();
      if (event.data.result) prefetched(nextGame.event_id, key, event.data.result);
    };
    worker.onerror = () => finish();
    worker.postMessage({ game: rates, seed: gameSeed(rates, card.generated_at), iterations: ITERATIONS });
  }, 180);
}

function leaveSimulation(): void {
  // Published downloads can still finish after the viewer leaves, even if no worker was started.
  simulationEpoch += 1;
  cancelRun?.();
  running = false;
  drawingEvent = null;
  drawingProgress = 0;
  desk?.setAttribute('aria-busy', 'false');
}

function showProjections(): void {
  if (currentSport() !== 'nba') return;
  if (!slate || !card || !desk || !projectionsRoot) return;
  // A stale card is not drawn anywhere on the page. Games says so and offers a retry; the board only said its games were
  // still loading, and stayed blank.
  if (freshnessIssue(slate, card, new Date(), health)) {
    showSlate();
    return;
  }
  const entering = desk.dataset.mode !== 'projections';
  if (entering) leaveSimulation();
  unmountSheet();
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = true;
  if (entering) {
    lineupEvent = null;
    boxRoot?.replaceChildren();
  }
  if (projectionsFrame) projectionsFrame.hidden = false;
  desk.dataset.mode = 'projections';
  paintProjection();
  markDeskTabs();
  scheduleNextPrefetch();
}

function showSlate(): void {
  if (currentSport() !== 'nba') return;
  if (!slateRoot || !slate || !card) return;
  stopPrefetch();
  leaveSimulation();
  view = null;
  panelAthlete = null;
  boxRoot?.replaceChildren();
  panelBody?.replaceChildren();
  desk?.classList.remove('panel-open');
  const games = gamesFrame();
  if (games) games.hidden = false;
  if (stageFrame) stageFrame.hidden = true;
  if (playerFrame) playerFrame.hidden = true;
  if (desk) {
    const unbuilt = slate.generated_at === null || slate.games.length === 0;
    desk.dataset.mode = unbuilt ? 'empty' : 'games';
  }
  lineupEvent = null;
  unmountProjections();
  try {
    if (location.hash === '#projections' || location.hash === '#board') location.hash = '';
  } catch {
    // Hosts without a location object keep the surface change.
  }
  const now = new Date();
  slateRoot.innerHTML = renderSlate(slate, card, now, health, editCounts(), { filter: slateFilter, pickEvents: pickedEvents(daily, now) });
  slateRoot.dataset.filter = slateFilter;
  paintFreshness();
  markDeskTabs();
  paintCardForecasts();
}

function paintScore(example = 0): void {
  if (!boxRoot || !view) return;
  const scrollY = window.scrollY;
  const base = rateGame(view.game.event_id);
  const note = base ? summarizeOverrides(base, editsFor(view.game.event_id)) : undefined;
  boxRoot.innerHTML = renderBoxScore(view.game, view.rates, view.result, new Date(), sideSorts, note, example);
  applyHiddenSections(boxRoot);
  window.scrollTo(0, scrollY);
}

function showScore(): void {
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = false;
  if (playerFrame) playerFrame.hidden = true;
  desk?.classList.remove('panel-open');
  unmountProjections();
  if (desk) desk.dataset.mode = 'score';
  markDeskTabs();
}

function syncPanel(): void {
  if (desk?.dataset.mode === 'projections') return;
  if (!desk || !panelBody || !view) return;
  if (panelAthlete === null) {
    desk.classList.remove('panel-open');
    if (playerFrame) playerFrame.hidden = true;
    panelBody.replaceChildren();
    return;
  }
  if (playerFrame) playerFrame.hidden = false;
  desk.classList.add('panel-open');
  panelBody.innerHTML = renderPlayerPanel(
    view.game,
    view.rates,
    view.result,
    panelAthlete,
    panelTab,
    propForm,
    picks?.record ?? null,
    panelCalibration(view.game, view.rates),
  );
  applyHiddenSections(panelBody);
}

const CLOCK_RADIUS = 64;
const CLOCK_ARC = 2 * Math.PI * CLOCK_RADIUS;

function clockTicks(): string {
  return Array.from({ length: 12 }, (_, index) => {
    const major = index % 3 === 0;
    const angle = (index / 12) * Math.PI * 2 - Math.PI / 2;
    const inner = major ? 74 : 82;
    const outer = 92;
    const point = (radius: number) => `${(100 + Math.cos(angle) * radius).toFixed(2)},${(100 + Math.sin(angle) * radius).toFixed(2)}`;
    const [x1, y1] = point(inner).split(',');
    const [x2, y2] = point(outer).split(',');
    return `<line class="${major ? 'major' : ''}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
  }).join('');
}

function paintSimClock(screen: HTMLElement, progress: number): void {
  const clamped = Math.min(1, Math.max(0, progress));
  const arc = screen.querySelector<SVGCircleElement>('.sim-arc');
  if (arc) {
    arc.style.strokeDasharray = String(CLOCK_ARC);
    arc.style.strokeDashoffset = String(CLOCK_ARC * (1 - clamped));
    arc.style.opacity = clamped <= 0 ? '0' : '1';
  }
  const hand = screen.querySelector<SVGGElement>('.sim-hand');
  if (hand) hand.setAttribute('transform', `rotate(${(clamped * 360).toFixed(2)} 100 100)`);
  screen.querySelector('[role="progressbar"]')?.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
}

function openSimClock(game: { away: { abbreviation: string; name: string }; home: { abbreviation: string; name: string } }): HTMLElement {
  const away = game.away.abbreviation.trim() || game.away.name.trim();
  const home = game.home.abbreviation.trim() || game.home.name.trim();
  const title = `Away ${away} at Home ${home}`;
  const screen = document.createElement('div');
  screen.className = 'sim-screen';
  screen.setAttribute('role', 'dialog');
  screen.setAttribute('aria-modal', 'true');
  screen.setAttribute('aria-labelledby', 'sim-clock-title');
  screen.innerHTML = `<div class="sim-clock" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="${escapeHtml(title)}"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="sim-face" cx="100" cy="100" r="96"></circle><g class="sim-ticks">${clockTicks()}</g><circle class="sim-track" cx="100" cy="100" r="${CLOCK_RADIUS}"></circle><circle class="sim-arc" cx="100" cy="100" r="${CLOCK_RADIUS}" transform="rotate(-90 100 100)"></circle><g class="sim-hand" transform="rotate(0 100 100)"><line class="sim-hand-tail" x1="100" y1="100" x2="100" y2="118"></line><line class="sim-hand-arm" x1="100" y1="100" x2="100" y2="40"></line><circle class="sim-hub" cx="100" cy="100" r="5"></circle></g></svg></div><p id="sim-clock-title" class="sim-clock-title">${escapeHtml(title)}</p><p class="sim-clock-note">Simulating</p><button type="button" class="ghost" data-cancel>Cancel</button>`;
  screen.addEventListener('click', (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-cancel]')) cancelRun?.();
  });
  document.body.append(screen);
  document.body.classList.add('sim-open');
  paintSimClock(screen, 0);
  screen.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
  return screen;
}

function closeSimClock(screen: HTMLElement | null): void {
  screen?.remove();
  if (!document.querySelector('.sim-screen')) document.body.classList.remove('sim-open');
}

function drawSimulation(
  rates: RateGame,
  screen: HTMLElement | null,
  epoch: number,
  onProgress?: (progress: number) => void,
): Promise<Simulation> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let worker: Worker | null = null;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const succeed = (result: Simulation) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const finish = () => {
      worker?.terminate();
      if (cancelRun === cancel) cancelRun = null;
    };
    const cancel = () => {
      finish();
      fail(new Error('Simulation cancelled'));
    };
    cancelRun = cancel;
    setTimeout(() => {
      if (settled || epoch !== simulationEpoch) {
        finish();
        fail(new Error('Simulation cancelled'));
        return;
      }
      worker = new Worker(new URL('./simulation-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<{ result?: Simulation; error?: string; progress?: number }>) => {
        if (epoch !== simulationEpoch) {
          finish();
          fail(new Error('Simulation cancelled'));
          return;
        }
        if (event.data.progress !== undefined) {
          if (screen) paintSimClock(screen, event.data.progress);
          onProgress?.(event.data.progress);
          return;
        }
        finish();
        if (event.data.result) succeed(event.data.result);
        else fail(new Error(event.data.error ?? 'Simulation failed'));
      };
      worker.onerror = () => {
        finish();
        fail(new Error('Simulation worker failed'));
      };
      worker.postMessage({ game: rates, seed: gameSeed(rates, card!.generated_at), iterations: ITERATIONS });
    }, 0);
  });
}

async function runSimulation(
  eventId: string,
  options: { modalClock?: boolean } = {},
): Promise<Simulation | null> {
  if (!eventId || !slate || !card) return null;
  if (freshnessIssue(slate, card, new Date(), health)) {
    showSlate();
    return null;
  }
  const game = slate.games.find((item) => item.event_id === eventId);
  const base = rateGame(eventId);
  if (!game || !base) return null;
  if (running) {
    if (options.modalClock !== false || !cancelRun) return null;
    leaveSimulation();
  }
  const epoch = ++simulationEpoch;
  const overrides = editsFor(eventId);
  const rates = applyLineupOverrides(base, overrides);
  const key = simulationKey(eventId, overrides);
  const cached = simulationCache.get(key);
  if (cached) {
    if (drawingEvent === eventId) {
      drawingEvent = null;
      drawingProgress = 0;
    }
    storeCachedSimulation(key, cached);
    view = { game, rates, result: cached };
    return cached;
  }
  if (!Object.keys(overrides).length && publishedEvents.has(eventId)) {
    const published = await publishedSimulation(eventId);
    if (epoch !== simulationEpoch) return null;
    if (published) {
      const stored = simulationCache.get(key) ?? published;
      if (!simulationCache.has(key)) storeCachedSimulation(key, published);
      view = { game, rates, result: stored };
      return stored;
    }
  }
  stopPrefetch();
  running = true;
  drawingEvent = eventId;
  drawingProgress = 0;
  const useModal = options.modalClock !== false;
  if (useModal) desk?.setAttribute('aria-busy', 'true');
  if (desk?.dataset.mode === 'projections') paintProjection();
  const screen = useModal ? openSimClock(game) : null;
  try {
    const result = await drawSimulation(
      rates,
      screen,
      epoch,
      useModal ? undefined : (progress) => {
        if (epoch === simulationEpoch && drawingEvent === eventId) paintProjectionProgress(progress);
      },
    );
    if (epoch !== simulationEpoch) throw new Error('Simulation cancelled');
    storeCachedSimulation(key, result);
    view = { game, rates, result };
    return result;
  } finally {
    if (epoch === simulationEpoch) {
      if (drawingEvent === eventId) {
        drawingEvent = null;
        drawingProgress = 0;
      }
      closeSimClock(screen);
      if (useModal) desk?.setAttribute('aria-busy', 'false');
      running = false;
      if (desk?.dataset.mode === 'projections') scheduleNextPrefetch();
    } else {
      closeSimClock(screen);
    }
  }
}

async function onSimulate(button: HTMLButtonElement): Promise<void> {
  const eventId = button.dataset.event;
  if (running || !eventId || !boxRoot) return;
  const label = button.textContent ?? 'Simulate';
  button.disabled = true;
  try {
    const result = await runSimulation(eventId);
    if (!result || !view || !boxRoot) return;
    panelAthlete = null;
    panelBody?.replaceChildren();
    unmountProjections();
    paintScore();
    showScore();
    boxRoot.querySelector<HTMLButtonElement>('[data-back]')?.focus();
  } catch (error) {
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = error instanceof Error ? error.message : 'Simulation failed. Retry.';
    button.after(status);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}

async function simulateProjection(eventId: string): Promise<void> {
  try {
    const result = await runSimulation(eventId, { modalClock: false });
    if (!result || desk?.dataset.mode !== 'projections' || projectionEvent !== eventId) return;
    if (drawingEvent === eventId) {
      drawingEvent = null;
      drawingProgress = 0;
    }
    if (projectionAthlete && (propForm.line.trim() === '' || projectionAutoLine)) {
      applyDefaultLine(propForm.market, result.playerDraws.get(projectionAthlete) ?? null, projectionEvent, projectionAthlete);
      projectionAutoLine = false;
    }
    paintProjection();
  } catch (error) {
    if (error instanceof Error && error.message === 'Simulation cancelled') return;
    if (drawingEvent === eventId) {
      drawingEvent = null;
      drawingProgress = 0;
    }
    if (desk?.dataset.mode !== 'projections' || projectionEvent !== eventId || !projectionsRoot) return;
    paintProjection();
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = error instanceof Error ? error.message : 'Simulation failed. Retry.';
    projectionsRoot.prepend(status);
  }
}

function showLineups(eventId: string, focusSelector?: string): void {
  if (!boxRoot || !slate) return;
  const game = slate.games.find((item) => item.event_id === eventId);
  const base = rateGame(eventId);
  if (!game || !base) return;
  stopPrefetch();
  leaveSimulation();
  lineupEvent = eventId;
  panelAthlete = null;
  panelBody?.replaceChildren();
  desk?.classList.remove('panel-open');
  boxRoot.innerHTML = renderLineupEditor(game, base, editsFor(eventId));
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = false;
  if (playerFrame) playerFrame.hidden = true;
  unmountProjections();
  if (desk) desk.dataset.mode = 'lineups';
  markDeskTabs();
  const focus = focusSelector ? boxRoot.querySelector<HTMLElement>(focusSelector) : null;
  (focus ?? boxRoot.querySelector<HTMLElement>('#lineup-title'))?.focus();
}

function onLineupChoice(input: HTMLInputElement): void {
  const eventId = lineupEvent;
  const athlete = input.dataset.lineupChoice;
  if (!eventId || !athlete || !isLineupChoice(input.value)) return;
  const next = { ...editsFor(eventId) };
  if (input.value === 'auto') delete next[athlete];
  else next[athlete] = input.value;
  setEdits(eventId, next);
  showLineups(eventId, `input[data-lineup-choice="${CSS.escape(athlete)}"][value="${input.value}"]`);
}

function readHiddenSections(): Set<string> {
  try {
    const raw = localStorage.getItem(SECTION_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0));
  } catch {
    return new Set();
  }
}

function writeHiddenSections(hidden: ReadonlySet<string>): void {
  try {
    localStorage.setItem(SECTION_KEY, JSON.stringify([...hidden]));
  } catch {
    // The section still follows the click when storage is blocked.
  }
}

function applyHiddenSections(root: ParentNode): void {
  const hidden = readHiddenSections();
  for (const block of root.querySelectorAll<HTMLElement>('[data-block]')) {
    const id = block.getAttribute('data-block') ?? '';
    if (id && hidden.has(id)) block.setAttribute('hidden', '');
    else block.removeAttribute('hidden');
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-block-toggle]')) {
    const id = button.dataset.blockToggle ?? '';
    button.setAttribute('aria-pressed', id && hidden.has(id) ? 'false' : 'true');
  }
}

function onSectionToggle(button: HTMLButtonElement): void {
  const root = button.closest('.box-view, .projection-page, .panel-sheet');
  const id = button.dataset.blockToggle ?? '';
  if (!root || !id) return;
  const hidden = readHiddenSections();
  const show = button.getAttribute('aria-pressed') === 'false';
  if (show) hidden.delete(id);
  else hidden.add(id);
  writeHiddenSections(hidden);
  button.setAttribute('aria-pressed', show ? 'true' : 'false');
  for (const block of root.querySelectorAll<HTMLElement>(`[data-block="${CSS.escape(id)}"]`)) {
    if (show) block.removeAttribute('hidden');
    else block.setAttribute('hidden', '');
  }
}

function onDeskClick(event: Event): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (onNhlPropsClick(target)) return;
  if (onEsportsClick(target)) return;
  const filterButton = target.closest<HTMLButtonElement>('button[data-slate-filter]');
  if (filterButton && slateRoot) {
    const next = filterButton.dataset.slateFilter;
    if (next === 'all' || next === 'upcoming' || next === 'live' || next === 'final') {
      slateFilter = next;
      slateRoot.dataset.filter = next;
      slateRoot.querySelectorAll<HTMLButtonElement>('button[data-slate-filter]').forEach((chip) => {
        chip.setAttribute('aria-pressed', chip.dataset.slateFilter === next ? 'true' : 'false');
      });
    }
    return;
  }
  const modeButton = target.closest('button[data-proj-mode]');
  if (modeButton instanceof HTMLButtonElement) {
    const next = modeButton.dataset.projMode ?? '';
    if (isProjectionMode(next)) {
      projectionMode = next;
      paintProjection();
      projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-proj-mode="${next}"]`)?.focus();
    }
    return;
  }
  const dvpFilterButton = target.closest('button[data-dvp-filter]');
  if (dvpFilterButton instanceof HTMLButtonElement) {
    const next = dvpFilterButton.dataset.dvpFilter ?? '';
    if (isDvpFilter(next)) {
      dvpFilter = next;
      paintBoardCards();
      projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-dvp-filter="${next}"]`)?.focus();
    }
    return;
  }
  if (target.closest('button[data-dvp-clear]')) {
    dvpFocus = null;
    paintBoardCards();
    projectionsRoot?.querySelector<HTMLButtonElement>('button[data-dvp-filter="all"]')?.focus();
    return;
  }
  const dvpSortButton = target.closest('button[data-dvp-sort]');
  if (dvpSortButton instanceof HTMLButtonElement) {
    const next = dvpSortButton.dataset.dvpSort ?? '';
    if (isDefenseSlot(next)) {
      dvpSort = next;
      paintProjection();
      projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-dvp-sort="${next}"]`)?.focus();
    }
    return;
  }
  const dvpCell = target.closest('button[data-dvp-team]');
  if (dvpCell instanceof HTMLButtonElement) {
    const team = dvpCell.dataset.dvpTeam ?? '';
    const slot = dvpCell.dataset.dvpSlot ?? '';
    const eventId = dvpCell.dataset.dvpEvent ?? '';
    if (!team || !eventId || !isDefenseSlot(slot)) return;
    // The defense picked in the Defense view opens that game's board on the players who face it.
    projectionMode = 'players';
    projectionScope = 'game';
    projectionEvent = eventId;
    projectionAthlete = null;
    projectionQuery = '';
    dvpFocus = { team, slot };
    if (!cachedSimulation(eventId) && !(running && drawingEvent === eventId)) {
      drawingEvent = eventId;
      drawingProgress = 0;
      paintProjection();
      void simulateProjection(eventId);
    } else paintProjection();
    reveal('.projection-board');
    return;
  }
  const sectionToggle = target.closest('button[data-block-toggle]');
  if (sectionToggle instanceof HTMLButtonElement) {
    onSectionToggle(sectionToggle);
    return;
  }
  if (target.closest('button[data-next-example]')) {
    const output = boxRoot?.querySelector<HTMLElement>('[data-score-example]');
    if (!output) return;
    if (sport === 'nba' && view) {
      nextScoreExample(output, view.result.awayTotals, view.result.homeTotals);
    } else if (sport === 'nhl' && nhlView) {
      const { awayScore, homeScore } = nhlView.box.result.raw;
      nextScoreExample(output, awayScore, homeScore);
    } else {
      const raw = sport === 'nfl' ? nflView?.box.result.raw : cbbView?.box.result.raw;
      if (raw) nextScoreExample(output, raw.awayPoints, raw.homePoints);
    }
    return;
  }
  const nflSimulate = target.closest('button[data-nfl-simulate]');
  if (nflSimulate instanceof HTMLButtonElement) {
    if (!nflSimulate.disabled) void onNflSimulate(nflSimulate);
    return;
  }
  if (target.closest('[data-nfl-back]')) {
    closeNflBox();
    return;
  }
  if (nflView && onNflPanelClick(target)) return;
  if (currentSport() === 'nfl' && feedTab === 'projections' && onNflProjectionClick(target)) return;
  const nhlSimulate = target.closest('button[data-nhl-simulate]');
  if (nhlSimulate instanceof HTMLButtonElement) {
    if (!nhlSimulate.disabled) void onNhlSimulate(nhlSimulate);
    return;
  }
  if (target.closest('[data-nhl-back]')) {
    closeNhlBox();
    return;
  }
  if (nhlView && onNhlPanelClick(target)) return;
  const cbbSimulate = target.closest('button[data-cbb-simulate]');
  if (cbbSimulate instanceof HTMLButtonElement) {
    if (!cbbSimulate.disabled) void onCbbSimulate(cbbSimulate);
    return;
  }
  if (target.closest('[data-cbb-back]')) {
    closeCbbBox();
    return;
  }
  if (cbbView && onCbbPanelClick(target)) return;
  if (target.closest('[data-retry]')) {
    const selected = currentSport();
    if (selected === 'nba') {
      nbaFailed = false;
      void load();
    } else if (selected === 'esports') void showEsports();
    else if (selected === 'nhl') void showNhl();
    else if (selected === 'cbb') void showCbb();
    else void showNfl();
    return;
  }
  const lineupButton = target.closest('button[data-lineup]');
  if (lineupButton instanceof HTMLButtonElement) {
    const id = lineupButton.dataset.lineup;
    if (id && !running) {
      lineupOrigin = desk?.dataset.mode === 'projections' ? 'projections' : 'slate';
      showLineups(id);
    }
    return;
  }
  if (target.closest('[data-lineup-reset]') && lineupEvent) {
    setEdits(lineupEvent, {});
    showLineups(lineupEvent, '[data-lineup-run]');
    return;
  }
  if (target.closest('[data-lineup-clear]') && view && !running) {
    const id = view.game.event_id;
    setEdits(id, {});
    const card = slateRoot?.querySelector<HTMLButtonElement>(`button[data-event="${CSS.escape(id)}"]`);
    if (card) void onSimulate(card);
    return;
  }
  if(target.closest('[data-cancel]')){cancelRun?.();return;}
  const boardSortBtn = target.closest('button[data-board-sort]');
  const boardSort = boardSortBtn instanceof HTMLButtonElement ? boardSortBtn.dataset.boardSort ?? '' : '';
  if (boardSortBtn instanceof HTMLButtonElement && isBoardSort(boardSort)) {
    projectionBoardSort = boardSort;
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>(`[data-board-sort="${projectionBoardSort}"]`)?.focus();
    return;
  }
  const projectionMarket = target.closest('button[data-projection-market]');
  if (projectionMarket instanceof HTMLButtonElement && isPropMarket(projectionMarket.dataset.projectionMarket ?? '')) {
    const market = projectionMarket.dataset.projectionMarket as typeof propForm.market;
    const sample = projectionEvent && projectionAthlete ? cachedSimulation(projectionEvent)?.playerDraws.get(projectionAthlete) ?? null : null;
    projectionSelectedBar = null;
    applyDefaultLine(market, sample, projectionEvent, projectionAthlete);
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>(`[data-projection-market="${CSS.escape(market)}"]`)?.focus();
    return;
  }
  if (target.closest('button[data-use-posted]')) {
    const sample = projectionEvent && projectionAthlete ? cachedSimulation(projectionEvent)?.playerDraws.get(projectionAthlete) ?? null : null;
    applyDefaultLine(propForm.market, sample, projectionEvent, projectionAthlete);
    paintProjection();
    projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-line]')?.focus();
    return;
  }
  const l10Btn = target.closest('button[data-line-l10]');
  if (l10Btn instanceof HTMLButtonElement) {
    if (propForm.market === 'dd' || propForm.market === 'td') return;
    const vals = l10HistoricalValues(card?.projection_context, projectionAthlete, propForm.market);
    if (!vals.length) return;
    projectionAutoLine = false;
    propForm = { ...propForm, line: String(viewerLine(propForm.market, vals)) };
    const input = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-line]');
    if (input) input.value = propForm.line;
    paintProjectionFigures();
    return;
  }
  const historySplitBtn = target.closest('button[data-history-split]');
  if (historySplitBtn instanceof HTMLButtonElement && isHistorySplit(historySplitBtn.dataset.historySplit ?? '')) {
    const nextSplit = historySplitBtn.dataset.historySplit as HistorySplit;
    projectionHistorySplit = nextSplit;
    projectionSelectedBar = null;
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-history-split="${nextSplit}"]`)?.focus();
    return;
  }
  const historyBar = target.closest('[data-history-bar]');
  if (historyBar instanceof Element) {
    const idx = Number(historyBar.getAttribute('data-history-bar'));
    if (Number.isInteger(idx) && idx >= 0) {
      projectionSelectedBar = idx;
      paintProjectionFigures();
      projectionsRoot?.querySelector<HTMLElement>(`[data-history-bar="${idx}"]`)?.focus();
    }
    return;
  }
  const supportBtn = target.closest('button[data-support-mode]');
  if (supportBtn instanceof HTMLButtonElement) {
    const mode = supportBtn.dataset.supportMode === 'med' ? 'med' : 'avg';
    projectionSupportMode = mode;
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-support-mode="${mode}"]`)?.focus();
    return;
  }
  const mateBtn = target.closest('button[data-onoff-mate]');
  if (mateBtn instanceof HTMLButtonElement) {
    const mateId = mateBtn.dataset.onoffMate ?? '';
    if (!mateId) return;
    projectionTeammate = mateId;
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>(`.mate-pill[data-onoff-mate="${CSS.escape(mateId)}"]`)?.focus();
    return;
  }
  const defBtn = target.closest('button[data-defense-slot]');
  if (defBtn instanceof HTMLButtonElement && isDefenseSlot(defBtn.dataset.defenseSlot ?? '')) {
    const slot = defBtn.dataset.defenseSlot as DefenseSlot;
    projectionDefenseSlot = slot;
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-defense-slot="${slot}"]`)?.focus();
    return;
  }
  const nudge = target.closest('button[data-line-nudge]');
  if (nudge instanceof HTMLButtonElement) {
    if (propForm.market === 'dd' || propForm.market === 'td') return;
    projectionAutoLine = false;
    const delta = Number(nudge.dataset.lineNudge);
    const current = Number(propForm.line);
    const base = propForm.line.trim() === '' || !Number.isFinite(current) ? 0 : current;
    const next = Math.max(0, Math.round((base + delta) * 2) / 2);
    propForm = { ...propForm, line: String(next) };
    const input = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-line]');
    if (input) input.value = propForm.line;
    paintProjectionFigures();
    return;
  }
  const median = target.closest('[data-line-median]');
  if (median instanceof HTMLButtonElement) {
    const sample = projectionEvent && projectionAthlete ? cachedSimulation(projectionEvent)?.playerDraws.get(projectionAthlete) : null;
    const next = sample ? viewerLine(propForm.market, playedValues(sample, propForm.market)) : propForm.market === 'dd' || propForm.market === 'td' ? 0.5 : null;
    if (next === null) return;
    projectionAutoLine = false;
    propForm = { ...propForm, line: String(next) };
    const input = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-line]');
    if (input) input.value = propForm.line;
    paintProjectionFigures();
    return;
  }
  const rerunBtn = target.closest('button[data-projection-rerun]');
  if (rerunBtn instanceof HTMLButtonElement) {
    const eventId = rerunBtn.dataset.projectionRerun ?? '';
    if (!eventId) return;
    if (cachedSimulation(eventId)) {
      paintProjection();
      return;
    }
    drawingEvent = eventId;
    drawingProgress = 0;
    paintProjection();
    void simulateProjection(eventId);
    return;
  }
  const projectionPlayer = target.closest('button[data-projection-player]');
  if (projectionPlayer instanceof HTMLButtonElement) {
    const eventId = projectionPlayer.dataset.projectionEvent ?? '';
    const athleteId = projectionPlayer.dataset.projectionPlayer ?? '';
    if (!eventId || !athleteId) return;
    if (projectionPlayer.closest('[data-projection-hits]')) projectionQuery = '';
    projectionEvent = eventId;
    projectionAthlete = athleteId;
    projectionSelectedBar = null;
    projectionTeammate = null;
    projectionDefenseSlot = null;
    // A lean row opens its own stat and side, so the form shows the same comparison the row did.
    const leanMarket = projectionPlayer.dataset.leanMarket ?? '';
    const leanSideChoice = projectionPlayer.dataset.leanSide;
    if (isPropMarket(leanMarket)) propForm = { ...propForm, market: leanMarket, side: leanSideChoice === 'under' ? 'under' : 'over' };
    const cached = cachedSimulation(eventId);
    applyDefaultLine(propForm.market, cached?.playerDraws.get(athleteId) ?? null, eventId, athleteId);
    if (cached) {
      if (drawingEvent === eventId) {
        drawingEvent = null;
        drawingProgress = 0;
      }
      paintProjection();
      reveal('.projection-detail');
      return;
    }
    if (running && drawingEvent === eventId) {
      paintProjection();
      reveal('.projection-detail');
      return;
    }
    drawingEvent = eventId;
    drawingProgress = 0;
    paintProjection();
    reveal('.projection-detail');
    void simulateProjection(eventId);
    return;
  }
  if (target.closest('button[data-board-more]')) {
    projectionBoardExpanded = true;
    paintBoardCards();
    return;
  }
  if (target.closest('button[data-projection-all]')) {
    projectionScope = 'all';
    projectionAthlete = null;
    dvpFocus = null;
    paintProjection();
    projectionsRoot?.querySelector<HTMLButtonElement>('button[data-projection-all]')?.focus();
    return;
  }
  if (target.closest('button[data-projection-close]')) {
    const closed = projectionAthlete;
    projectionAthlete = null;
    paintProjection();
    const tile = closed ? projectionsRoot?.querySelector<HTMLButtonElement>(`[data-projection-board] button[data-projection-player="${CSS.escape(closed)}"]`) : null;
    if (tile) {
      if (typeof tile.scrollIntoView === 'function') tile.scrollIntoView({ block: 'center', behavior: 'auto' });
      tile.focus();
    }
    return;
  }
  const projectionGame = target.closest('button[data-projection-game]');
  if (projectionGame instanceof HTMLButtonElement) {
    const eventId = projectionGame.dataset.projectionGame ?? '';
    if (!eventId) return;
    projectionQuery = '';
    projectionEvent = eventId;
    projectionAthlete = null;
    projectionScope = 'game';
    dvpFocus = null;
    paintProjection();
    reveal('.projection-board');
    if (!cachedSimulation(eventId) && !(running && drawingEvent === eventId)) {
      drawingEvent = eventId;
      drawingProgress = 0;
      paintProjection();
      void simulateProjection(eventId);
    }
    return;
  }
  const simulateButton = target.closest('button[data-event]');
  if (simulateButton instanceof HTMLButtonElement) {
    if (simulateButton.disabled) return;
    if (simulateButton.hasAttribute('data-lineup-run') && lineupOrigin === 'projections') {
      const eventId = simulateButton.dataset.event ?? '';
      lineupOrigin = 'slate';
      if (!eventId || running) return;
      projectionEvent = eventId;
      showProjections();
      if (!cachedSimulation(eventId)) {
        drawingEvent = eventId;
        paintProjection();
        void simulateProjection(eventId);
      }
      return;
    }
    void onSimulate(simulateButton);
    return;
  }
  if (target.closest('[data-back]')) {
    if (lineupEvent && lineupOrigin === 'projections') {
      lineupOrigin = 'slate';
      showProjections();
      return;
    }
    const eventId=lineupEvent??view?.game.event_id;
    showSlate();
    if(eventId)slateRoot?.querySelector<HTMLButtonElement>(`[data-event="${CSS.escape(eventId)}"]`)?.focus();
    return;
  }
  if (target.closest('[data-close]')) {
    if(panelAthlete)document.querySelector<HTMLButtonElement>(`button[data-athlete="${CSS.escape(panelAthlete)}"]`)?.focus();
    panelAthlete = nextPanelAthlete(panelAthlete, null);
    syncPanel();
    return;
  }
  const tab = target.closest('[data-panel-tab]');
  if (tab instanceof HTMLButtonElement) {
    panelTab = tab.dataset.panelTab === 'props' ? 'props' : 'forecast';
    syncPanel();
    document.getElementById(`${panelTab}-tab`)?.focus();
    return;
  }
  const sortButton = target.closest('button[data-sort]');
  if (sortButton instanceof HTMLButtonElement) {
    const key = sortButton.dataset.sort ?? '';
    const side = sortButton.dataset.side;
    if (!isColumnKey(key) || (side !== 'away' && side !== 'home') || !view) return;
    sideSorts = { ...sideSorts, [side]: nextBoxSort(sideSorts[side], key) };
    paintScore(Number(boxRoot?.querySelector<HTMLElement>('[data-score-example]')?.dataset.scoreExample ?? 0));
    syncPanel();
    boxRoot?.querySelector<HTMLButtonElement>(`button[data-sort="${key}"][data-side="${side}"]`)?.focus();
    return;
  }
  const player = target.closest('button[data-athlete]');
  if (!(player instanceof HTMLButtonElement)) return;
  const athlete = player.dataset.athlete ?? null;
  propForm = { ...DEFAULT_PROP_FORM };
  const posted = postedLine(view?.game.event_id ?? null, athlete, propForm.market);
  if (posted) {
    propForm.line = String(posted.line);
    propForm.odds = String(posted.over_odds);
    propForm.opposite = String(posted.under_odds);
  }
  panelAthlete = nextPanelAthlete(panelAthlete, athlete);
  syncPanel();
  if(panelAthlete)document.getElementById(`${panelTab}-tab`)?.focus();
}

function readPropForm(): void {
  const market = document.querySelector<HTMLSelectElement>('[data-prop-market]');
  const line = document.querySelector<HTMLInputElement>('[data-prop-line]');
  const odds = document.querySelector<HTMLInputElement>('[data-prop-odds]');
  const opposite = document.querySelector<HTMLInputElement>('[data-prop-opposite]');
  const style = document.querySelector<HTMLSelectElement>('[data-prop-style]');
  const side = document.querySelector<HTMLInputElement>('[data-prop-side]:checked');
  if (!market || !line || !odds || !opposite) return;
  propForm = {
    market: market.value==='pa'||market.value==='pr'||market.value==='ra'||market.value==='dd'||market.value==='td'||market.value === 'stl' || market.value === 'blk' || market.value === 'tov' || market.value === 'reb' || market.value === 'ast' || market.value === 'pra' || market.value === 'tpm' ? market.value : 'pts',
    side: side?.value === 'under' ? 'under' : 'over',
    line: line.value,
    style: style?.value === 'multiplier' || style?.value === 'percent' ? style.value : 'american',
    odds: odds.value,
    opposite: opposite.value,
  };
}

function paintPropResults(): void {
  if (desk?.dataset.mode === 'projections') {
    paintProjectionFigures();
    return;
  }
  if (!view || !panelAthlete) return;
  const results = playerFrame?.querySelector<HTMLElement>('[data-prop-results]') ?? null;
  if (!results) return;
  const open = results.querySelector('details.prop-advanced');
  const keepOpen = open instanceof HTMLDetailsElement && open.open;
  const player = view.rates.players.find((item) => item.athlete_id === panelAthlete) ?? null;
  results.innerHTML = renderPropResults(view.result, panelAthlete, propForm, player, picks?.record ?? null, panelCalibration(view.game, view.rates));
  const details = results.querySelector('details.prop-advanced');
  if (keepOpen && details instanceof HTMLDetailsElement) details.open = true;
}

function onPropEdit(event: Event): void {
  if (event.type === 'input' && onNhlPropsInput(event.target)) return;
  if (event.type === 'input' && onEsportsInput(event.target)) return;
  if (event.type === 'change' && event.target instanceof HTMLInputElement && event.target.matches('[data-espb-line], [data-espb-search]')) return;
  if (event.type === 'change' && event.target instanceof HTMLInputElement && event.target.matches('[data-nhlp-line], [data-nhlp-search]')) return;
  if (currentSport() === 'nfl' && feedTab === 'projections' && onNflProjectionEdit(event.target)) return;
  if (event.target instanceof HTMLInputElement && event.target.matches('[data-game-line]') && nflView && event.target.closest('[data-nfl-event]')) {
    const kind = event.target.dataset.gameLine === 'margin' ? 'margin' : 'total';
    const result = boxRoot?.querySelector(`[data-line-result="${kind}"]`);
    if (!result) return;
    const line = Number(event.target.value);
    if (!event.target.value || !Number.isFinite(line)) {
      result.textContent = 'Enter a line.';
      return;
    }
    const p = lineProbability(nflGameLineValues(nflView.box, kind), line);
    result.textContent = `Above ${pct(p.over)}; below ${pct(p.under)}; push ${pct(p.push)}.`;
    return;
  }
  if (event.target instanceof Element && event.target.closest('[data-nfl-prop-form]')) {
    readNflForm();
    paintNflPropResults();
    return;
  }
  if (event.target instanceof HTMLInputElement && event.target.matches('[data-game-line]') && nhlView && event.target.closest('[data-nhl-event]')) {
    const kind = event.target.dataset.gameLine === 'margin' ? 'margin' : 'total';
    const result = boxRoot?.querySelector(`[data-line-result="${kind}"]`);
    if (!result) return;
    const line = Number(event.target.value);
    if (!event.target.value || !Number.isFinite(line)) {
      result.textContent = 'Enter a line.';
      return;
    }
    const p = lineProbability(nhlGameLineValues(nhlView.box, kind), line);
    result.textContent = `Above ${pct(p.over)}; below ${pct(p.under)}; push ${pct(p.push)}.`;
    return;
  }
  if (event.target instanceof Element && event.target.closest('[data-nhl-prop-form]')) {
    readNhlForm();
    paintNhlPropResults();
    return;
  }
  if (event.target instanceof HTMLInputElement && event.target.matches('[data-game-line]') && cbbView && event.target.closest('[data-cbb-event]')) {
    const kind = event.target.dataset.gameLine === 'margin' ? 'margin' : 'total';
    const result = boxRoot?.querySelector(`[data-line-result="${kind}"]`);
    if (!result) return;
    const line = Number(event.target.value);
    if (!event.target.value || !Number.isFinite(line)) {
      result.textContent = 'Enter a line.';
      return;
    }
    const p = lineProbability(cbbGameLineValues(cbbView.box, kind), line);
    result.textContent = `Above ${pct(p.over)}; below ${pct(p.under)}; push ${pct(p.push)}.`;
    return;
  }
  if (event.target instanceof Element && event.target.closest('[data-cbb-prop-form]')) {
    readCbbForm();
    paintCbbPropResults();
    return;
  }
  if(event.target instanceof HTMLInputElement&&event.target.matches('[data-game-line]')&&view){
    const kind=event.target.dataset.gameLine,values=kind==='total'?view.result.combinedTotals:marginsOf(view.result);
    const result=document.querySelector(`[data-line-result="${kind}"]`);
    if(result){const line=Number(event.target.value);if(!event.target.value||!Number.isFinite(line)){result.textContent='Enter a line.';return;}const p=lineProbability(values,line);result.textContent=`Above ${pct(p.over)}; below ${pct(p.under)}; push ${pct(p.push)}.`;}
    return;
  }
  const target = event.target;
  if (target instanceof HTMLInputElement && target.matches('[data-projection-search]')) {
    projectionQuery = target.value;
    const hits = projectionsRoot?.querySelector<HTMLElement>('[data-projection-hits]');
    if (hits && slate && card) hits.innerHTML = searchHitsHtml(slate, card, projectionQuery);
    return;
  }
  if (!(target instanceof Element) || !target.closest('[data-prop-form]')) return;
  readPropForm();
  if (desk?.dataset.mode === 'projections') {
    if (target instanceof HTMLInputElement && target.matches('[data-prop-line]')) projectionAutoLine = false;
    if (target instanceof HTMLInputElement && (target.matches('[data-prop-odds]') || target.matches('[data-prop-opposite]'))) projectionAutoPrice = false;
    if (target instanceof HTMLSelectElement && target.matches('[data-prop-style]')) projectionAutoPrice = false;
    if (propForm.market === 'dd' || propForm.market === 'td') propForm = { ...propForm, line: '0.5' };
    if (target instanceof HTMLInputElement && target.matches('[data-prop-side]') && projectionAutoPrice) {
      // The boxes hold the posted price, so the other side brings its own price with it.
      const posted = postedLine(projectionEvent, projectionAthlete, propForm.market);
      if (posted) {
        const over = propForm.side !== 'under';
        propForm = { ...propForm, odds: String(over ? posted.over_odds : posted.under_odds), opposite: String(over ? posted.under_odds : posted.over_odds) };
        const odds = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-odds]');
        const opposite = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-opposite]');
        if (odds) odds.value = propForm.odds;
        if (opposite) opposite.value = propForm.opposite;
      }
    }
    const structural = target instanceof HTMLSelectElement && (target.matches('[data-prop-market]') || target.matches('[data-prop-style]'));
    if (structural) {
      if (target.matches('[data-prop-market]')) {
        const sample = projectionEvent && projectionAthlete ? cachedSimulation(projectionEvent)?.playerDraws.get(projectionAthlete) ?? null : null;
        projectionSelectedBar = null;
        applyDefaultLine(propForm.market, sample, projectionEvent, projectionAthlete);
      }
      paintProjection();
      const selector = target.matches('[data-prop-style]') ? '[data-prop-style]' : '[data-prop-market]';
      projectionsRoot?.querySelector<HTMLElement>(selector)?.focus();
      return;
    }
    const line = projectionsRoot?.querySelector<HTMLInputElement>('[data-prop-line]');
    if (line && (propForm.market === 'dd' || propForm.market === 'td')) line.value = '0.5';
    paintProjectionFigures();
    return;
  }
  if (target instanceof HTMLSelectElement && target.matches('[data-prop-style]')) {
    syncPanel();
    return;
  }
  paintPropResults();
}

function onDeskChange(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.matches('input[data-lineup-choice]')) onLineupChoice(target);
}

function onImageError(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLImageElement)) return;
  const frame = target.closest('.logo, .photo, .avatar');
  if (!(frame instanceof HTMLElement)) return;
  target.hidden = true;
  const mono = frame.querySelector('.mono');
  if (mono instanceof HTMLElement) mono.hidden = false;
  if (!frame.classList.contains('photo')) return;
  const note = frame.parentElement?.querySelector('.photo-note');
  if (note instanceof HTMLElement) note.hidden = false;
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && document.querySelector('.sim-screen')) {
    event.preventDefault();
    cancelRun?.();
    return;
  }
  if (event.target instanceof Element && event.target.matches('[data-sport]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End')) {
    event.preventDefault();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-sport]')];
    const current = buttons.findIndex((button) => button === event.target);
    if (current < 0) return;
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowRight'
          ? (current + 1) % buttons.length
          : (current - 1 + buttons.length) % buttons.length;
    const next = buttons[nextIndex];
    const value = next?.dataset.sport;
    if (value === 'nba' || value === 'cbb' || value === 'nfl' || value === 'nhl' || value === 'esports') applySport(value);
    next?.focus();
    return;
  }
  if (event.target instanceof Element && event.target.matches('[data-panel-tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && cbbView && cbbPanelPlayer) {
    event.preventDefault();
    cbbPanelTab = event.key === 'Home' ? 'forecast' : event.key === 'End' ? 'props' : cbbPanelTab === 'forecast' ? 'props' : 'forecast';
    syncCbbPanel();
    document.getElementById(`${cbbPanelTab}-tab`)?.focus();
    return;
  }
  if (event.target instanceof Element && event.target.matches('[data-panel-tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) && nhlView && nhlPanelPlayer) {
    event.preventDefault();
    nhlPanelTab = event.key === 'Home' ? 'forecast' : event.key === 'End' ? 'props' : nhlPanelTab === 'forecast' ? 'props' : 'forecast';
    syncNhlPanel();
    document.getElementById(`${nhlPanelTab}-tab`)?.focus();
    return;
  }
  if(event.target instanceof Element && event.target.matches('[data-panel-tab]') && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key) && nflView && nflPanelPlayer){
    event.preventDefault();nflPanelTab=event.key==='Home'?'forecast':event.key==='End'?'props':nflPanelTab==='forecast'?'props':'forecast';syncNflPanel();document.getElementById(`${nflPanelTab}-tab`)?.focus();return;
  }
  if(event.target instanceof Element && event.target.matches('[data-panel-tab]') && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
    event.preventDefault();panelTab=event.key==='Home'?'forecast':event.key==='End'?'props':panelTab==='forecast'?'props':'forecast';syncPanel();document.getElementById(`${panelTab}-tab`)?.focus();return;
  }
  if (event.target instanceof Element && event.target.matches('[data-history-bar]') && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    if (onNhlPropsClick(event.target)) {
      slateRoot?.querySelector<HTMLElement>(`.nhlp-detail [data-history-bar="${event.target.getAttribute('data-history-bar')}"]`)?.focus();
      return;
    }
    if (onEsportsClick(event.target)) {
      slateRoot?.querySelector<HTMLElement>(`.espb-detail [data-history-bar="${event.target.getAttribute('data-history-bar')}"]`)?.focus();
      return;
    }
    if (event.target.closest('.nflp-page')) {
      onNflProjectionClick(event.target);
      return;
    }
    const idx = Number(event.target.getAttribute('data-history-bar'));
    if (Number.isInteger(idx) && idx >= 0) {
      projectionSelectedBar = idx;
      paintProjectionFigures();
      projectionsRoot?.querySelector<HTMLElement>(`[data-history-bar="${idx}"]`)?.focus();
    }
    return;
  }
  if (event.key === 'Escape' && nflView && nflPanelPlayer !== null) {
    closeNflPanel();
    return;
  }
  if (event.key === 'Escape' && nhlView && nhlPanelPlayer !== null) {
    closeNhlPanel();
    return;
  }
  if (event.key === 'Escape' && cbbView && cbbPanelPlayer !== null) {
    closeCbbPanel();
    return;
  }
  if (event.key !== 'Escape' || panelAthlete === null) return;
  document.querySelector<HTMLButtonElement>(`button[data-athlete="${CSS.escape(panelAthlete)}"]`)?.focus();
  panelAthlete = nextPanelAthlete(panelAthlete, null);
  syncPanel();
}

function bind(): void {
  if (bound || !desk) return;
  bound = true;
  desk.addEventListener('click', onDeskClick);
  desk.addEventListener('change', onDeskChange);
  desk.addEventListener('input', onPropEdit);
  desk.addEventListener('change', onPropEdit);
  desk.addEventListener('submit', (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-prop-form], [data-nfl-prop-form], [data-nflp-form], [data-nhl-prop-form], [data-cbb-prop-form]')) event.preventDefault();
  });
  desk.addEventListener('error', onImageError, true);
  document.addEventListener('keydown', onKey);
}

/** Posted lines, published leans and the graded record. The page still simulates and projects when this is missing. */
async function loadPropCalibration(): Promise<void> {
  propCalibration = null;
  try {
    const response = await fetch(`${DATA_BASE}prop-calibration.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) return;
    propCalibration = parsePublishedPropCalibration(await response.text());
  } catch {
    propCalibration = null;
  }
}

async function loadDaily(): Promise<void> {
  try {
    const response = await fetch(`${DATA_BASE}daily.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    daily = response.ok ? parseDailyFile(await response.text()) : null;
  } catch {
    daily = null;
  }
  paintPicksCount();
}

async function loadPicks(): Promise<void> {
  picks = null;
  bookLines = new Map();
  localLeans = new WeakMap();
  try {
    const response = await fetch(`${DATA_BASE}picks.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) return;
    picks = parsePicksFile(await response.text());
    bookLines = linesByKey(picks);
  } catch {
    picks = null;
    bookLines = new Map();
  }
}

async function load(): Promise<void> {
  if (!slateRoot) return;
  try {
    const loaded=await loadGeneration(async name=>{
      const response=await fetch(`${DATA_BASE}${name}`,{cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(response.status===404&&['manifest.json','health.json'].includes(name))return null;
      if(!response.ok)throw new Error('Data fetch failed');
      return response.text();
    },async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).map(x=>x.toString(16).padStart(2,'0')).join(''));
    slate=loaded.slate;card=loaded.card;health=loaded.health;
    // The optional files load side by side, so a slow one does not stack its wait on the others.
    await Promise.all([loadPicks(), loadPropCalibration(), loadPublishedIndex(), loadDaily()]);
    lineupEdits=readStoredLineups(storedLineups(),slate.games.map(g=>g.event_id));
    bind();
    await hydrateSimulationCache(generationKey(), simulationCache);
    if (currentSport() === 'nba') {
      const hash = readHash();
      if (hash === '#projections') showProjections();
      else if (hash === '#board') showLegacyBoard();
      else showSlate();
    }
  } catch {
    nbaFailed = true;
    bind();
    if (currentSport() !== 'nba') return;
    showNbaError();
  }
}

function storedTheme(): string | null {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  const button = document.querySelector<HTMLButtonElement>('[data-theme-toggle]');
  if (!button) return;
  const light = theme === 'light';
  button.textContent = light ? 'Light' : 'Dark';
  button.setAttribute('aria-pressed', light ? 'true' : 'false');
}

function bindTheme(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-theme-toggle]');
  if (!button) return;
  button.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The header still follows the click when storage is blocked.
    }
    applyTheme(next);
  });
}

type LayoutMode = 'phone' | 'laptop';

function storedLayout(): LayoutMode {
  try {
    const stored = localStorage.getItem(LAYOUT_KEY);
    return stored === 'phone' || stored === 'laptop' ? stored : 'laptop';
  } catch {
    return 'laptop';
  }
}

function applyLayout(layout: LayoutMode): void {
  document.documentElement.dataset.layout = layout;
  const button = document.querySelector<HTMLButtonElement>('[data-layout-toggle]');
  if (!button) return;
  const phone = layout === 'phone';
  button.textContent = phone ? 'Phone' : 'Laptop';
  button.setAttribute('aria-pressed', phone ? 'true' : 'false');
}

function bindLayout(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-layout-toggle]');
  if (!button) return;
  button.addEventListener('click', () => {
    const next: LayoutMode = document.documentElement.dataset.layout === 'phone' ? 'laptop' : 'phone';
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // The header still follows the click when storage is blocked.
    }
    applyLayout(next);
  });
}

function storedSport(): Sport {
  try {
    return sportFromStorage(() => sessionStorage.getItem(SPORT_KEY));
  } catch {
    return 'nba';
  }
}

function currentSport(): Sport {
  return sport;
}

function showNbaError(): void {
  if (!slateRoot) return;
  slateRoot.innerHTML = '<p class="state" role="alert">Slate could not be loaded or validated. <button data-retry>Retry</button></p>';
  if (desk) desk.dataset.mode = 'error';
  markDeskTabs();
}

function restoreNbaChrome(): void {
  setProjectionsTab(true);
  paintFreshness();
}

function parkNbaViews(): void {
  nflView = null;
  nflPanelPlayer = null;
  nhlView = null;
  nhlPanelPlayer = null;
  cbbView = null;
  cbbPanelPlayer = null;
  espView = null;
  stopPrefetch();
  leaveSimulation();
  view = null;
  panelAthlete = null;
  lineupEvent = null;
  panelBody?.replaceChildren();
  desk?.classList.remove('panel-open');
  const games = gamesFrame();
  if (games) games.hidden = false;
  if (stageFrame) stageFrame.hidden = true;
  if (playerFrame) playerFrame.hidden = true;
  unmountProjections();
  boxRoot?.replaceChildren();
}

function openFeed(label: string, withTabs = false): number | null {
  const token = ++feedToken;
  setProjectionsTab(withTabs);
  markDeskTabs();
  if (slateRoot) delete slateRoot.dataset.filter;
  stopNflDraws();
  const pill = document.querySelector<HTMLElement>('[data-fresh]');
  if (pill) pill.hidden = true;
  if (desk) desk.dataset.mode = 'sport';
  parkNbaViews();
  if (!slateRoot) return null;
  slateRoot.innerHTML = `<p class="state" role="status">Loading ${label}…</p>`;
  return token;
}

async function showNfl(): Promise<void> {
  const token = openFeed('NFL', true);
  markDeskTabs();
  if (token === null) return;
  let text: string | null = null;
  try {
    // A page opened on NFL may not have read the bets of the day yet.
    [text] = await Promise.all([getData('nfl.json'), daily ? null : loadDaily()]);
  } catch {
    text = null;
  }
  if (token !== feedToken || currentSport() !== 'nfl' || !slateRoot) return;
  const parsed = text ? parseFeedSlate(text, 'nfl') : null;
  if (!parsed) {
    slateRoot.innerHTML = '<p class="state" role="alert">NFL slate could not be loaded. <button data-retry>Retry</button></p>';
    if (desk) desk.dataset.mode = 'sport';
    return;
  }
  if (nflSlate?.generated_at !== parsed.generated_at) nflProj = { ...initialNflProjectionState(), market: nflProj.market, sort: nflProj.sort };
  nflSlate = parsed;
  const now = new Date();
  slateRoot.innerHTML = `<div id="nfl-daily-panel">${nflDailyMarkup(parsed, now)}</div>${renderFeedSlate(parsed, now)}`;
  if (desk) desk.dataset.mode = 'sport';
  if (feedTab === 'projections') showNflProjections();
}

/** Games or Projections for NFL, without fetching the card again. */
function showNflTab(): void {
  if (currentSport() !== 'nfl') return;
  if (!nflSlate) {
    void showNfl();
    return;
  }
  if (feedTab === 'projections') {
    showNflProjections();
    return;
  }
  stopNflDraws();
  unmountProjections();
  const games = gamesFrame();
  if (games) games.hidden = false;
  if (stageFrame) stageFrame.hidden = true;
  markDeskTabs();
}

function nflBoxKey(id: string): string {
  return `${nflSlate?.generated_at ?? ''}:${id}`;
}

function nflProjView(): NflProjectionView | null {
  if (!nflSlate) return null;
  return { slate: nflSlate, now: new Date(), state: nflProj, box: (id) => nflBoxes.get(nflBoxKey(id)) ?? null };
}

function showNflProjections(): void {
  if (currentSport() !== 'nfl' || !nflSlate) return;
  if (nflView) {
    nflPanelPlayer = null;
    syncNflPanel();
    nflView = null;
    boxRoot?.replaceChildren();
  }
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = true;
  if (projectionsFrame) projectionsFrame.hidden = false;
  paintNflProjections();
  markDeskTabs();
  scheduleNflDraws();
}

/** Repaints the page, keeping the search box or line box focused with its caret where it was. */
function paintNflProjections(): void {
  const projView = nflProjView();
  if (!projectionsRoot || !projView) return;
  const active = document.activeElement;
  const keep = active instanceof HTMLInputElement && projectionsRoot.contains(active) ? (active.matches('[data-nflp-search]') ? '[data-nflp-search]' : active.matches('[data-nflp-line]') ? '[data-nflp-line]' : active.matches('[data-nflp-odds]') ? '[data-nflp-odds]' : null) : null;
  const caret = keep && active instanceof HTMLInputElement ? active.selectionStart : null;
  projectionsRoot.innerHTML = renderNflProjections(projView);
  applyHiddenSections(projectionsRoot);
  if (keep) {
    const input = projectionsRoot.querySelector<HTMLInputElement>(keep);
    if (input) {
      input.focus();
      if (caret !== null) input.setSelectionRange(caret, caret);
    }
  }
}

function paintNflBoard(): void {
  const projView = nflProjView();
  const board = projectionsRoot?.querySelector<HTMLElement>('[data-nflp-board]');
  if (board && projView) board.innerHTML = nflBoardInnerHtml(projView);
}

/** The opened player's chances, history and board card after his line, side or price moves. */
function paintNflLine(): void {
  const projView = nflProjView();
  if (!projView || !projectionsRoot) return;
  const opened = openedPlayer(projView);
  const box = opened ? projView.box(opened.game.id) : null;
  const plan = opened ? findNflPlayer(opened.game, opened.player.id)?.player ?? null : null;
  const results = projectionsRoot.querySelector<HTMLElement>('[data-nflp-results]');
  if (results && box && plan) results.innerHTML = nflDetailResultsHtml(box, plan, nflProj);
  const history = projectionsRoot.querySelector<HTMLElement>('[data-nflp-history]');
  if (history) history.innerHTML = nflHistoryHtml(projView);
  paintNflBoard();
}

function stopNflDraws(): void {
  if (nflDrawTimer) clearTimeout(nflDrawTimer);
  nflDrawTimer = null;
}

/** The next game to draw: the opened player's, then the narrowed game, then the board in kickoff order. */
function nextNflDraw(): FeedGame | null {
  if (!nflSlate) return null;
  const order = [nflGameById(nflSlate, nflProj.eventId), nflGameById(nflSlate, nflProj.scope), ...nflBoardGames(nflSlate)];
  return order.find((game): game is FeedGame => game !== null && Boolean(game.sim?.plan) && !nflBoxes.has(nflBoxKey(game.id))) ?? null;
}

/** Draws the board's games one at a time, so the page answers clicks between them. */
function scheduleNflDraws(): void {
  if (nflDrawTimer || currentSport() !== 'nfl' || feedTab !== 'projections') return;
  nflDrawTimer = setTimeout(() => {
    nflDrawTimer = null;
    if (currentSport() !== 'nfl' || feedTab !== 'projections') return;
    const game = nextNflDraw();
    if (!game) return;
    try {
      const box = playNflGame(game);
      if (box) nflBoxes.set(nflBoxKey(game.id), box);
    } catch {
      // A game that fails to draw keeps its published projection on the board.
    }
    if (!nflBoxes.has(nflBoxKey(game.id))) return;
    if (nflProj.eventId === game.id) {
      if (nflProj.line === '' || nflProj.autoLine) nflProj = { ...nflProj, line: nflOpenedLine(), autoLine: true };
      paintNflProjections();
    } else {
      paintNflBoard();
      const chip = projectionsRoot?.querySelector<HTMLElement>(`[data-nflp-game="${CSS.escape(game.id)}"] .game-row-head`);
      if (chip && !chip.querySelector('.ready-dot')) chip.insertAdjacentHTML('beforeend', '<span class="ready-dot" title="10,000 simulations drawn" aria-label="Simulated">✓</span>');
    }
    scheduleNflDraws();
  }, 40);
}

function nflOpenedLine(): string {
  const projView = nflProjView();
  const opened = projView ? openedPlayer(projView) : null;
  return projView && opened ? nflDefaultLine(projView, opened.game, opened.player, nflProj.market) : '';
}

/** Handles a click on the NFL Projections page. True when the click was the page's. */
function onNflProjectionClick(target: Element): boolean {
  if (!target.closest('.nflp-page')) return false;
  const gameChip = target.closest('button[data-nflp-game]');
  if (gameChip instanceof HTMLButtonElement) {
    const id = gameChip.dataset.nflpGame ?? '';
    nflProj = { ...nflProj, scope: id || null, expanded: false };
    paintNflProjections();
    projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-nflp-game="${CSS.escape(id)}"]`)?.focus();
    stopNflDraws();
    scheduleNflDraws();
    return true;
  }
  const marketButton = target.closest('button[data-nflp-market]');
  if (marketButton instanceof HTMLButtonElement) {
    const market = marketButton.dataset.nflpMarket ?? '';
    if (!isNflBoardMarket(market)) return true;
    const inDetail = Boolean(marketButton.closest('.nflp-detail'));
    nflProj = { ...nflProj, market, bar: null, expanded: false };
    const projView = nflProjView();
    const opened = projView ? openedPlayer(projView) : null;
    if (opened && projView) {
      const position = opened.player.position as NflPosition;
      const covers = ['QB', 'RB', 'WR', 'TE'].includes(position) && marketsFor(position).includes(market);
      nflProj = covers ? { ...nflProj, line: nflDefaultLine(projView, opened.game, opened.player, market), autoLine: true } : { ...nflProj, eventId: null, athleteId: null };
    }
    paintNflProjections();
    projectionsRoot?.querySelector<HTMLButtonElement>(`${inDetail ? '.nflp-detail ' : '.projection-controls '}button[data-nflp-market="${CSS.escape(market)}"]`)?.focus();
    return true;
  }
  const sortButton = target.closest('button[data-nflp-sort]');
  if (sortButton instanceof HTMLButtonElement) {
    const sort = sortButton.dataset.nflpSort ?? '';
    if (isNflBoardSort(sort)) {
      nflProj = { ...nflProj, sort };
      paintNflBoard();
      projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-nflp-sort="${sort}"]`)?.focus();
    }
    return true;
  }
  if (target.closest('button[data-nflp-more]')) {
    nflProj = { ...nflProj, expanded: true };
    paintNflBoard();
    return true;
  }
  const playerButton = target.closest('button[data-nflp-player]');
  if (playerButton instanceof HTMLButtonElement) {
    const athleteId = playerButton.dataset.nflpPlayer ?? '';
    const eventId = playerButton.dataset.nflpEvent ?? '';
    const game = nflSlate ? nflGameById(nflSlate, eventId) : null;
    const player = game?.sim?.players.find((item) => item.id === athleteId);
    const projView = nflProjView();
    if (!game || !player || !projView) return true;
    nflProj = { ...nflProj, eventId, athleteId, bar: null, side: 'over', odds: '' };
    nflProj = { ...nflProj, line: nflDefaultLine(projView, game, player, nflProj.market), autoLine: true };
    paintNflProjections();
    projectionsRoot?.querySelector('.nflp-detail')?.scrollIntoView({ block: 'start' });
    projectionsRoot?.querySelector<HTMLButtonElement>('[data-nflp-close]')?.focus({ preventScroll: true });
    stopNflDraws();
    scheduleNflDraws();
    return true;
  }
  if (target.closest('button[data-nflp-close]')) {
    const id = nflProj.athleteId;
    nflProj = { ...nflProj, eventId: null, athleteId: null, bar: null };
    paintNflProjections();
    if (id) projectionsRoot?.querySelector<HTMLButtonElement>(`button[data-nflp-player="${CSS.escape(id)}"]`)?.focus();
    return true;
  }
  const nudge = target.closest('button[data-nflp-nudge]');
  if (nudge instanceof HTMLButtonElement) {
    const step = nudge.dataset.nflpNudge ?? '';
    let line: string;
    if (step === 'projection') line = nflOpenedLine();
    else {
      const current = validNflLine(nflProj.line) ?? 0;
      line = String(Math.max(nflProj.market === 'rush_yds' ? -10 : 0, Math.round((current + Number(step)) * 2) / 2));
    }
    nflProj = { ...nflProj, line, autoLine: false };
    const input = projectionsRoot?.querySelector<HTMLInputElement>('[data-nflp-line]');
    if (input) input.value = line;
    paintNflLine();
    return true;
  }
  const bar = target.closest('[data-history-bar]');
  if (bar instanceof Element) {
    const index = Number(bar.getAttribute('data-history-bar'));
    nflProj = { ...nflProj, bar: nflProj.bar === index ? null : index };
    paintNflLine();
    projectionsRoot?.querySelector<HTMLElement>(`[data-history-bar="${index}"]`)?.focus();
    return true;
  }
  return false;
}

/** Handles typing on the NFL Projections page. True when the event was the page's. */
function onNflProjectionEdit(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement) || !target.closest('.nflp-page')) return false;
  if (target.matches('[data-nflp-search]')) {
    nflProj = { ...nflProj, query: target.value, expanded: false };
    paintNflBoard();
    return true;
  }
  if (!target.closest('[data-nflp-form]')) return true;
  if (target.matches('[data-nflp-line]')) nflProj = { ...nflProj, line: target.value, autoLine: false };
  else if (target.matches('[data-nflp-odds]')) nflProj = { ...nflProj, odds: target.value };
  else if (target.matches('[data-nflp-side]') && target.checked) nflProj = { ...nflProj, side: target.value === 'under' ? 'under' : 'over' };
  paintNflLine();
  return true;
}

function nflGame(id: string): FeedGame | null {
  return nflSlate ? [...nflSlate.games, ...nflSlate.later].find((game) => game.id === id) ?? null : null;
}

function showNflBox(game: FeedGame, box: NflBoxResult): void {
  if (!boxRoot) return;
  nflView = { game, box };
  nflPanelPlayer = null;
  syncNflPanel();
  boxRoot.innerHTML = renderNflBox(game, box, new Date());
  applyHiddenSections(boxRoot);
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = false;
  window.scrollTo(0, 0);
  boxRoot.querySelector<HTMLButtonElement>('[data-nfl-back]')?.focus();
}

/** Plays the game's published plan on the page, as the NBA Simulate does, and opens its box score. */
async function onNflSimulate(button: HTMLButtonElement): Promise<void> {
  const id = button.dataset.nflSimulate ?? '';
  const game = nflGame(id);
  if (!game || nflRunning || currentSport() !== 'nfl') return;
  const key = `${nflSlate?.generated_at ?? ''}:${id}`;
  const cached = nflBoxes.get(key);
  if (cached) {
    showNflBox(game, cached);
    return;
  }
  nflRunning = true;
  button.disabled = true;
  const screen = openSimClock(game);
  paintSimClock(screen, 0.15);
  try {
    // Let the clock paint before the draws hold the page.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const box = playNflGame(game);
    if (!box) throw new Error('This game has no simulation yet. It is added at the next refresh.');
    paintSimClock(screen, 1);
    nflBoxes.set(key, box);
    if (currentSport() === 'nfl') showNflBox(game, box);
  } catch (error) {
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = error instanceof Error ? error.message : 'Simulation failed. Retry.';
    button.after(status);
  } finally {
    closeSimClock(screen);
    nflRunning = false;
    if (button.isConnected) button.disabled = false;
  }
}

function closeNflBox(): void {
  const id = boxRoot?.querySelector<HTMLElement>('[data-nfl-event]')?.dataset.nflEvent ?? '';
  nflPanelPlayer = null;
  syncNflPanel();
  nflView = null;
  if (stageFrame) stageFrame.hidden = true;
  const games = gamesFrame();
  if (games) games.hidden = false;
  boxRoot?.replaceChildren();
  if (id) slateRoot?.querySelector<HTMLButtonElement>(`[data-nfl-simulate="${CSS.escape(id)}"]`)?.focus();
}

/** Handles a click inside the NFL box score or its player sheet. True when the click was the panel's. */
function onNflPanelClick(target: Element): boolean {
  const player = target.closest('button[data-nfl-athlete]');
  if (player instanceof HTMLButtonElement) {
    const id = player.dataset.nflAthlete ?? '';
    if (!id || !nflView) return true;
    if (nflPanelPlayer === id) {
      closeNflPanel();
      return true;
    }
    const found = findNflPlayer(nflView.game, id);
    nflPanelPlayer = found ? id : null;
    nflForm = found ? defaultNflForm(nflView.box, found.player) : null;
    syncNflPanel();
    if (nflPanelPlayer) document.getElementById(`${nflPanelTab}-tab`)?.focus();
    return true;
  }
  if (!nflPanelPlayer || !target.closest('[data-nfl-panel], .panel-fallback')) return false;
  if (target.closest('[data-close]')) {
    closeNflPanel();
    return true;
  }
  const tab = target.closest('[data-panel-tab]');
  if (tab instanceof HTMLButtonElement) {
    nflPanelTab = tab.dataset.panelTab === 'props' ? 'props' : 'forecast';
    syncNflPanel();
    document.getElementById(`${nflPanelTab}-tab`)?.focus();
    return true;
  }
  const market = target.closest('button[data-nfl-market]');
  if (market instanceof HTMLButtonElement && nflView) {
    const value = market.dataset.nflMarket ?? '';
    const found = findNflPlayer(nflView.game, nflPanelPlayer);
    if (!isNflMarket(value) || !found) return true;
    nflForm = { ...defaultNflForm(nflView.box, found.player, value), side: nflForm?.side ?? 'over', odds: nflForm?.odds ?? '' };
    syncNflPanel();
    playerFrame?.querySelector<HTMLButtonElement>(`button[data-nfl-market="${CSS.escape(value)}"]`)?.focus();
    return true;
  }
  const nudge = target.closest('button[data-nfl-nudge]');
  if (nudge instanceof HTMLButtonElement && nflView && nflForm) {
    const found = findNflPlayer(nflView.game, nflPanelPlayer);
    if (!found) return true;
    const step = nudge.dataset.nflNudge ?? '';
    let line: string;
    if (step === 'median') line = defaultNflLine(nflMarketValues(nflView.box, found.player, nflForm.market), nflForm.market);
    else {
      const current = Number(nflForm.line);
      const base = nflForm.line.trim() === '' || !Number.isFinite(current) ? 0 : current;
      line = String(Math.max(nflForm.market === 'rush_yds' ? -10 : 0, Math.round((base + Number(step)) * 2) / 2));
    }
    nflForm = { ...nflForm, line };
    const input = playerFrame?.querySelector<HTMLInputElement>('[data-nfl-prop-line]');
    if (input) input.value = line;
    paintNflPropResults();
    return true;
  }
  return false;
}

function readNflForm(): void {
  if (!nflForm) return;
  const line = playerFrame?.querySelector<HTMLInputElement>('[data-nfl-prop-line]');
  const odds = playerFrame?.querySelector<HTMLInputElement>('[data-nfl-prop-odds]');
  const side = playerFrame?.querySelector<HTMLInputElement>('[data-nfl-prop-side]:checked');
  nflForm = { ...nflForm, line: line?.value ?? nflForm.line, odds: odds?.value ?? nflForm.odds, side: side?.value === 'under' ? 'under' : 'over' };
}

function paintNflPropResults(): void {
  if (!nflView || !nflPanelPlayer || !nflForm) return;
  const found = findNflPlayer(nflView.game, nflPanelPlayer);
  const results = playerFrame?.querySelector<HTMLElement>('[data-nfl-prop-results]');
  if (!found || !results) return;
  results.innerHTML = renderNflPropResults(nflView.box, found.player, nflForm);
}

/** Opens, refreshes or closes the NFL player sheet in the same frame the NBA sheet uses. */
function syncNflPanel(): void {
  if (!desk || !panelBody) return;
  if (!nflView || nflPanelPlayer === null) {
    desk.classList.remove('panel-open');
    if (playerFrame) playerFrame.hidden = true;
    panelBody.replaceChildren();
    return;
  }
  const found = findNflPlayer(nflView.game, nflPanelPlayer);
  if (found && (!nflForm || !nflMarketValues(nflView.box, found.player, nflForm.market).length && nflForm.market !== 'td')) nflForm = defaultNflForm(nflView.box, found.player);
  if (playerFrame) playerFrame.hidden = false;
  desk.classList.add('panel-open');
  panelBody.innerHTML = renderNflPlayerPanel(nflView.game, nflView.box, nflPanelPlayer, nflPanelTab, nflForm ?? { market: 'rec_yds', side: 'over', line: '', odds: '' });
  applyHiddenSections(panelBody);
}

function closeNflPanel(): void {
  const id = nflPanelPlayer;
  nflPanelPlayer = null;
  syncNflPanel();
  if (id) boxRoot?.querySelector<HTMLButtonElement>(`button[data-nfl-athlete="${CSS.escape(id)}"]`)?.focus();
}

async function showEsports(): Promise<void> {
  const token = openFeed('Esports', true);
  if (token === null) return;
  let text: string | null = null;
  try {
    text = await getData('esports.json');
  } catch {
    text = null;
  }
  if (token !== feedToken || currentSport() !== 'esports' || !slateRoot) return;
  const parsed = text ? parseEsportsDocument(text) : null;
  if (!parsed) {
    slateRoot.innerHTML = '<p class="state" role="alert">Esports slate could not be loaded. <button data-retry>Retry</button></p>';
    if (desk) desk.dataset.mode = 'sport';
    return;
  }
  if (espDoc?.generated_at !== parsed.generated_at) espBoxes.clear();
  espDoc = parsed;
  paintEsports();
}

/** Repaints the esports desk: the match cards, or the projections board. */
function paintEsports(): void {
  if (!slateRoot || !espDoc || currentSport() !== 'esports') return;
  slateRoot.innerHTML = feedTab === 'projections' ? renderEsportsBoard(espDoc, espBoard) : renderEsportsGames(espDoc, new Date(), espTitle);
  if (desk) desk.dataset.mode = 'sport';
  markDeskTabs();
}

/** Repaints the board and puts the caret back in the field that was being typed in. */
function paintEsportsBoard(): void {
  const active = document.activeElement;
  const field = active instanceof HTMLInputElement && slateRoot?.contains(active) ? (active.matches('[data-espb-line]') ? '[data-espb-line]' : active.matches('[data-espb-search]') ? '[data-espb-search]' : null) : null;
  const caret = field && active instanceof HTMLInputElement ? active.selectionStart : null;
  paintEsports();
  if (!field) return;
  const input = slateRoot?.querySelector<HTMLInputElement>(field);
  if (!input) return;
  input.focus();
  if (caret !== null) {
    try {
      input.setSelectionRange(caret, caret);
    } catch {
      // Inputs without a text selection keep the focus only.
    }
  }
}

/** Every esports click: the title filter, Simulate, the box score, and the projections board. */
function onEsportsClick(target: Element): boolean {
  if (currentSport() !== 'esports' || !espDoc) return false;
  const simulate = target.closest('button[data-esp-simulate]');
  if (simulate instanceof HTMLButtonElement) {
    if (!simulate.disabled) void onEsportsSimulate(simulate);
    return true;
  }
  if (target.closest('[data-esp-back]')) {
    closeEsportsBox();
    return true;
  }
  const open = target.closest<HTMLElement>('[data-esp-open]');
  if (open) {
    espBoard = openEsportsPlayer(espDoc, open.dataset.espOpen ?? '', espBoard);
    leaveEsportsBox();
    feedTab = 'projections';
    paintEsports();
    window.scrollTo(0, 0);
    slateRoot?.querySelector('.espb-detail')?.scrollIntoView({ block: 'nearest' });
    return true;
  }
  const title = target.closest<HTMLElement>('[data-esp-title]');
  if (title && slateRoot?.contains(title)) {
    const value = title.dataset.espTitle;
    espTitle = isTitleName(value) ? value : null;
    paintEsports();
    slateRoot.querySelector<HTMLButtonElement>(`[data-esp-title="${CSS.escape(value ?? '')}"]`)?.focus();
    return true;
  }
  if (feedTab !== 'projections' || !slateRoot?.contains(target)) return false;
  const next = esportsBoardClick(target, espBoard, espDoc);
  if (!next) return false;
  const opened = next.player !== null && next.player !== espBoard.player;
  espBoard = next;
  paintEsportsBoard();
  if (opened) slateRoot.querySelector('.espb-detail')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  return true;
}

function onEsportsInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement) || currentSport() !== 'esports' || feedTab !== 'projections') return false;
  if (target.matches('[data-espb-search]')) {
    espBoard = { ...espBoard, query: target.value };
    paintEsportsBoard();
    return true;
  }
  if (target.matches('[data-espb-line]')) {
    if (!target.value.trim() || parseEsportsLine(target.value) === null) return true;
    espBoard = { ...espBoard, line: target.value.trim() };
    paintEsportsBoard();
    return true;
  }
  return false;
}

function showEsportsBox(game: EsportsGame, sim: SimMatch): void {
  if (!boxRoot) return;
  espView = { game, sim };
  boxRoot.innerHTML = renderEsportsBox(game, sim);
  applyHiddenSections(boxRoot);
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = false;
  window.scrollTo(0, 0);
  boxRoot.querySelector<HTMLButtonElement>('[data-esp-back]')?.focus();
}

/** Plays the match 10,000 times on the page, as the other leagues' Simulate does, and opens its box score. */
async function onEsportsSimulate(button: HTMLButtonElement): Promise<void> {
  const key = button.dataset.espSimulate ?? '';
  const game = findEsportsGame(espDoc, key);
  if (!game || !espDoc || espRunning) return;
  const cached = espBoxes.get(key);
  if (cached) {
    showEsportsBox(game, cached);
    return;
  }
  espRunning = true;
  button.disabled = true;
  const [left, right] = game.match.teams;
  const screen = openSimClock({ away: { abbreviation: left, name: left }, home: { abbreviation: right, name: right } });
  paintSimClock(screen, 0.15);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sim = simulateMatch(espDoc, game.title, game.match);
    paintSimClock(screen, 1);
    espBoxes.set(key, sim);
    if (currentSport() === 'esports') showEsportsBox(game, sim);
  } catch (error) {
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = error instanceof Error ? error.message : 'Simulation failed. Retry.';
    button.after(status);
  } finally {
    closeSimClock(screen);
    espRunning = false;
    if (button.isConnected) button.disabled = false;
  }
}

function leaveEsportsBox(): void {
  espView = null;
  if (stageFrame) stageFrame.hidden = true;
  const games = gamesFrame();
  if (games) games.hidden = false;
  boxRoot?.replaceChildren();
}

function closeEsportsBox(): void {
  const key = boxRoot?.querySelector<HTMLElement>('[data-esp-event]')?.dataset.espEvent ?? '';
  leaveEsportsBox();
  if (key) slateRoot?.querySelector<HTMLButtonElement>(`[data-esp-simulate="${CSS.escape(key)}"]`)?.focus();
}

async function showNhl(): Promise<void> {
  const token = openFeed('NHL', true);
  if (token === null) return;
  let text: string | null = null;
  try {
    // A page opened on NHL may not have read the bets of the day yet.
    [text] = await Promise.all([getData('nhl.json'), daily ? null : loadDaily()]);
  } catch {
    text = null;
  }
  if (token !== feedToken || currentSport() !== 'nhl' || !slateRoot) return;
  const parsed = text ? parseNhlSlate(text) : null;
  if (!parsed) {
    slateRoot.innerHTML = '<p class="state" role="alert">NHL slate could not be loaded. <button data-retry>Retry</button></p>';
    if (desk) desk.dataset.mode = 'sport';
    return;
  }
  nhlSlate = parsed;
  paintNhl();
}

/** Repaints the NHL desk from the loaded slate: the bets of the day, then the game cards or the projections board. */
function paintNhl(): void {
  if (!slateRoot || !nhlSlate || currentSport() !== 'nhl') return;
  const now = new Date();
  const daily = leagueDailyMarkup('nhl', [...nhlSlate.games, ...nhlSlate.later], now);
  slateRoot.innerHTML = `${daily}${feedTab === 'projections' ? renderNhlProps(nhlSlate, nhlProps, now) : renderNhlSlate(nhlSlate, now)}`;
  if (desk) desk.dataset.mode = 'sport';
  markDeskTabs();
}

/** Repaints the NHL projections tab and puts the caret back in the field that was being typed in. */
function paintNhlProps(): void {
  const active = document.activeElement;
  const field = active instanceof HTMLInputElement && slateRoot?.contains(active) ? (active.matches('[data-nhlp-line]') ? '[data-nhlp-line]' : active.matches('[data-nhlp-search]') ? '[data-nhlp-search]' : null) : null;
  const caret = field && active instanceof HTMLInputElement ? active.selectionStart : null;
  paintNhl();
  if (!field) return;
  const input = slateRoot?.querySelector<HTMLInputElement>(field);
  if (!input) return;
  input.focus();
  if (caret !== null) {
    try {
      input.setSelectionRange(caret, caret);
    } catch {
      // Inputs without a text selection keep the focus only.
    }
  }
}

function onNhlPropsClick(target: Element): boolean {
  if (currentSport() !== 'nhl' || feedTab !== 'projections' || !slateRoot?.contains(target)) return false;
  const next = nhlPropsClick(target, nhlProps, nhlSlate);
  if (!next) return false;
  const opened = next.player !== null && next.player !== nhlProps.player;
  nhlProps = next;
  paintNhlProps();
  if (opened) slateRoot.querySelector('.nhlp-detail')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  return true;
}

function onNhlPropsInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement) || currentSport() !== 'nhl' || feedTab !== 'projections') return false;
  if (target.matches('[data-nhlp-search]')) {
    nhlProps = { ...nhlProps, query: target.value };
    paintNhlProps();
    return true;
  }
  if (target.matches('[data-nhlp-line]')) {
    // A half-typed line ("1.") waits; a whole one regrades the chart and the board.
    if (!target.value.trim() || parseNhlLine(target.value) === null) return true;
    nhlProps = { ...nhlProps, line: target.value.trim() };
    paintNhlProps();
    return true;
  }
  return false;
}

/** The Games/Projections tabs for a feed sport. */
function navigateFeedTab(mode: 'games' | 'projections'): void {
  if (!FEED_PROJECTION_SPORTS.has(currentSport())) return;
  feedTab = mode;
  markDeskTabs();
  if (currentSport() === 'nhl') {
    if (nhlView) leaveNhlBox();
    if (nhlSlate) paintNhl();
    else void showNhl();
  }
  if (currentSport() === 'nfl') showNflTab();
  if (currentSport() === 'esports') {
    if (espView) leaveEsportsBox();
    if (espDoc) paintEsports();
    else void showEsports();
  }
}

function nhlGame(id: string): NhlFeedGame | null {
  return nhlSlate ? [...nhlSlate.games, ...nhlSlate.later].find((game) => game.id === id) ?? null : null;
}

function showNhlBox(game: NhlFeedGame, box: NhlBoxResult): void {
  if (!boxRoot) return;
  nhlView = { game, box };
  nhlPanelPlayer = null;
  syncNhlPanel();
  boxRoot.innerHTML = renderNhlBox(game, box, new Date());
  applyHiddenSections(boxRoot);
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = false;
  window.scrollTo(0, 0);
  boxRoot.querySelector<HTMLButtonElement>('[data-nhl-back]')?.focus();
}

/** Plays the game's published plan on the page, as the NFL and NBA Simulate do, and opens its box score. */
async function onNhlSimulate(button: HTMLButtonElement): Promise<void> {
  const id = button.dataset.nhlSimulate ?? '';
  const game = nhlGame(id);
  if (!game || nhlRunning || currentSport() !== 'nhl') return;
  const key = `${nhlSlate?.generated_at ?? ''}:${id}`;
  const cached = nhlBoxes.get(key);
  if (cached) {
    showNhlBox(game, cached);
    return;
  }
  nhlRunning = true;
  button.disabled = true;
  const screen = openSimClock(game);
  paintSimClock(screen, 0.15);
  try {
    // Let the clock paint before the draws hold the page.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const box = playNhlGame(game);
    if (!box) throw new Error('This game has no simulation yet. It is added at the next refresh.');
    paintSimClock(screen, 1);
    nhlBoxes.set(key, box);
    if (currentSport() === 'nhl') showNhlBox(game, box);
  } catch (error) {
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = error instanceof Error ? error.message : 'Simulation failed. Retry.';
    button.after(status);
  } finally {
    closeSimClock(screen);
    nhlRunning = false;
    if (button.isConnected) button.disabled = false;
  }
}

/** Puts the NHL games back in place of the box score and its player sheet. */
function leaveNhlBox(): void {
  nhlPanelPlayer = null;
  syncNhlPanel();
  nhlView = null;
  if (stageFrame) stageFrame.hidden = true;
  const games = gamesFrame();
  if (games) games.hidden = false;
  boxRoot?.replaceChildren();
}

function closeNhlBox(): void {
  const id = boxRoot?.querySelector<HTMLElement>('[data-nhl-event]')?.dataset.nhlEvent ?? '';
  leaveNhlBox();
  if (id) slateRoot?.querySelector<HTMLButtonElement>(`[data-nhl-simulate="${CSS.escape(id)}"]`)?.focus();
}

/** Handles a click inside the NHL box score or its player sheet. True when the click was the panel's. */
function onNhlPanelClick(target: Element): boolean {
  const player = target.closest('button[data-nhl-athlete]');
  if (player instanceof HTMLButtonElement) {
    const id = player.dataset.nhlAthlete ?? '';
    if (!id || !nhlView) return true;
    if (nhlPanelPlayer === id) {
      closeNhlPanel();
      return true;
    }
    const found = findNhlPlayer(nhlView.game, id);
    nhlPanelPlayer = found ? id : null;
    nhlForm = found ? defaultNhlForm(nhlView.box, found) : null;
    syncNhlPanel();
    if (nhlPanelPlayer) document.getElementById(`${nhlPanelTab}-tab`)?.focus();
    return true;
  }
  if (!nhlPanelPlayer || !target.closest('[data-nhl-panel], .panel-fallback')) return false;
  if (target.closest('[data-close]')) {
    closeNhlPanel();
    return true;
  }
  const tab = target.closest('[data-panel-tab]');
  if (tab instanceof HTMLButtonElement) {
    nhlPanelTab = tab.dataset.panelTab === 'props' ? 'props' : 'forecast';
    syncNhlPanel();
    document.getElementById(`${nhlPanelTab}-tab`)?.focus();
    return true;
  }
  const market = target.closest('button[data-nhl-market]');
  if (market instanceof HTMLButtonElement && nhlView) {
    const value = market.dataset.nhlMarket ?? '';
    const found = findNhlPlayer(nhlView.game, nhlPanelPlayer);
    if (!isNhlMarket(value) || !found) return true;
    nhlForm = { ...defaultNhlForm(nhlView.box, found, value), side: nhlForm?.side ?? 'over', odds: nhlForm?.odds ?? '' };
    syncNhlPanel();
    playerFrame?.querySelector<HTMLButtonElement>(`button[data-nhl-market="${CSS.escape(value)}"]`)?.focus();
    return true;
  }
  const nudge = target.closest('button[data-nhl-nudge]');
  if (nudge instanceof HTMLButtonElement && nhlView && nhlForm) {
    const found = findNhlPlayer(nhlView.game, nhlPanelPlayer);
    if (!found) return true;
    const step = nudge.dataset.nhlNudge ?? '';
    let line: string;
    if (step === 'median') line = defaultNhlLine(nhlMarketValues(nhlView.box, found, nhlForm.market));
    else {
      const current = Number(nhlForm.line);
      const base = nhlForm.line.trim() === '' || !Number.isFinite(current) ? 0 : current;
      line = String(Math.max(0, Math.round((base + Number(step)) * 2) / 2));
    }
    nhlForm = { ...nhlForm, line };
    const input = playerFrame?.querySelector<HTMLInputElement>('[data-nhl-prop-line]');
    if (input) input.value = line;
    paintNhlPropResults();
    return true;
  }
  return false;
}

function readNhlForm(): void {
  if (!nhlForm) return;
  const line = playerFrame?.querySelector<HTMLInputElement>('[data-nhl-prop-line]');
  const odds = playerFrame?.querySelector<HTMLInputElement>('[data-nhl-prop-odds]');
  const side = playerFrame?.querySelector<HTMLInputElement>('[data-nhl-prop-side]:checked');
  nhlForm = { ...nhlForm, line: line?.value ?? nhlForm.line, odds: odds?.value ?? nhlForm.odds, side: side?.value === 'under' ? 'under' : 'over' };
}

function paintNhlPropResults(): void {
  if (!nhlView || !nhlPanelPlayer || !nhlForm) return;
  const found = findNhlPlayer(nhlView.game, nhlPanelPlayer);
  const results = playerFrame?.querySelector<HTMLElement>('[data-nhl-prop-results]');
  if (!found || !results) return;
  results.innerHTML = renderNhlPropResults(nhlView.box, found, nhlForm);
}

/** Opens, refreshes or closes the NHL player sheet in the same frame the NBA and NFL sheets use. */
function syncNhlPanel(): void {
  if (!desk || !panelBody) return;
  if (!nhlView || nhlPanelPlayer === null) {
    desk.classList.remove('panel-open');
    if (playerFrame) playerFrame.hidden = true;
    panelBody.replaceChildren();
    return;
  }
  const found = findNhlPlayer(nhlView.game, nhlPanelPlayer);
  if (found && !nhlForm) nhlForm = defaultNhlForm(nhlView.box, found);
  if (playerFrame) playerFrame.hidden = false;
  desk.classList.add('panel-open');
  panelBody.innerHTML = renderNhlPlayerPanel(nhlView.game, nhlView.box, nhlPanelPlayer, nhlPanelTab, nhlForm ?? { market: 'shots', side: 'over', line: '', odds: '' });
  applyHiddenSections(panelBody);
}

function closeNhlPanel(): void {
  const id = nhlPanelPlayer;
  nhlPanelPlayer = null;
  syncNhlPanel();
  if (id) boxRoot?.querySelector<HTMLButtonElement>(`button[data-nhl-athlete="${CSS.escape(id)}"]`)?.focus();
}

async function showCbb(): Promise<void> {
  const token = openFeed('college basketball');
  if (token === null) return;
  let text: string | null = null;
  try {
    [text] = await Promise.all([getData('cbb.json'), daily ? null : loadDaily()]);
  } catch {
    text = null;
  }
  if (token !== feedToken || currentSport() !== 'cbb' || !slateRoot) return;
  const parsed = text ? parseCbbSlate(text) : null;
  if (!parsed) {
    slateRoot.innerHTML = '<p class="state" role="alert">College basketball slate could not be loaded. <button data-retry>Retry</button></p>';
    if (desk) desk.dataset.mode = 'sport';
    return;
  }
  cbbSlate = parsed;
  const now = new Date();
  slateRoot.innerHTML = `${leagueDailyMarkup('cbb', [...parsed.games, ...parsed.later], now)}${renderCbbSlate(parsed, now)}`;
  if (desk) desk.dataset.mode = 'sport';
}

function cbbCard(id: string): CbbCard | null {
  return cbbSlate ? [...cbbSlate.games, ...cbbSlate.later].find((card) => card.id === id) ?? null : null;
}

function showCbbBox(card: CbbCard, box: CbbBoxResult): void {
  if (!boxRoot) return;
  cbbView = { card, box };
  cbbPanelPlayer = null;
  syncCbbPanel();
  boxRoot.innerHTML = renderCbbBox(card, box);
  applyHiddenSections(boxRoot);
  const games = gamesFrame();
  if (games) games.hidden = true;
  if (stageFrame) stageFrame.hidden = false;
  window.scrollTo(0, 0);
  boxRoot.querySelector<HTMLButtonElement>('[data-cbb-back]')?.focus();
}

/** Plays the game's published plan on the page, as the NBA, NFL and NHL Simulate do, and opens its box score. */
async function onCbbSimulate(button: HTMLButtonElement): Promise<void> {
  const id = button.dataset.cbbSimulate ?? '';
  const card = cbbCard(id);
  if (!card || cbbRunning || currentSport() !== 'cbb') return;
  const key = `${cbbSlate?.generated_at ?? ''}:${id}`;
  const cached = cbbBoxes.get(key);
  if (cached) {
    showCbbBox(card, cached);
    return;
  }
  cbbRunning = true;
  button.disabled = true;
  const screen = openSimClock(card);
  paintSimClock(screen, 0.15);
  try {
    // Let the clock paint before the draws hold the page.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const box = playCbbGame(card);
    if (!box) throw new Error('This game has no simulation yet. It is added at the next refresh.');
    paintSimClock(screen, 1);
    cbbBoxes.set(key, box);
    if (currentSport() === 'cbb') showCbbBox(card, box);
  } catch (error) {
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = error instanceof Error ? error.message : 'Simulation failed. Retry.';
    button.after(status);
  } finally {
    closeSimClock(screen);
    cbbRunning = false;
    if (button.isConnected) button.disabled = false;
  }
}

/** Puts the college basketball games back in place of the box score and its player sheet. */
function leaveCbbBox(): void {
  cbbPanelPlayer = null;
  syncCbbPanel();
  cbbView = null;
  if (stageFrame) stageFrame.hidden = true;
  const games = gamesFrame();
  if (games) games.hidden = false;
  boxRoot?.replaceChildren();
}

function closeCbbBox(): void {
  const id = boxRoot?.querySelector<HTMLElement>('[data-cbb-event]')?.dataset.cbbEvent ?? '';
  leaveCbbBox();
  if (id) slateRoot?.querySelector<HTMLButtonElement>(`[data-cbb-simulate="${CSS.escape(id)}"]`)?.focus();
}

/** Handles a click inside the college basketball box score or its player sheet. True when the click was the panel's. */
function onCbbPanelClick(target: Element): boolean {
  const player = target.closest('button[data-cbb-athlete]');
  if (player instanceof HTMLButtonElement) {
    const id = player.dataset.cbbAthlete ?? '';
    if (!id || !cbbView) return true;
    if (cbbPanelPlayer === id) {
      closeCbbPanel();
      return true;
    }
    const found = findCbbPlayer(cbbView.card, id);
    cbbPanelPlayer = found ? id : null;
    cbbForm = found ? defaultCbbForm(cbbView.box, found, cbbForm?.market ?? 'pts') : null;
    syncCbbPanel();
    if (cbbPanelPlayer) document.getElementById(`${cbbPanelTab}-tab`)?.focus();
    return true;
  }
  if (!cbbPanelPlayer || !target.closest('[data-cbb-panel], .panel-fallback')) return false;
  if (target.closest('[data-close]')) {
    closeCbbPanel();
    return true;
  }
  const tab = target.closest('[data-panel-tab]');
  if (tab instanceof HTMLButtonElement) {
    cbbPanelTab = tab.dataset.panelTab === 'props' ? 'props' : 'forecast';
    syncCbbPanel();
    document.getElementById(`${cbbPanelTab}-tab`)?.focus();
    return true;
  }
  const market = target.closest('button[data-cbb-market]');
  if (market instanceof HTMLButtonElement && cbbView) {
    const value = market.dataset.cbbMarket ?? '';
    const found = findCbbPlayer(cbbView.card, cbbPanelPlayer);
    if (!isCbbMarket(value) || !found) return true;
    cbbForm = { ...defaultCbbForm(cbbView.box, found, value), side: cbbForm?.side ?? 'over', odds: cbbForm?.odds ?? '' };
    syncCbbPanel();
    playerFrame?.querySelector<HTMLButtonElement>(`button[data-cbb-market="${CSS.escape(value)}"]`)?.focus();
    return true;
  }
  const nudge = target.closest('button[data-cbb-nudge]');
  if (nudge instanceof HTMLButtonElement && cbbView && cbbForm) {
    const found = findCbbPlayer(cbbView.card, cbbPanelPlayer);
    if (!found) return true;
    const step = nudge.dataset.cbbNudge ?? '';
    let line: string;
    if (step === 'median') line = defaultCbbLine(cbbMarketValues(cbbView.box, found, cbbForm.market));
    else {
      const current = Number(cbbForm.line);
      const base = cbbForm.line.trim() === '' || !Number.isFinite(current) ? 0 : current;
      line = String(Math.max(0, Math.round((base + Number(step)) * 2) / 2));
    }
    cbbForm = { ...cbbForm, line };
    const input = playerFrame?.querySelector<HTMLInputElement>('[data-cbb-prop-line]');
    if (input) input.value = line;
    paintCbbPropResults();
    return true;
  }
  return false;
}

function readCbbForm(): void {
  if (!cbbForm) return;
  const line = playerFrame?.querySelector<HTMLInputElement>('[data-cbb-prop-line]');
  const odds = playerFrame?.querySelector<HTMLInputElement>('[data-cbb-prop-odds]');
  const side = playerFrame?.querySelector<HTMLInputElement>('[data-cbb-prop-side]:checked');
  cbbForm = { ...cbbForm, line: line?.value ?? cbbForm.line, odds: odds?.value ?? cbbForm.odds, side: side?.value === 'under' ? 'under' : 'over' };
}

function paintCbbPropResults(): void {
  if (!cbbView || !cbbPanelPlayer || !cbbForm) return;
  const found = findCbbPlayer(cbbView.card, cbbPanelPlayer);
  const results = playerFrame?.querySelector<HTMLElement>('[data-cbb-prop-results]');
  if (!found || !results) return;
  results.innerHTML = renderCbbPropResults(cbbView.box, found, cbbForm);
}

/** Opens, refreshes or closes the college basketball player sheet in the same frame the other sheets use. */
function syncCbbPanel(): void {
  if (!desk || !panelBody) return;
  if (!cbbView || cbbPanelPlayer === null) {
    desk.classList.remove('panel-open');
    if (playerFrame) playerFrame.hidden = true;
    panelBody.replaceChildren();
    return;
  }
  const found = findCbbPlayer(cbbView.card, cbbPanelPlayer);
  if (found && !cbbForm) cbbForm = defaultCbbForm(cbbView.box, found);
  if (playerFrame) playerFrame.hidden = false;
  desk.classList.add('panel-open');
  panelBody.innerHTML = renderCbbPlayerPanel(cbbView.card, cbbView.box, cbbPanelPlayer, cbbPanelTab, cbbForm ?? { market: 'pts', side: 'over', line: '', odds: '' });
  applyHiddenSections(panelBody);
}

function closeCbbPanel(): void {
  const id = cbbPanelPlayer;
  cbbPanelPlayer = null;
  syncCbbPanel();
  if (id) boxRoot?.querySelector<HTMLButtonElement>(`button[data-cbb-athlete="${CSS.escape(id)}"]`)?.focus();
}

function applySport(next: Sport): void {
  const changed = next !== sport;
  sport = next;
  try {
    sessionStorage.setItem(SPORT_KEY, next);
  } catch {
    // The switch still follows the click when storage is blocked.
  }
  document.querySelectorAll<HTMLButtonElement>('[data-sport]').forEach((button) => {
    const on = button.dataset.sport === next;
    button.setAttribute('aria-checked', on ? 'true' : 'false');
    button.setAttribute('tabindex', on ? '0' : '-1');
  });
  if (!changed) return;
  feedTab = 'games';
  stopNflDraws();
  if (next === 'nba') {
    feedToken += 1;
    nflView = null;
    nflPanelPlayer = null;
    nhlView = null;
    nhlPanelPlayer = null;
    cbbView = null;
    cbbPanelPlayer = null;
    restoreNbaChrome();
    if (slate && card) {
      const hash = readHash();
      if (hash === '#projections') showProjections();
      else if (hash === '#board') showLegacyBoard();
      else showSlate();
    } else if (nbaFailed) showNbaError();
    else if (slateRoot) slateRoot.innerHTML = '<p class="state" role="status">Loading slate…</p>';
    return;
  }
  if (next === 'esports') {
    void showEsports();
    return;
  }
  if (next === 'nhl') {
    void showNhl();
    return;
  }
  if (next === 'cbb') {
    void showCbb();
    return;
  }
  void showNfl();
}

function readHash(): string {
  try {
    return location.hash;
  } catch {
    return '';
  }
}

/** An old #board link opens Projections on Players. */
function showLegacyBoard(): void {
  projectionMode = 'players';
  showProjections();
}

function navigateDesk(mode: 'games' | 'projections'): void {
  if (currentSport() !== 'nba') return;
  const next = mode === 'projections' ? '#projections' : '';
  try {
    if (location.hash !== next) {
      location.hash = next;
      return;
    }
  } catch {
    // Some hosts have no location object. The click still changes the surface.
  }
  if (mode === 'projections') showProjections();
  else showSlate();
}

document.querySelectorAll<HTMLButtonElement>('[data-desk-tab]').forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.deskTab === 'projections' ? 'projections' : 'games';
    closeSearch();
    closePicks();
    if (currentSport() !== 'nba') navigateFeedTab(tab);
    else navigateDesk(tab);
  });
});

window.addEventListener('hashchange', () => {
  const hash = readHash();
  if (hash === '#picks' || hash === '#search') {
    if (hash === '#picks') openPicks();
    else openSearch();
    return;
  }
  if (currentSport() !== 'nba') return;
  if (!slate || !card) {
    markDeskTabs();
    return;
  }
  if (hash === '#projections') showProjections();
  else if (hash === '#board') showLegacyBoard();
  else showSlate();
});

document.querySelectorAll<HTMLButtonElement>('[data-sport]').forEach((button) => {
  button.addEventListener('click', () => {
    const value = button.dataset.sport;
    closeSearch();
    if (value === 'nba' || value === 'cbb' || value === 'nfl' || value === 'nhl' || value === 'esports') {
      applySport(value);
      // On Picks the sport row narrows the picks to that league; esports has none, so it shows them all.
      if (overlay === 'picks') {
        picksLeague = value === 'esports' ? 'all' : value;
        paintPicks();
      }
    }
  });
});

applyTheme(themeFromStorage(storedTheme(), window.matchMedia('(prefers-color-scheme: light)').matches));
bindTheme();
applyLayout(storedLayout());
bindLayout();
applySport(storedSport());
void load();


// Search: one page over every league's loaded card. It sits beside the desk, so closing it leaves the desk as it was.
const searchRoot = document.querySelector<HTMLElement>('#search');
const searchToggle = document.querySelector<HTMLButtonElement>('[data-search-toggle]');
let searchOpen = false;
let searchState: SearchState = initialSearchState();
let searchIndex: SearchEntry[] = [];
let searchEsports: EsportsDocument | null = null;
let searchLoad: Promise<void> | null = null;
const searchSimFetches = new Set<string>();

async function loadSearchSources(): Promise<void> {
  const read = async (name: string): Promise<string | null> => {
    try {
      return await getData(name);
    } catch {
      return null;
    }
  };
  const [nhlText, nflText, cbbText, esportsText] = await Promise.all([
    nhlSlate ? null : read('nhl.json'),
    nflSlate ? null : read('nfl.json'),
    cbbSlate ? null : read('cbb.json'),
    searchEsports ? null : read('esports.json'),
  ]);
  // Parsed cards are shared with the league views, so opening a player from here does not refetch or reset them.
  if (!nhlSlate && nhlText) nhlSlate = parseNhlSlate(nhlText);
  if (!nflSlate && nflText) nflSlate = parseFeedSlate(nflText, 'nfl');
  if (!cbbSlate && cbbText) cbbSlate = parseCbbSlate(cbbText);
  if (!searchEsports && esportsText) searchEsports = parseEsportsDocument(esportsText);
}

function rebuildSearchIndex(): void {
  searchIndex = buildSearchIndex({
    nba: slate && card ? { slate, card, sim: (eventId) => cachedSimulation(eventId) } : null,
    nhl: nhlSlate,
    nfl: nflSlate,
    cbb: cbbSlate,
    esports: searchEsports,
  });
}

function paintSearch(): void {
  if (!searchRoot || !searchOpen) return;
  const results = searchRoot.querySelector<HTMLElement>('[data-search-results]');
  if (results && searchLoad === null) {
    results.innerHTML = renderSearchResults(searchIndex, searchState);
    return;
  }
  searchRoot.innerHTML = renderSearch(searchIndex, searchState, searchLoad !== null);
}

/** An opened NBA entry fills in its sim lines from the published draws when this page has not played the game yet. */
function fetchSearchSims(entry: SearchEntry): void {
  if (entry.league !== 'nba' || !slate || !card) return;
  const events = entry.kind === 'team' ? entry.games.map((game) => game.id) : entry.appearances.map((item) => item.game.id);
  for (const eventId of events) {
    if (cachedSimulation(eventId) || searchSimFetches.has(eventId)) continue;
    searchSimFetches.add(eventId);
    const key = simulationKey(eventId, editsFor(eventId));
    void publishedSimulation(eventId).then((result) => {
      if (!result || !card || key !== simulationKey(eventId, editsFor(eventId))) return;
      storeCachedSimulation(key, result);
      rebuildSearchIndex();
      paintSearch();
    });
  }
}

function openSearch(): void {
  if (!searchRoot || !desk || searchOpen) return;
  closePicks();
  searchOpen = true;
  overlay = 'search';
  setOverlayHash('#search');
  desk.hidden = true;
  searchRoot.hidden = false;
  searchToggle?.setAttribute('aria-pressed', 'true');
  markDeskTabs();
  rebuildSearchIndex();
  if (!searchLoad) {
    searchLoad = loadSearchSources().finally(() => {
      searchLoad = null;
      rebuildSearchIndex();
      if (searchOpen && searchRoot) {
        const caret = searchRoot.querySelector<HTMLInputElement>('[data-search-input]');
        const focused = caret !== null && document.activeElement === caret;
        searchRoot.innerHTML = renderSearch(searchIndex, searchState, false);
        if (focused) focusSearchInput();
      }
    });
  }
  searchRoot.innerHTML = renderSearch(searchIndex, searchState, true);
  focusSearchInput();
  window.scrollTo({ top: 0 });
}

function focusSearchInput(): void {
  const input = searchRoot?.querySelector<HTMLInputElement>('[data-search-input]');
  if (!input) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function closeSearch(): void {
  if (!searchOpen || !desk || !searchRoot) return;
  searchOpen = false;
  overlay = null;
  setOverlayHash('');
  searchRoot.hidden = true;
  desk.hidden = false;
  searchToggle?.setAttribute('aria-pressed', 'false');
  markDeskTabs();
}

// Picks: every league's picks of the day in one place. Like Search, it sits beside the desk.
const picksRoot = document.querySelector<HTMLElement>('#picks');
const picksToggle = document.querySelector<HTMLButtonElement>('[data-picks-toggle]');
let picksLoading: Promise<void> | null = null;

/** #picks and #search name the page in the address; leaving it clears them without a new history entry. */
function setOverlayHash(next: '' | '#picks' | '#search'): void {
  try {
    const current = location.hash;
    if (next === current) return;
    if (!next && current !== '#picks' && current !== '#search') return;
    history.replaceState(null, '', `${location.pathname}${location.search}${next}`);
  } catch {
    // Hosts without history keep the page change.
  }
}

function paintPicks(): void {
  if (!picksRoot || overlay !== 'picks') return;
  picksRoot.innerHTML = renderPicksPage(daily, new Date(), picksLeague, picksLoading !== null);
}

function openPicks(): void {
  if (!picksRoot || !desk) return;
  closeSearch();
  overlay = 'picks';
  setOverlayHash('#picks');
  desk.hidden = true;
  picksRoot.hidden = false;
  markDeskTabs();
  paintPicks();
  if (!picksLoading) {
    picksLoading = loadDaily().finally(() => {
      picksLoading = null;
      paintPicks();
      markDeskTabs();
    });
    paintPicks();
  }
  window.scrollTo({ top: 0 });
}

function closePicks(): void {
  if (overlay !== 'picks' || !desk || !picksRoot) return;
  overlay = null;
  setOverlayHash('');
  picksRoot.hidden = true;
  desk.hidden = false;
  markDeskTabs();
}

picksToggle?.addEventListener('click', () => {
  if (overlay === 'picks') return;
  openPicks();
});

picksRoot?.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const chip = target.closest<HTMLButtonElement>('button[data-picks-league]');
  if (!chip) return;
  const next = chip.dataset.picksLeague;
  if (isPicksLeague(next)) {
    picksLeague = next;
    paintPicks();
    picksRoot.querySelector<HTMLButtonElement>(`button[data-picks-league="${next}"]`)?.focus();
  }
});

// Copy a pick's bet, price and book in one line.
document.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>('button[data-copy-pick]');
  if (!button) return;
  const text = button.dataset.copyPick ?? '';
  const done = (ok: boolean) => {
    button.textContent = ok ? 'Copied' : 'Copy failed';
    button.dataset.copied = ok ? 'true' : 'false';
    window.setTimeout(() => {
      button.textContent = 'Copy pick';
      delete button.dataset.copied;
    }, 1600);
  };
  if (!navigator.clipboard?.writeText) {
    done(false);
    return;
  }
  navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
});

// Back to top, once the page has scrolled a fair way.
const toTop = document.querySelector<HTMLButtonElement>('[data-to-top]');
if (toTop) {
  const sync = () => {
    toTop.hidden = window.scrollY < 800;
  };
  window.addEventListener('scroll', sync, { passive: true });
  toTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  sync();
}

// Press / to search from anywhere that is not a text field.
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'))) return;
  event.preventDefault();
  if (searchOpen) focusSearchInput();
  else openSearch();
});

function openNbaPlayer(eventId: string, athleteId: string): void {
  applySport('nba');
  if (!slate || !card) return;
  projectionMode = 'players';
  projectionQuery = '';
  projectionEvent = eventId;
  projectionAthlete = athleteId;
  projectionSelectedBar = null;
  projectionTeammate = null;
  projectionDefenseSlot = null;
  const cached = cachedSimulation(eventId);
  applyDefaultLine(propForm.market, cached?.playerDraws.get(athleteId) ?? null, eventId, athleteId);
  navigateDesk('projections');
  showProjections();
  if (desk?.dataset.mode !== 'projections') return;
  if (!cached && !(running && drawingEvent === eventId)) {
    drawingEvent = eventId;
    drawingProgress = 0;
    paintProjection();
    void simulateProjection(eventId);
  }
  reveal('.projection-detail');
}

function openNhlPlayer(gameId: string, playerId: string, goalie: boolean): void {
  applySport('nhl');
  feedTab = 'projections';
  const statIsGoalie = nhlProps.stat === 'saves' || nhlProps.stat === 'goals_against';
  const stat = goalie ? 'saves' : statIsGoalie ? 'shots' : nhlProps.stat;
  nhlProps = { ...nhlProps, stat, game: null, query: '', player: `${gameId}:${playerId}`, line: '', bar: null };
  navigateFeedTab('projections');
  slateRoot?.querySelector('.nhlp-detail')?.scrollIntoView({ block: 'nearest' });
}

function openNflPlayer(eventId: string, athleteId: string): void {
  applySport('nfl');
  feedTab = 'projections';
  nflProj = { ...nflProj, scope: null, query: '', expanded: false, eventId, athleteId, line: '', autoLine: true, bar: null };
  const projView = nflProjView();
  const opened = projView ? openedPlayer(projView) : null;
  if (opened && projView) {
    const position = opened.player.position as NflPosition;
    if (['QB', 'RB', 'WR', 'TE'].includes(position)) {
      const markets = marketsFor(position);
      const market = markets.includes(nflProj.market) ? nflProj.market : (markets.find((item) => isNflBoardMarket(item)) ?? nflProj.market);
      if (isNflBoardMarket(market)) nflProj = { ...nflProj, market, line: nflDefaultLine(projView, opened.game, opened.player, market) };
    }
  }
  markDeskTabs();
  if (nflSlate) showNflTab();
  projectionsRoot?.querySelector('.nflp-detail')?.scrollIntoView({ block: 'nearest' });
}

function followSearchTarget(target: OpenTarget): void {
  closeSearch();
  if (target.kind === 'nba-player') openNbaPlayer(target.eventId, target.athleteId);
  else if (target.kind === 'nhl-player') openNhlPlayer(target.gameId, target.playerId, target.goalie);
  else if (target.kind === 'nfl-player') openNflPlayer(target.eventId, target.athleteId);
  else applySport(target.league);
  window.scrollTo({ top: 0 });
}

if (searchRoot) {
  searchRoot.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches('[data-search-input]')) return;
    searchState = { query: target.value, open: null };
    paintSearch();
  });
  searchRoot.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const hit = target.closest<HTMLButtonElement>('button[data-search-hit]');
    if (hit) {
      const key = hit.dataset.searchHit ?? null;
      searchState = { ...searchState, open: key === searchState.open ? null : key };
      const entry = searchIndex.find((item) => item.key === searchState.open);
      if (entry) fetchSearchSims(entry);
      paintSearch();
      searchRoot.querySelector('.search-detail')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (target.closest('button[data-search-back]')) {
      searchState = { ...searchState, open: null };
      paintSearch();
      searchRoot.querySelector<HTMLButtonElement>('button[aria-pressed="true"], .search-hit')?.focus();
      return;
    }
    const open = target.closest<HTMLButtonElement>('button[data-search-open]');
    if (open) {
      const next = openTargetFor(searchIndex, open.dataset.searchOpen ?? '', Number(open.dataset.searchIndex ?? -1));
      if (next) followSearchTarget(next);
    }
  });
  searchRoot.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (searchState.open) {
      searchState = { ...searchState, open: null };
      paintSearch();
      focusSearchInput();
    } else closeSearch();
  });
  searchRoot.addEventListener('error', onImageError, true);
}

searchToggle?.addEventListener('click', () => {
  if (searchOpen) closeSearch();
  else openSearch();
});

// A link to #picks or #search opens that page.
if (readHash() === '#picks') openPicks();
else if (readHash() === '#search') openSearch();

function recheckFreshness(): void {
  paintFreshness();
  if (currentSport() === 'nfl') paintNflDailyPanel();
  if (currentSport() === 'nhl' || currentSport() === 'cbb') paintLeagueDailyPanel();
  if (currentSport() !== 'nba') return;
  if (slate && card && freshnessIssue(slate, card, new Date(), health)) showSlate();
  else paintDailyPanel();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){recheckFreshness();void checkForNewGeneration();}});
setInterval(recheckFreshness,60000);

// An open page otherwise keeps the card it loaded, however many refreshes land after it. Look for a newer
// published generation and pick it up once the viewer is not mid-interaction, so a reload never interrupts a click.
const GENERATION_POLL_MS=5*60000;
const IDLE_BEFORE_RELOAD_MS=2*60000;
let lastInteraction=Date.now();
for(const type of ['pointerdown','keydown','input','scroll'])window.addEventListener(type,()=>{lastInteraction=Date.now();},{passive:true,capture:true});
async function checkForNewGeneration(): Promise<void> {
  if (!card?.generated_at || currentSport() !== 'nba') return;
  try {
    const text = await getData('manifest.json');
    const published = text ? (JSON.parse(text) as { generated_at?: string }).generated_at : null;
    if (!published || Date.parse(published) <= Date.parse(card.generated_at)) return;
    if (document.hidden || Date.now() - lastInteraction >= IDLE_BEFORE_RELOAD_MS) window.location.reload();
  } catch {
    // A missed poll just waits for the next one.
  }
}
setInterval(()=>{void checkForNewGeneration();},GENERATION_POLL_MS);
