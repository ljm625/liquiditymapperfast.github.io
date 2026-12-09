/**
 * The heatmap's pop-up once the pointer rests (Karl, 2026-12-08: "enrich them with more information and perhaps add animations"): under the
 * small box that follows the pointer a drawer slides out with how the orders at that price changed over the chart, the exchanges they are on,
 * and the levels standing there now. It folds as soon as the pointer moves on, so the box that follows it stays small.
 *
 * Nothing is asked for it: the price's history is a row of the picture on screen, the exchanges are the ones the small box's Source already
 * asked the worker for, the levels the ones drawn.
 */
import { clock } from '../format.ts';
import { t, tn } from '../i18n.ts';
import type { Palette } from '../theme.ts';
import { amount, inUnits } from '../units.ts';
import { venueLabel } from '../venues.ts';
import { drawVenueMark } from '../venue-marks.ts';
import { chromeOf } from '../infobox.ts';
import type { CellShare } from '../cell-sources.ts';

/** How long the pointer rests before the drawer opens, how far it may stray meanwhile, and how long the opening takes. */
export const REST_MS = 380, REST_PX = 4, OPEN_MS = 900;
export const CARD_W = 244;
const PAD = 8, SPARK_H = 46, ROW = 16, CAP = 15, MOST_VENUES = 4;

/** One row of the picture: bid and ask dollars a column, as drawn. */
export interface RowHistory { t0: number; t1: number; bid: Float64Array; ask: Float64Array }

/** The picture's row `y` between two times, in at most `n` parts of equal length, each the mean of its columns. */
export function rowHistory(g: { w: number; h: number; data: ArrayLike<number>; bounds: { t0: number; t1: number } }, y: number, from: number, to: number, n: number, k: number): RowHistory | null {
  const dt = (g.bounds.t1 - g.bounds.t0) / g.w, a = Math.max(0, Math.floor((from - g.bounds.t0) / dt)), b = Math.min(g.w, Math.ceil((to - g.bounds.t0) / dt));
  if (!(b > a) || y < 0 || y >= g.h) return null;
  const parts = Math.min(n, b - a), bid = new Float64Array(parts), ask = new Float64Array(parts), count = new Float64Array(parts);
  for (let x = a; x < b; x++) {
    const i = Math.min(parts - 1, Math.floor((x - a) * parts / (b - a))), at = (y * g.w + x) * 2;
    bid[i]! += g.data[at]! * k; ask[i]! += g.data[at + 1]! * k; count[i]!++;
  }
  for (let i = 0; i < parts; i++) { bid[i] = bid[i]! / count[i]!; ask[i] = ask[i]! / count[i]!; }
  return { t0: g.bounds.t0 + a * dt, t1: g.bounds.t0 + b * dt, bid, ask };
}

/** When that price held the most, and how much: null where it never held anything. */
export function mostOf(r: RowHistory): { t: number; usd: number } | null {
  let best = -1, usd = 0;
  for (let i = 0; i < r.bid.length; i++) { const v = Math.max(r.bid[i]!, r.ask[i]!); if (v > usd) { usd = v; best = i; } }
  return best < 0 ? null : { t: r.t0 + (best + 0.5) * (r.t1 - r.t0) / r.bid.length, usd };
}

/**
 * The exchanges behind a cell's side, as shares of it (the picture's own figure, in the box above, is smoothed, so their dollars need not add up
 * to it): the largest first, the rest together (`id` null).
 */
export function venueShares(shares: readonly CellShare[], side: 'bid' | 'ask', most = MOST_VENUES): { id: string | null; usd: number; n: number }[] {
  const list = shares.map(x => ({ id: x.id as string | null, usd: x[side], n: 1 })).filter(x => x.usd > 0).sort((a, b) => b.usd - a.usd);
  if (list.length <= most + 1) return list;
  const rest = list.slice(most);
  return [...list.slice(0, most), { id: null, usd: rest.reduce((s, x) => s + x.usd, 0), n: rest.length }];
}

export interface RestCard {
  /** The dollars price of the row, for a figure in coins. */
  price: number;
  side: 'bid' | 'ask';
  /** The pointer's moment. */
  at: number;
  history: RowHistory | null;
  venues: { id: string | null; usd: number; n: number }[];
  /** The levels standing at that price now, each in the colour of what its orders do, already in the page's units. */
  levels: { name: string; value: number; color: string }[];
}

export const cardHeight = (c: RestCard): number => PAD + (c.history ? CAP + SPARK_H + CAP : 0) + c.venues.length * ROW + (c.levels.length ? CAP + 4 + c.levels.length * ROW : 0) + 4;

const clamp = (v: number): number => Math.min(1, Math.max(0, v)), out = (x: number): number => 1 - (1 - clamp(x)) ** 3;

/**
 * The drawer at `box` (its full size), `share` (0..1) of the way through opening: it slides out of the small box's edge (`from` top or foot),
 * the history draws itself left to right, then the exchanges' bars grow one after another.
 */
