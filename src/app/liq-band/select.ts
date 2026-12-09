/**
 * Selecting a stretch of prices on the level stripes, the liquidation column or the book's profile (model.ts): the drag, the highlight on the
 * chart, and the pop-up that plays it. The pop-up's picture is the selection itself with price on its vertical axis: a line walks from the side
 * the price comes from to the far one, filling each column's running sum as it goes and counting it up, and stands wherever the pointer or the
 * arrow keys put it after that. The same line walks over the chart.
 *
 * Free with what the free page draws; a Plus page has more columns side by side, so more to select and compare (Karl, 2026-12-08). It asks
 * nothing of any server: it reads what is drawn.
 */
import { el, setHidden } from '../dom.ts';
import { clock, price as fmtPrice } from '../format.ts';
import { t } from '../i18n.ts';
import { pixelRatio } from '../pixel-ratio.ts';
import { openPanel, type Panel } from '../ui.ts';
import { sideTitle } from '../liq-words.ts';
import { amount } from '../units.ts';
import type { Palette } from '../theme.ts';
import { along, between, columnName, compareWords, crossed, shareOfEveryone, curve, metBy, metWords, walksOf, walkSide, within, type BandColumn, type BandKind, type BandRead, type Walk, type Way } from './model.ts';

/** A column as drawn this frame, in the plot's pixels. `solo`: selected alone (the book's profile). */
/** `top` is the foot of its heading, which is left as it is. */
export interface BandRegion { key: string; x0: number; x1: number; top: number; column: BandColumn; solo: boolean; read(lo: number, hi: number): BandRead | null; asOf(): number | null }
export interface BandHost {
  /** The columns that can be selected, left to right; none in a replay. */
  regions(): BandRegion[];
  price(): number;
  pOf(y: number): number;
  yOf(price: number): number;
  plotH(): number;
  palette(): Palette;
  /** Where a box of the plot is on the screen. */
  onScreen(x0: number, y0: number, x1: number, y1: number): { left: number; top: number; right: number; bottom: number };
  coin(): string;
  anchor(): HTMLElement;
  /** A selection began: whatever else was selecting ends. */
  began(): void;
  redraw(): void;
}

const WALK_MS = 1_000, REFRESH_MS = 1_000, MIN_PX = 6, SAMPLES = 120, H = 216, AXIS = 62, STRIP = 10, STRIP_GAP = 3;
const DASH: readonly (readonly number[])[] = [[], [7, 4], [2, 3], [9, 3, 2, 3]];
const still = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (x: number): number => x < 0.5 ? 2 * x * x : 1 - (2 - 2 * x) ** 2 / 2;

/** The colour of what a walk sets off: the levels' in the candles' colours, as their column draws them; the book's in the book's. */
const ink = (p: Palette, kind: BandKind, way: Way): string => {
  const buy = walkSide(kind, way) === 'buy';
  return kind === 'book' ? (buy ? p.bid : p.ask) : buy ? p.candleUp : p.candleDown;
};

export class LevelSelect {
  #drag: { x: number; y: number; x1: number; y1: number; picked: BandRegion[]; solo: boolean; moved: boolean } | null = null;
  #sel: { lo: number; hi: number; coin: string } | null = null;
  /** The columns in the pop-up, and those of them switched on. */
  #cols: BandRegion[] = [];
  #on = new Set<string>();
  #at: Partial<Record<Way, number>> = {};
  #walks: Walk[] = [];
  #start = 0; #raf = 0; #timer = 0;
  #panel: Panel | null = null;
  #canvas: HTMLCanvasElement | null = null;
  #words: HTMLElement | null = null;
  #rows: HTMLElement | null = null;
  #foot: HTMLElement | null = null;

  constructor(private host: BandHost) {}

