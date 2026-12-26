import { bookLine, pct, whole } from './format.ts';
import { escapeHtml } from './escape.ts';

/** Pieces every sport's box score page shares, so the five of them read the same. */

/** "ATL by 2.5 on average. Wins by 10 or more: ATL 32%, DET 22%." */
export function marginText(away: string, home: string, mean: number, big: number, awayBig: number, homeBig: number): string {
  const lead = Math.abs(mean) < 0.5 ? 'Even on average' : `${mean > 0 ? home : away} by ${bookLine(Math.abs(mean))} on average`;
  const [first, second] = homeBig >= awayBig ? [[home, homeBig], [away, awayBig]] as const : [[away, awayBig], [home, homeBig]] as const;
  return `${lead}. Wins by ${big} or more: ${first[0]} ${pct(first[1])}, ${second[0]} ${pct(second[1])}.`;
}

export function boxHeader(options: { back: string; title: string; sub: readonly (string | null | undefined)[]; status?: string | null; action?: string }): string {
  const sub = [...options.sub, options.status].filter(Boolean).join(', ');
  return `<div class="toolbar">
        <button type="button" ${options.back}>Back</button>
        <div class="toolbar-title"><h2>${escapeHtml(options.title)}</h2><p class="toolbar-sub">${escapeHtml(sub)}</p></div>
        ${options.action ?? ''}
      </div>`;
}

export function keyTile(label: string, value: string, sub = ''): string {
  return `<div class="tile"><p class="tile-label">${label}</p><p class="tile-value">${value}</p>${sub ? `<p class="tile-sub">${sub}</p>` : ''}</div>`;
}

/** Two boxes to type a total and a margin into. Each answers with how often the simulated games land over and under it. */
export function lineCheck(block: string, unit: string, home: string, total: number, margin: number): string {
  const field = (kind: 'total' | 'margin', label: string, projected: string) =>
    `<div class="line-check"><label><span>${escapeHtml(label)}</span><input type="number" step="0.5" inputmode="decimal" placeholder="${escapeHtml(projected)}" data-game-line="${kind}"></label><p data-line-result="${kind}" role="status">Projected ${escapeHtml(projected)}</p></div>`;
  const size = bookLine(Math.abs(margin));
  const signedMargin = `${size === '0' ? '' : margin > 0 ? '+' : '-'}${size}`;
  return `<section class="dist-panel" data-block="${block}" aria-label="Check a line"><h3>Check a line</h3>
    <p class="section-copy">Type a line to see how often the simulated games go over and under it.</p>
    ${field('total', `Total ${unit}`, bookLine(total))}
    ${field('margin', `${home} margin`, signedMargin)}
  </section>`;
}

/** The answer under a typed line. A whole number can land exactly on it. */
export function lineAnswer(chance: { over: number; under: number; push: number }): string {
  return `Over ${pct(chance.over)}, under ${pct(chance.under)}${chance.push > 0 ? `, exactly on it ${pct(chance.push)}` : ''}`;
}

export function pointSummary(mean: number, low: number, high: number) {
  return { summary: `${whole(mean)} avg points`, detail: `${whole(low)}–${whole(high)} points` };
}
