// Display formats shared by every sport. The math stays unrounded; these only shape what the page prints.
// Counts read like a box score (whole numbers), lines and spreads read like a sportsbook (whole or .5),
// and chances read as whole percents.

const MINUS = '−';

function clean(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/** A count as a whole number: 2.37 shots reads 2, 14.83 points reads 15. */
export function whole(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return String(clean(Math.round(value)));
}

/** A whole number with a sign: +3, −2, 0. */
export function signedWhole(value: number, minus = MINUS): string {
  if (!Number.isFinite(value)) return '—';
  const n = clean(Math.round(value));
  return n > 0 ? `+${n}` : n < 0 ? `${minus}${-n}` : '0';
}

/** A line the way a book posts it: nearest half point, no trailing .0 (24.5, 25, 148.5). */
export function bookLine(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const n = clean(Math.round(value * 2) / 2);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** A spread or margin the way a book posts it: +4.5, −3, 0 shows as PK only when asked. */
export function signedLine(value: number, minus = MINUS): string {
  if (!Number.isFinite(value)) return '—';
  const n = clean(Math.round(value * 2) / 2);
  const text = bookLine(Math.abs(n));
  return n > 0 ? `+${text}` : n < 0 ? `${minus}${text}` : text;
}

/** A share (0 to 1) as a whole percent. Tiny but real chances read <1%, near-certain ones >99%. */
export function pct(share: number): string {
  if (!Number.isFinite(share)) return '—';
  const p = share * 100;
  if (p > 0 && p < 0.5) return '<1%';
  if (p < 100 && p >= 99.5) return '>99%';
  return `${clean(Math.round(p))}%`;
}

/** Percentage points between two shares, signed and whole: +3 pp. */
export function signedPoints(share: number): string {
  return `${signedWhole(share * 100, '-')} pp`;
}

/** Betting units the way a record is kept: one decimal, signed (+2.9u, −1u). */
export function units(value: number, minus = MINUS): string {
  if (!Number.isFinite(value)) return '—';
  const n = clean(Math.round(value * 10) / 10);
  const text = Number.isInteger(n) ? String(Math.abs(n)) : Math.abs(n).toFixed(1);
  return n > 0 ? `+${text}u` : n < 0 ? `${minus}${text}u` : '0u';
}
