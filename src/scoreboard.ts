import { pct } from './format.ts';
import { escapeHtml } from './escape.ts';

export { pointSummary } from './box-page.ts';

interface ScoreSide {
  abbreviation: string;
  heading?: string;
  name: string;
  logo: string;
  summary: string;
  detail: string;
  scores: ArrayLike<number>;
}

interface Scoreboard {
  away: ScoreSide;
  home: ScoreSide;
  homeWin: number;
  /** Outright ties count separately from either team's win chance in regular-season football. */
  tie?: number;
  middle?: string;
  caption: string;
  margin: string;
  example?: number;
}

/** An exact basketball final comes up a fifth of a percent of the time at best, which tells nobody anything. A hockey one can be 7%. */
const WORTH_SHOWING = 0.01;

function frequency(count: number, total: number): string {
  const percent = 100 * count / total;
  return `${percent.toFixed(2).replace(/\.00$/, '')}%`;
}

function exampleMarkup(away: string, home: string, score: string, index: number, total: number, count: number): string {
  const often = count / total >= WORTH_SHOWING ? `<small>This score came up in ${frequency(count, total)} of them</small>` : '';
  return `<span>Simulation ${(index + 1).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}</span>
    <strong>${escapeHtml(away)} ${score} ${escapeHtml(home)}</strong>
    ${often}`;
}

/** Read the two teams at the same index. Neither array is sorted or resampled. */
function finals(away: ScoreSide, home: ScoreSide, index: number): string {
  const total = away.scores.length;
  if (!total || total !== home.scores.length) return '';
  const counts = new Map<string, number>();
  const pair = (i: number) => `${away.scores[i]}–${home.scores[i]}`;
  for (let i = 0; i < total; i += 1) {
    const score = pair(i);
    counts.set(score, (counts.get(score) ?? 0) + 1);
  }
  const a = escapeHtml(away.abbreviation);
  const h = escapeHtml(home.abbreviation);
  const rows = [...counts].filter(([, count]) => count / total >= WORTH_SHOWING).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([score, count]) =>
    `<li>${a} <strong>${score}</strong> ${h} <span>${frequency(count, total)}</span></li>`,
  );
  const current = pair(index);
  return `<div class="score-example">
    <div role="status" aria-atomic="true" data-score-example="${index}" data-away="${a}" data-home="${h}">${exampleMarkup(away.abbreviation, home.abbreviation, current, index, total, counts.get(current)!)}</div>
    ${total > 1 ? '<button class="ghost" type="button" data-next-example>Show another</button>' : ''}
  </div>
  ${rows.length ? `<div class="common-finals"><h3>Most common finals</h3><ol>${rows.join('')}</ol></div>` : ''}`;
}

/** Keep the rest of the box, including any entered lines and keyboard focus, in place. */
export function nextScoreExample(output: HTMLElement, away: ArrayLike<number>, home: ArrayLike<number>): void {
  if (!away.length || away.length !== home.length) return;
  const index = (Number(output.dataset.scoreExample) + 1) % away.length;
  let count = 0;
  for (let i = 0; i < away.length; i += 1) {
    if (away[i] === away[index] && home[i] === home[index]) count += 1;
  }
  output.dataset.scoreExample = String(index);
  output.innerHTML = exampleMarkup(output.dataset.away!, output.dataset.home!, `${away[index]}–${home[index]}`, index, away.length, count);
}

export function renderScoreboard({ away, home, homeWin, tie, middle, caption, margin, example = 0 }: Scoreboard): string {
  const awayWin = Math.max(0, 1 - (tie ?? 0) - homeWin);
  // Round the favorite and any tie first. Keep a real long shot distinct from a zero chance.
  const available = 100 - Math.round((tie ?? 0) * 100);
  const favorite = Math.min(available, Math.round(100 * Math.max(homeWin, awayWin)));
  const chance = (share: number, rounded: number) => {
    if (rounded === 0 && share > 0) return '<1%';
    if (rounded === 100 && share < 1) return '>99%';
    return `${rounded}%`;
  };
  const homePct = chance(homeWin, homeWin >= awayWin ? favorite : available - favorite);
  const awayPct = chance(awayWin, homeWin >= awayWin ? available - favorite : favorite);
  const center = tie === undefined ? middle : `Tie ${pct(tie)}`;
  const label = `${away.abbreviation} wins ${awayPct}. ${tie === undefined ? '' : `Tie ${pct(tie)}. `}${home.abbreviation} wins ${homePct}.`;
  const head = (side: ScoreSide, key: 'away' | 'home', percent: string) => `
    <div class="team-head ${key}">${side.logo}<div class="head-id"><span class="side-role">${key === 'away' ? 'Away' : 'Home'}</span><p class="abbr ${key}">${escapeHtml(side.heading ?? side.abbreviation)}</p></div></div>
    <p class="club-name ${key}">${escapeHtml(side.name)}</p>
    <p class="score ${key}">${escapeHtml(percent)} <span class="score-label">Win chance</span></p>
    <p class="win-pct win-${key}">${escapeHtml(side.summary)}</p>
    <p class="interval ${key}">${escapeHtml(side.detail)}</p>`;
  return `<div class="scoreboard">
    ${head(away, 'away', awayPct)}
    <div class="bar-slot">
      <div class="winbar" role="img" aria-label="${escapeHtml(label)}">
        <span class="seg seg-away" style="flex-grow: ${awayWin}"></span>
        ${tie === undefined ? '' : `<span class="seg seg-tie" style="flex-grow: ${tie}"></span>`}
        <span class="seg seg-home" style="flex-grow: ${homeWin}"></span>
      </div>
    </div>
    ${head(home, 'home', homePct)}
    ${center ? `<p class="tie-line">${escapeHtml(center)}</p>` : ''}
    <p class="interval-caption">${escapeHtml(caption)}</p>
    ${margin ? `<p class="margin-caption">${escapeHtml(margin)}</p>` : ''}
  </div>
  ${finals(away, home, example)}`;
}
