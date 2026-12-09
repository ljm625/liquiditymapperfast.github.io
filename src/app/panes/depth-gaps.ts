/**
 * The stretches of the Depth pane's Liquidation levels that nothing can fill (Karl, 2026-12-08: after a provider's outage left hours blank,
 * "a little marker in those gaps that are not recoverable"). A gap is marked only between two snapshots, both held, further apart than a
 * snapshot stands, with every day between them read: a day still loading, the hours since the newest snapshot and what is closed to this
 * visitor are not gaps. Where the liquidations themselves have no snapshot, the provider sent none; where they do, only the orders are missing.
 */
import { t } from '../i18n.ts';
import { wrapText } from '../text-fit.ts';

export interface LiqGap { from: number; to: number; /** No snapshot of the positions at all: none came from the provider. */ provider: boolean }

/** What a gap says. */
export const gapText = (gap: Pick<LiqGap, 'provider'>): string => gap.provider ? t('No data from provider') : t('No data recorded');

/**
 * The gaps of `rows` (ordered by fetch time, with the row after the view where one is held) that reach into [t0, t1], none past `until` nor
 * before `closedTo`. `held(from, to)`: whether everything the rows come from was read over that stretch. `liq`: the liquidations' own rows
 * (null where they are not known), asked for only when there is a gap: what they have none for is the provider's, the rest is not.
 */
export function liqGaps(rows: readonly { fetchedAt: number }[], o: { t0: number; t1: number; until: number; holdMs: number; closedTo: number; held: (from: number, to: number) => boolean; liq: () => readonly { fetchedAt: number }[] | null }): LiqGap[] {
  const { t0, t1, until, holdMs, closedTo, held } = o, out: LiqGap[] = [];
  let own: readonly { fetchedAt: number }[] | null | undefined;
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1]!.fetchedAt, after = rows[i]!.fetchedAt, from = Math.max(before + holdMs, closedTo), to = Math.min(after, until);
    if (!(to > from) || to <= t0 || from >= t1 || !held(before, after)) continue;
    own ??= o.liq();
    if (!own) { out.push({ from, to, provider: false }); continue; }
    // The liquidations' own gaps inside this one are the provider's; between them they were there, and only the orders are missing.
    let at = from;
    for (let j = 1; j < own.length; j++) {
      const a = Math.max(from, own[j - 1]!.fetchedAt + holdMs), b = Math.min(to, own[j]!.fetchedAt);
      if (!(b > a)) continue;
      if (a > at) out.push({ from: at, to: a, provider: false });
      out.push({ from: a, to: b, provider: true }); at = b;
    }
    if (to > at) out.push({ from: at, to, provider: false });
  }
  return out;
}

/**
 * How a gap's words fit `room` px across and `height` down: on up to four lines, none breaking a word; else on their side where the gap is
 * narrow; else not at all (the table says them under the pointer).
 */
export function gapLabel(measure: (text: string) => number, text: string, room: number, height: number): { lines: string[]; upright: boolean } | null {
  const max = room - 10, words = text.split(/\s+/);
  if (words.every(word => measure(word) <= max)) {
    const lines = wrapText(measure, text, max);
    if (lines.length <= 4 && lines.length * 14 + 8 <= height) return { lines, upright: true };
  }
  return room >= 16 && measure(text) + 16 <= height ? { lines: [text], upright: false } : null;
}

/** Draw the gaps: a dashed line at each end and the words in the middle of what shows of it. */
export function paintGaps(ctx: CanvasRenderingContext2D, gaps: readonly LiqGap[], o: { xOf: (time: number) => number; pw: number; ph: number; mid: number; muted: string; bg: string }): void {
  const { pw, ph, mid } = o;
  for (const gap of gaps) {
    const a = o.xOf(gap.from), b = o.xOf(gap.to), x0 = Math.max(0, a), x1 = Math.min(pw, b);
    if (x1 - x0 < 6) continue;
    ctx.save();
    ctx.strokeStyle = o.muted; ctx.globalAlpha = 0.6; ctx.lineWidth = 1; ctx.setLineDash([2, 4]); ctx.beginPath();
    for (const x of [a, b]) if (x >= 0 && x <= pw) { const at = Math.round(x) + 0.5; ctx.moveTo(at, 0); ctx.lineTo(at, ph); }
    ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    const measure = (text: string): number => ctx.measureText(text).width, label = gapLabel(measure, gapText(gap), x1 - x0, ph);
    if (label) {
      const w = Math.max(...label.lines.map(measure)) + 8, h = label.lines.length * 14 + 4;
      ctx.translate(Math.round((x0 + x1) / 2), mid);
      if (!label.upright) ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = o.bg; ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = o.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      label.lines.forEach((line, i) => ctx.fillText(line, 0, (i - (label.lines.length - 1) / 2) * 14));
    }
    ctx.restore();
  }
}