export function paintRestCard(ctx: CanvasRenderingContext2D, c: RestCard, box: { x: number; y: number; w: number; h: number }, from: 'top' | 'foot', share: number, p: Palette): void {
  const open = out(share / 0.25), h = Math.max(1, box.h * open), y0 = from === 'top' ? box.y : box.y + box.h - h, chrome = chromeOf(p);
  ctx.save();
  ctx.fillStyle = chrome.shadow; ctx.globalAlpha = 1; ctx.fillRect(box.x + 2, y0 + 2, box.w, h);
  ctx.globalAlpha = 0.97; ctx.fillStyle = p.panel; ctx.fillRect(box.x, y0, box.w, h);
  ctx.globalAlpha = 1; ctx.strokeStyle = chrome.edge; ctx.lineWidth = 1; ctx.setLineDash([]); ctx.strokeRect(box.x + 0.5, y0 + 0.5, box.w - 1, h - 1);
  ctx.beginPath(); ctx.rect(box.x + 1, y0, box.w - 2, h); ctx.clip();
  const x0 = box.x + PAD, x1 = box.x + box.w - PAD, wide = x1 - x0;
  let y = box.y + PAD / 2;
  ctx.textBaseline = 'middle';
  if (c.history) {
    const r = c.history, n = r.bid.length, most = mostOf(r), max = most?.usd ?? 1, drawn = clamp((share - 0.15) / 0.5);
    ctx.font = '10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = p.muted; ctx.fillText(t('This price over the chart'), x0, y + CAP / 2);
    y += CAP;
    const foot = y + SPARK_H, xOf = (at: number): number => x0 + wide * clamp((at - r.t0) / (r.t1 - r.t0)), head = drawn * n;
    for (let i = 0; i < n; i++) {
      // Each part rises as the drawing reaches it.
      const rise = out((head - i) / (n * 0.12 + 1)); if (rise <= 0) break;
      const a = x0 + wide * i / n, w = Math.max(0.75, wide / n + 0.3), bid = (SPARK_H - 4) * r.bid[i]! / max * rise, ask = (SPARK_H - 4) * r.ask[i]! / max * rise;
      const lit = r.t0 + (i + 1) * (r.t1 - r.t0) / n <= c.at || r.t0 + i * (r.t1 - r.t0) / n <= c.at;
      ctx.globalAlpha = lit ? 0.85 : 0.35;
      if (bid > 0) { ctx.fillStyle = p.bid; ctx.fillRect(a, foot - bid, w, bid); }
      if (ask > 0) { ctx.fillStyle = p.ask; ctx.fillRect(a, foot - bid - ask, w, ask); }
    }
    ctx.globalAlpha = 1; ctx.strokeStyle = p.line; ctx.beginPath(); ctx.moveTo(x0, Math.round(foot) + 0.5); ctx.lineTo(x1, Math.round(foot) + 0.5); ctx.stroke();
    const at = Math.round(xOf(c.at)) + 0.5;
    ctx.strokeStyle = p.text; ctx.globalAlpha = 0.9; ctx.beginPath(); ctx.moveTo(at, y); ctx.lineTo(at, foot); ctx.stroke(); ctx.globalAlpha = 1;
    if (most) { ctx.fillStyle = p.muted; ctx.textAlign = 'left'; ctx.fillText(t('Most {amount} at {time}', { amount: amount(inUnits(most.usd, c.price)), time: clock(most.t) }), x0, foot + CAP / 2 + 1); }
    y = foot + CAP;
  }
  const top = Math.max(1e-9, ...c.venues.map(v => v.usd)), total = Math.max(1e-9, c.venues.reduce((s, v) => s + v.usd, 0)), ink = c.side === 'ask' ? p.ask : p.bid, nameW = 92, figW = 38, barX = x0 + nameW, barW = wide - nameW - figW;
  c.venues.forEach((v, i) => {
    const mid = y + ROW / 2, grown = out((share - 0.35 - i * 0.07) / 0.35);
    ctx.font = '10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = v.id ? p.text : p.muted;
    if (v.id) drawVenueMark(ctx, v.id, x0 + 6, mid, 12);
    let name = v.id ? venueLabel(v.id) : tn(v.n, '{n} other', '{n} others');
    while (name.length > 3 && ctx.measureText(name).width > nameW - 20) name = `${name.slice(0, -2)}…`;
    ctx.fillText(name, x0 + 16, mid);
    ctx.fillStyle = ink; ctx.globalAlpha = v.id ? 0.8 : 0.4; ctx.fillRect(barX, mid - 4, Math.max(1, barW * v.usd / top * grown), 8); ctx.globalAlpha = 1;
    ctx.textAlign = 'right'; ctx.fillStyle = p.text; ctx.font = '600 10.5px ui-sans-serif, system-ui, sans-serif'; ctx.fillText(`${Math.round(100 * v.usd / total)}%`, x1, mid);
    y += ROW;
  });
  if (c.levels.length) {
    y += 4; ctx.strokeStyle = p.line; ctx.beginPath(); ctx.moveTo(x0, Math.round(y) + 0.5); ctx.lineTo(x1, Math.round(y) + 0.5); ctx.stroke();
    ctx.globalAlpha = clamp((share - 0.6) / 0.3);
    ctx.font = '10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = p.muted; ctx.fillText(t('Levels here now'), x0, y + CAP / 2 + 1);
    y += CAP;
    for (const l of c.levels) {
      ctx.font = '10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = p.text; ctx.fillText(l.name, x0, y + ROW / 2);
      ctx.font = '600 10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.fillStyle = l.color; ctx.fillText(amount(l.value), x1, y + ROW / 2);
      y += ROW;
    }
  }
  ctx.restore();
}