  get dragging(): boolean { return this.#drag !== null; }
  get active(): boolean { return this.#drag !== null || this.#sel !== null; }
  /** The column at a point, or none. */
  at(x: number): BandRegion | null { return this.host.regions().find(r => x >= r.x0 && x < r.x1) ?? null; }

  down(x: number, y: number): boolean {
    const hit = this.at(x);
    if (!hit) return false;
    this.#drag = { x, y, x1: x, y1: y, picked: [hit], solo: hit.solo, moved: false };
    return true;
  }
  move(x: number, y: number): void {
    const d = this.#drag; if (!d) return;
    // A press that stays a click (a double click recentres the map) ends nothing that was selected.
    if (!d.moved) { if (Math.abs(y - d.y) < MIN_PX) return; d.moved = true; this.host.began(); this.end(); this.#drag = d; }
    d.x1 = x; d.y1 = Math.max(d.picked[0]?.top ?? 0, Math.min(this.host.plotH(), y));
    d.picked = d.solo ? d.picked : crossed(this.host.regions().filter(r => !r.solo), d.x, x);
    this.host.redraw();
  }
  /** The drag ends: too short a one (a click) selects nothing. */
  up(): void {
    const d = this.#drag; this.#drag = null;
    if (!d?.moved || Math.abs(d.y1 - d.y) < MIN_PX || !d.picked.length) { this.host.redraw(); return; }
    const a = this.host.pOf(d.y), b = this.host.pOf(d.y1);
    this.#sel = { lo: Math.min(a, b), hi: Math.max(a, b), coin: this.host.coin() };
    this.#on = new Set(d.picked.map(r => r.key));
    this.#cols = d.picked;
    this.#gather();
    this.#open(d);
  }
  cancel(): void { this.#drag = null; this.host.redraw(); }
  /** Lets the selection go, its pop-up with it. */
  end(): void {
    cancelAnimationFrame(this.#raf); window.clearInterval(this.#timer); this.#raf = 0; this.#timer = 0;
    this.#sel = null; this.#drag = null; this.#cols = []; this.#on.clear(); this.#walks = []; this.#at = {};
    const panel = this.#panel; this.#panel = null; this.#canvas = null;
    panel?.close();
    this.host.redraw();
  }

  /** The columns drawn now in place of the ones held, and every other one drawn beside them, switched off. */
  #gather(): void {
    const solo = this.#cols[0]?.solo ?? false, drawn = this.host.regions().filter(r => r.solo === solo), out: BandRegion[] = [];
    for (const r of [...drawn, ...this.#cols]) if (!out.some(o => o.key === r.key)) out.push(r);
    this.#cols = out;
    const sel = this.#sel; if (!sel) return;
    const walks = walksOf(sel.lo, sel.hi, this.host.price());
    // The price came into the selection or left it: the lines stand at the far end of the walks there are now.
    if (walks.length !== this.#walks.length || walks.some((w, i) => w.way !== this.#walks[i]!.way)) this.#at = Object.fromEntries(walks.map(w => [w.way, w.far]));
    else for (const w of walks) this.#at[w.way] = within(w, this.#at[w.way] ?? w.far);
    this.#walks = walks;
  }
  #shown(): BandRegion[] { return this.#cols.filter(r => this.#on.has(r.key)); }

  #open(d: { x: number; y: number; x1: number; y1: number }): void {
    const canvas = el('canvas', { class: 'lb-pic' }), words = el('div', { class: 'lb-words' }), rows = el('div', { class: 'lb-cols' }), foot = el('p', { class: 'lb-foot' });
    canvas.tabIndex = 0; canvas.setAttribute('role', 'slider'); canvas.setAttribute('aria-orientation', 'vertical'); canvas.setAttribute('aria-label', t('Price'));
    const again = el('button', { class: 'lb-again', type: 'button', tip: t('Play again'), ariaLabel: t('Play again'), onclick: () => this.#play() });
    this.#canvas = canvas; this.#words = words; this.#rows = rows; this.#foot = foot;
    const panel = openPanel(this.host.anchor(), { title: t('Selected levels'), width: 372, stays: true, onClose: () => { if (this.#panel === panel) { this.#panel = null; this.end(); } } },
      (_tools, body) => { body.append(el('div', { class: 'lb' }, el('div', { class: 'lb-head' }, words, again), canvas, rows, foot)); });
    this.#panel = panel;
    const point = (e: PointerEvent): void => { const r = canvas.getBoundingClientRect(); this.#probe(this.#priceAt(e.clientY - r.top)); };
    canvas.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' || e.buttons) point(e); });
    canvas.addEventListener('pointerdown', point);
    canvas.addEventListener('keydown', e => {
      const step = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0, w = this.#walks.find(x => x.way === this.#last) ?? this.#walks[0];
      if (!step || !w) return;
      e.preventDefault(); e.stopPropagation();
      const sel = this.#sel!; let to = this.#at[w.way]! + step * (sel.hi - sel.lo) / 40;
      // Out of one walk at the price is into the other.
      if (this.#walks.length > 1 && (w.way === 'up' ? to < w.near : to > w.near)) to = w.near + step * (sel.hi - sel.lo) / 40;
      this.#probe(to);
    });
    // Beside every column it lights up, the stripe's and the one beside the map alike, so none of them is under it.
    const lit = this.host.regions().filter(r => this.#on.has(r.key)), x0 = Math.min(d.x, d.x1, ...lit.map(r => r.x0)), x1 = Math.max(d.x, d.x1, ...lit.map(r => r.x1));
    this.#say();
    panel.placeNear(this.host.onScreen(x0, Math.min(d.y, d.y1), x1, Math.max(d.y, d.y1)));
    this.#timer = window.setInterval(() => this.#refresh(), REFRESH_MS);
    this.#play();
  }

  #refresh(): void {
    if (!this.#sel || document.hidden) return;
    if (this.#sel.coin !== this.host.coin() || !this.host.regions().length) { this.end(); return; }
    this.#gather(); this.#say();
    if (!this.#raf) this.#draw();
  }

  /** The line walks the selection once, from where price would come in. */
  #play(): void {
    cancelAnimationFrame(this.#raf); this.#raf = 0;
    if (still()) { for (const w of this.#walks) this.#at[w.way] = w.far; this.#frame(); return; }
    this.#start = performance.now();
    const step = (): void => {
      if (!this.#sel) { this.#raf = 0; return; }
      const share = Math.min(1, (performance.now() - this.#start) / WALK_MS);
      for (const w of this.#walks) this.#at[w.way] = along(w, ease(share));
      this.#raf = share < 1 ? requestAnimationFrame(step) : 0;
      this.#frame();
    };
    step();
  }
  #frame(): void { this.#say(); this.#draw(); this.host.redraw(); }

  #last: Way = 'up';
  #probe(at: number): void {
    const w = this.#walks.length > 1 ? this.#walks.find(x => x.way === (at >= x.near ? 'up' : 'down')) : this.#walks[0];
    if (!w) return;
    // The hand takes the line from the walk: the rest of it is shown whole.
    if (this.#raf) { cancelAnimationFrame(this.#raf); this.#raf = 0; for (const x of this.#walks) this.#at[x.way] = x.far; }
    this.#last = w.way; this.#at[w.way] = within(w, at);
    this.#frame();
  }
  /** The picture's rows: its top and foot are the selection's. */
  #yOf(price: number): number { const s = this.#sel!; return 8 + (H - 16) * (s.hi - price) / (s.hi - s.lo); }
  #priceAt(y: number): number { const s = this.#sel!; return s.hi - (s.hi - s.lo) * Math.min(1, Math.max(0, (y - 8) / (H - 16))); }

  /** The words beside the picture, written only where they changed. */
  #say(): void {
    const words = this.#words, rows = this.#rows, foot = this.#foot, p = this.host.palette();
    if (!words || !rows || !foot || !this.#sel) return;
    const shown = this.#shown(), all = this.#cols.map(r => r.column), sel = this.#sel, reads = shown.map(r => r.read(sel.lo, sel.hi));
    const value = (i: number, w: Walk): number => reads[i] ? metBy(reads[i]!.said, w, this.#at[w.way]!) : 0;
    const single = shown.length === 1;
    // What each walk comes to.
    const says = this.#walks.map(w => {
      const head = w.way === 'up' ? t('If price rises to {price}', { price: fmtPrice(this.#at[w.way]!) }) : t('If price falls to {price}', { price: fmtPrice(this.#at[w.way]!) });
      // Several columns: what they all are, where they are all one kind; each one's amount is on its own line below.
      if (!single) { const kind = shown[0]?.column.kind; return { head, way: w.way, amount: '', before: '', after: kind && kind !== 'book' && shown.every(r => r.column.kind === kind) ? sideTitle(kind, w.way === 'up' ? 'short' : 'long') : '', color: kind ? ink(p, kind, w.way) : '' }; }
      return { head, way: w.way, amount: amount(value(0, w)), ...metWords(shown[0]!.column.kind, w.way), color: ink(p, shown[0]!.column.kind, w.way) };
    });
    write(words, JSON.stringify(says), () => says.map(x => el('div', { class: 'lb-say' },
      el('div', { class: 'lb-if' }, x.head),
      ...(single ? [line(x)] : x.after ? [title(x)] : []))));
    // The columns, where there is more than one to choose from: each a switch with what it comes to.
    const totals = this.#walks.map(w => shown.map((r, i) => ({ column: r.column, name: columnName(r.column, all), value: value(i, w) })));
    const lines = this.#cols.map(r => {
      const i = shown.findIndex(s => s.key === r.key);
      return { key: r.key, name: columnName(r.column, all), n: i, figures: this.#walks.map((w, wi) => ({ way: w.way, text: i < 0 ? '' : amount(value(i, w)), share: i < 0 ? null : shareOfEveryone(totals[wi]![i]!, totals[wi]!), color: ink(p, r.column.kind, w.way) })) };
    });
    setHidden(rows, this.#cols.length < 2);
    write(rows, JSON.stringify(lines), () => lines.map(x => {
      const b = el('button', { class: `lb-col${x.n >= 0 ? ' on' : ''}`, type: 'button', tip: x.n >= 0 ? t('Leave out of the picture') : t('Add to the picture'), onclick: () => this.#toggle(x.key) }, swatch(x.n, p.text), el('span', { class: 'lb-name' }, x.name));
      b.setAttribute('aria-pressed', String(x.n >= 0)); b.dataset.focus = x.key;
      for (const f of x.figures) {
        const fig = el('span', { class: 'lb-fig' }, this.#walks.length > 1 && f.text ? `${f.way === 'up' ? '↑' : '↓'} ${f.text}` : f.text);
        fig.style.setProperty('--ink', f.color);
        if (f.share !== null && this.#walks.length === 1) b.append(el('span', { class: 'lb-share', tip: t('Of everyone\'s') }, `${f.share}%`));
        b.append(fig);
      }
      return b;
    }));
    // What they say of each other, and what stands between the price and the selection.
    const notes: string[] = [];
    if (shown.length > 1) for (const [wi, w] of this.#walks.entries()) {
      const said = compareWords(totals[wi]!);
      if (said) notes.push(this.#walks.length > 1 ? `${w.way === 'up' ? '↑' : '↓'} ${said}` : said);
    }
    const w = this.#walks[0], mark = this.host.price();
    if (single && this.#walks.length === 1 && w && reads[0]) {
      const before = between(reads[0].said, w.way, mark, w.near);
      if (before > 0) notes.push(t('Before your selection: {amount}', { amount: amount(before) }));
    }
    const asOf = Math.min(...shown.map(r => r.asOf() ?? Infinity));
    if (Number.isFinite(asOf)) notes.push(t('Snapshot {time}', { time: clock(asOf) }));
    const text = notes.join(' · ');
    if (foot.textContent !== text) foot.textContent = text;
    const at = this.#at[this.#last] ?? (w ? this.#at[w.way] : undefined);
    if (this.#canvas && at !== undefined) { this.#canvas.setAttribute('aria-valuenow', String(Math.round(at))); this.#canvas.setAttribute('aria-valuetext', fmtPrice(at)); }
  }
  #toggle(key: string): void {
    if (this.#on.has(key)) { if (this.#on.size > 1) this.#on.delete(key); } else this.#on.add(key);
    this.#frame();
    this.#rows?.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  #draw(): void {
    const canvas = this.#canvas, sel = this.#sel; if (!canvas || !sel) return;
    const W = canvas.clientWidth || 340, dpr = pixelRatio(), ctx = canvas.getContext('2d'); if (!ctx) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    const p = this.host.palette(), shown = this.#shown(), reads = shown.map(r => r.read(sel.lo, sel.hi)?.usd ?? null);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const strips = shown.length * (STRIP + STRIP_GAP), right = W - AXIS - strips - 6, left = 6, wide = right - left;
    const top = 8, foot = H - 8;
    ctx.strokeStyle = p.line; ctx.lineWidth = 1; ctx.beginPath();
    for (const y of [top, foot]) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(W - AXIS + 4, Math.round(y) + 0.5); }
    ctx.stroke();
    // Every column on one scale, both ways: a small one reads small.
    const curves = this.#walks.map(w => reads.map(s => s ? curve(s, w, SAMPLES) : null));
    const max = Math.max(1e-9, ...curves.flat().map(c => c ? c[SAMPLES]! : 0)), xOf = (v: number): number => left + wide * 0.97 * v / max;
    this.#walks.forEach((w, wi) => {
      const at = this.#at[w.way]!, share = w.far === w.near ? 1 : (at - w.near) / (w.far - w.near), cut = share * SAMPLES;
      shown.forEach((r, i) => {
        const c = curves[wi]![i]; if (!c) return;
        const color = ink(p, r.column.kind, w.way), reach = Math.floor(cut);
        const met = between(reads[i]!, w.way, w.near, at);
        // What price has met: filled from the near side to the line.
        ctx.fillStyle = color; ctx.globalAlpha = shown.length > 1 ? 0.09 : 0.24;
        ctx.beginPath(); ctx.moveTo(left, this.#yOf(w.near));
        for (let k = 0; k <= reach; k++) ctx.lineTo(xOf(c[k]!), this.#yOf(along(w, k / SAMPLES)));
        ctx.lineTo(xOf(met), this.#yOf(at)); ctx.lineTo(left, this.#yOf(at)); ctx.closePath(); ctx.fill();
        // The whole of the running sum, faint past the line.
        const stroke = (from: number, to: number): void => { ctx.beginPath(); for (let k = from; k <= to; k++) { const x = xOf(c[k]!), y = this.#yOf(along(w, k / SAMPLES)); if (k === from) ctx.moveTo(x, y); else ctx.lineTo(x, y); } };
        ctx.strokeStyle = color; ctx.setLineDash([...DASH[i % DASH.length]!]);
        ctx.globalAlpha = 0.3; ctx.lineWidth = 1.25; stroke(0, SAMPLES); ctx.stroke();
        ctx.globalAlpha = 1; ctx.lineWidth = 2; stroke(0, reach); ctx.lineTo(xOf(met), this.#yOf(at)); ctx.stroke();
        ctx.setLineDash([]);
      });
    });
    // The levels themselves, as the stripe shows them: dim ahead of the line, lit where it has been, and flaring as it passes. One column alone has
    // them as bars too, in the room its running sum leaves, so each step of the sum has its level beside it.
    const px = 2, rows = Math.floor((foot - top) / px), x0 = W - AXIS - strips;
    let most = 1e-9;
    const cells = shown.map((_r, i) => this.#walks.map(w => {
      const s = reads[i], out = new Float64Array(rows);
      if (s) for (let k = 0; k < rows; k++) {
        const a = within(w, this.#priceAt(top + k * px)), b = within(w, this.#priceAt(top + (k + 1) * px));
        out[k] = a === b ? 0 : between(s, w.way, a, b); if (out[k]! > most) most = out[k]!;
      }
      return out;
    }));
    shown.forEach((r, i) => {
      const x = x0 + i * (STRIP + STRIP_GAP);
      ctx.globalAlpha = 1; ctx.fillStyle = p.line; ctx.globalAlpha = 0.25; ctx.fillRect(x, top, STRIP, foot - top);
      this.#walks.forEach((w, wi) => {
        const line = this.#yOf(this.#at[w.way]!);
        ctx.fillStyle = ink(p, r.column.kind, w.way);
        for (let k = 0; k < rows; k++) {
          const v = cells[i]![wi]![k]!; if (!(v > 0)) continue;
          const y = top + k * px, heat = 0.16 + 0.84 * Math.sqrt(v / most), behind = w.way === 'up' ? y >= line : y <= line, near = Math.exp(-Math.abs(y - line) / 7);
          ctx.globalAlpha = Math.min(1, heat * (behind ? 0.95 : 0.35) + (this.#raf ? 0.6 * near : 0)); ctx.fillRect(x, y, STRIP, px);
          if (shown.length === 1) { const len = (wide * 0.3) * v / most * (this.#raf ? 1 + 0.35 * near : 1); ctx.globalAlpha = Math.min(1, behind ? 0.85 : 0.35 + (this.#raf ? 0.6 * near : 0)); ctx.fillRect(x - 3 - len, y, len, px - 0.5); }
        }
      });
    });
    ctx.globalAlpha = 1;
    // The prices, the price now where it is inside, and the line.
    ctx.font = '10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const lines = this.#walks.map(w => this.#yOf(this.#at[w.way]!)), clear = (y: number): boolean => lines.every(l => Math.abs(l - y) > 15);
    ctx.fillStyle = p.muted;
    for (const v of [sel.hi, sel.lo]) { const y = this.#yOf(v); if (clear(y)) ctx.fillText(fmtPrice(v), W - AXIS + 8, y + (v === sel.hi ? 2 : -2)); }
    if (this.#walks.length > 1) {
      const y = Math.round(this.#yOf(this.host.price())) + 0.5;
      ctx.strokeStyle = p.muted; ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W - AXIS + 4, y); ctx.stroke(); ctx.setLineDash([]);
      if (clear(y)) ctx.fillText(t('Price'), W - AXIS + 8, y);
    }
    this.#walks.forEach((w, wi) => {
      const y = Math.round(this.#yOf(this.#at[w.way]!)) + 0.5;
      ctx.strokeStyle = p.text; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W - AXIS + 4, y); ctx.stroke();
      ctx.fillStyle = p.text; ctx.fillRect(W - AXIS + 4, y - 8, AXIS - 4, 16);
      ctx.fillStyle = p.panel; ctx.fillText(fmtPrice(this.#at[w.way]!), W - AXIS + 8, y + 0.5);
      shown.forEach((r, i) => {
        if (!curves[wi]![i]) return;
        const x = xOf(between(reads[i]!, w.way, w.near, this.#at[w.way]!));
        ctx.fillStyle = p.panel; ctx.strokeStyle = ink(p, r.column.kind, w.way); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill(); ctx.stroke();
      });
    });
  }

  /** On the chart, over everything (the pointer's layer): the selected columns, the rest of them dimmed, and the line. */
  paint(ctx: CanvasRenderingContext2D): void {
    const d = this.#drag?.moved ? this.#drag : null, sel = this.#sel, p = this.host.palette(), ph = this.host.plotH();
    if (!d && !sel) return;
    const drawn = this.host.regions(), regions = d ? d.picked : drawn.filter(r => this.#on.has(r.key));
    if (!regions.length) return;
    const ya = d ? d.y : this.host.yOf(sel!.hi), yb = d ? d.y1 : this.host.yOf(sel!.lo);
    const top = Math.max(0, Math.min(ya, yb)), foot = Math.min(ph, Math.max(ya, yb));
    ctx.save();
    for (const r of regions) {
      ctx.globalAlpha = 0.6; ctx.fillStyle = p.panel;
      const under = Math.max(r.top, foot);
      if (top > r.top) ctx.fillRect(r.x0, r.top, r.x1 - r.x0, Math.min(top, ph) - r.top);
      if (under < ph) ctx.fillRect(r.x0, under, r.x1 - r.x0, ph - under);
      if (foot <= top) continue;
      if (!d) for (const w of this.#walks) {
        const a = this.host.yOf(w.near), b = this.host.yOf(this.#at[w.way]!), y0 = Math.max(r.top, Math.min(a, b)), y1 = Math.min(ph, Math.max(a, b));
        if (y1 > y0) { ctx.globalAlpha = 0.16; ctx.fillStyle = ink(p, r.column.kind, w.way); ctx.fillRect(r.x0, y0, r.x1 - r.x0, y1 - y0); }
      }
      ctx.globalAlpha = 1; ctx.strokeStyle = p.text; ctx.lineWidth = 1.5; const head = Math.max(top, r.top); if (foot > head) ctx.strokeRect(r.x0 + 0.75, head + 0.75, Math.max(1, r.x1 - r.x0 - 1.5), Math.max(1, foot - head - 1.5));
    }
    const x0 = Math.min(...regions.map(r => r.x0)), x1 = Math.max(...regions.map(r => r.x1));
    ctx.font = '600 10.5px ui-sans-serif, system-ui, sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    const pill = (price: number, y: number): void => {
      const text = fmtPrice(price), w = ctx.measureText(text).width + 10, x = Math.max(w + 2, x0 - 4);
      ctx.globalAlpha = 1; ctx.fillStyle = p.text; ctx.fillRect(x - w, y - 8, w, 16); ctx.fillStyle = p.panel; ctx.fillText(text, x - 5, y + 0.5);
    };
    if (d) { if (foot - top >= 18) { pill(this.host.pOf(top), top); pill(this.host.pOf(foot), foot); } }
    else for (const w of this.#walks) {
      const y = Math.round(this.host.yOf(this.#at[w.way]!)) + 0.5;
      if (y < 0 || y > ph) continue;
      ctx.globalAlpha = 1; ctx.strokeStyle = p.text; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x0 - 4, y); ctx.lineTo(x1, y); ctx.stroke();
      pill(this.#at[w.way]!, y);
    }
    ctx.restore();
  }
}

/** The element's children, written only when what they say changed. */
function write(node: HTMLElement, key: string, make: () => Node[]): void {
  if (node.dataset.said === key) return;
  node.dataset.said = key; node.replaceChildren(...make());
}
function line(x: { amount: string; before: string; after: string; color: string }): HTMLElement {
  const n = el('strong', { class: 'lb-n' }, x.amount); n.style.setProperty('--ink', x.color);
  return el('div', { class: 'lb-met' }, ...(x.before ? [x.before] : []), n, x.after);
}
function title(x: { after: string; color: string }): HTMLElement {
  const n = el('div', { class: 'lb-what' }, x.after); n.style.setProperty('--ink', x.color); return n;
}
/** How a column's line is drawn in the picture, beside its name; an empty box while it is left out. */
function swatch(n: number, color: string): Element {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'lb-key'); svg.setAttribute('viewBox', '0 0 24 10'); svg.setAttribute('aria-hidden', 'true');
  if (n >= 0) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M1 5H23'); path.setAttribute('stroke', color); path.setAttribute('stroke-width', '2'); path.setAttribute('stroke-dasharray', DASH[n % DASH.length]!.join(' '));
    svg.append(path);
  }
  return svg;
}
