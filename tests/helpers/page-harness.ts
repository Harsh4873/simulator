import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parseHTML } from 'linkedom';
import { simulate } from '../../src/simulate.ts';
import type { RateCard, Slate } from '../../src/types.ts';

/** Today's copy of the fixture generation, every game an hour from tip, generated `ageMs` ago. */
export function fixtureGeneration(ageMs = 0): { card: RateCard; slate: Slate } {
  const card = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/rate-card.json', 'utf8')) as RateCard;
  const slate = JSON.parse(readFileSync('tests/fixtures/generation-2026-11-02/slate.json', 'utf8')) as Slate;
  const now = new Date();
  card.generated_at = new Date(now.getTime() - ageMs).toISOString();
  slate.generated_at = card.generated_at;
  const chicago = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  card.date = chicago;
  slate.date = chicago;
  slate.games.forEach((g) => {
    g.date = chicago;
    g.status_state = 'pre';
    g.completed = false;
    g.start_time = new Date(now.getTime() + 3600000).toISOString();
  });
  delete card.model_hash;
  return { card, slate };
}

/**
 * Runs the page bundle in linkedom against a card and slate, with no published games, no IndexedDB and a worker that
 * answers with `draws` draws, so the board can fill in quickly.
 */
export async function bootPage(card: RateCard, slate: Slate, draws = 200) {
  const dir = mkdtempSync(join(tmpdir(), 'sim-page-'));
  const { window, document } = parseHTML(readFileSync('index.html', 'utf8'));
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLImageElement', 'HTMLDetailsElement', 'Element', 'Event']) {
    globals[key] = (window as unknown as Record<string, unknown>)[key];
  }
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  window.scrollTo = () => {};
  const loc = { hash: '' };
  Object.defineProperty(window, 'location', { configurable: true, value: loc });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: loc });
  globals.CSS = { escape: (x: string) => x };
  const store = new Map<string, string>();
  globals.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const timer = globalThis.setInterval;
  globals.setInterval = () => 0;
  delete globals.indexedDB;
  const requested: string[] = [];
  globals.fetch = async (url: string) => {
    requested.push(url);
    const body = url.endsWith('/slate.json') ? JSON.stringify(slate) : url.endsWith('/rate-card.json') ? JSON.stringify(card) : '';
    return new Response(body, { status: body ? 200 : 404 });
  };
  const asked: string[] = [];
  class AnsweringWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    postMessage(message: { game: RateCard['games'][number]; seed: number }) {
      asked.push(message.game.event_id);
      setTimeout(() => this.onmessage?.({ data: { result: simulate(message.game, message.seed, draws) } }), 0);
    }
    terminate() {}
  }
  globals.Worker = AnsweringWorker;
  await build({ entryPoints: ['src/main.ts'], bundle: true, format: 'esm', outfile: join(dir, 'app.mjs'), loader: { '.css': 'empty' }, logLevel: 'silent' });
  await import(pathToFileURL(join(dir, 'app.mjs')).href);
  const cleanup = () => {
    delete (globalThis as Record<string, unknown>).location;
    globals.setInterval = timer;
    rmSync(dir, { recursive: true, force: true });
  };
  const navigate = (hash: string) => {
    loc.hash = hash;
    window.dispatchEvent(new window.Event('hashchange'));
  };
  return { window, document, requested, asked, navigate, cleanup };
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
