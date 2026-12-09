import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bandUnder, litWeights, paneLit, rowBand, type BandsAt, type LitBand } from '../src/app/panes/depth-look.ts';
import { depthHeads, depthTableRows, tableText } from '../src/app/panes/lower-panes.ts';
import { PaneTable, type TableRoom, type TableSpec } from '../src/app/panes/pane-table.ts';
import { zoneAfter, type DepthZone } from '../src/app/depth-zone.ts';
import { isDepthPane } from '../src/app/depth-copies.ts';

// One column, three bands, a pixel a unit: the asks' bands reach 10, 20 and 30 px above the price line at 100, the bids' 10, 25 and 40 below.
const at: BandsAt = { k: 3, top: 2, ask: [10, 20, 30], bid: [10, 25, 40], mid: 100, yOf: v => v };
const pick = (y: number, keep: LitBand | null = null, margin = 3) => bandUnder(at, 0, y, keep, margin);

test('the band under the pointer: the innermost band whose edge is past the pointer, on its side of the price line; none past the widest', () => {
  assert.deepEqual([pick(95), pick(85), pick(75), pick(65)], [{ side: 'up', j: 0 }, { side: 'up', j: 1 }, { side: 'up', j: 2 }, null]);
  assert.deepEqual([pick(105), pick(120), pick(139), pick(150)], [{ side: 'down', j: 0 }, { side: 'down', j: 1 }, { side: 'down', j: 2 }, null]);
  assert.equal(bandUnder(at, -1, 95, null, 3), null, 'no column, no band');
});

test('a lit band holds while the pointer stays within the margin of its edges, lets go past it, and never across the price line', () => {
  const one: LitBand = { side: 'up', j: 1 };
  // Its strip is 10..20 px above the price line: held from 7 to 23 (3 px either side), the next band picked past that.
  assert.deepEqual([pick(100 - 21.5, one), pick(100 - 8, one), pick(100 - 24, one)], [one, one, { side: 'up', j: 2 }]);
  // The innermost band on the asks' side: crossing the price line by a pixel lights the bids' instead (it held there before, review 2026-11-22).
  const inner: LitBand = { side: 'up', j: 0 };
  assert.deepEqual([pick(99, inner), pick(101, inner)], [inner, { side: 'down', j: 0 }]);
  // A band of no thickness (two bands at the same height) is never held: the pointer picks afresh.
  const flat: BandsAt = { ...at, ask: [10, 10, 30] };
  assert.deepEqual(bandUnder(flat, 0, 100 - 9, { side: 'up', j: 1 }, 3), { side: 'up', j: 0 });
  // A band beyond the bands shown (the band count fell) is not held.
  assert.deepEqual(pick(95, { side: 'up', j: 5 }), { side: 'up', j: 0 });
});

test('how much each band lights up: the band 1, its neighbours 0.45 and 0.18, the same bands across the price at half, nothing with none lit', () => {
  const close = (a: Float32Array, b: number[]) => assert.deepEqual([...a].map(v => Math.round(v * 1000) / 1000), b);
  const w = litWeights(4, { side: 'up', j: 2 });
  close(w.up, [0.18, 0.45, 1, 0.45, 0.18]);
  close(w.down, [0.09, 0.225, 0.5, 0.225, 0.09]);
  const d = litWeights(2, { side: 'down', j: 0 });
  close(d.down, [1, 0.45, 0.18]);
  close(d.up, [0.5, 0.225, 0.09]);
  const none = litWeights(3, null);
  close(none.up, [0, 0, 0, 0]); close(none.down, [0, 0, 0, 0]);
});

test('a row of the table lights its band as the pointer over that band would: a side\'s cell its own side, the name, Δ and × the side with more in it; none past the bands drawn', () => {
  const cell = (row: number, col: number) => ({ row, col });
  // The table's columns: the band, the side below the price (the book's bids, the levels' longs), the side above (asks, shorts), Δ and ×.
  const p = { bid: '#00aa00', ask: '#aa0000', text: '#111111', muted: '#777777' };
  const [cells] = depthTableRows([{ r: 0.05, bid: 5, ask: 9 }], p);
  assert.deepEqual(cells!.slice(0, 3).map(c => c.text), ['±5%', tableText(5), tableText(9)]);
  assert.deepEqual([depthHeads(null), depthHeads('liq')], [['Bid', 'Ask'], ['Longs', 'Shorts']]);
  assert.deepEqual(rowBand(cell(1, 1), { bid: 5, ask: 9 }, 2), { side: 'down', j: 1 }, 'the cell of the side below the price lights that side');
  assert.deepEqual(rowBand(cell(1, 2), { bid: 9, ask: 5 }, 2), { side: 'up', j: 1 }, 'the cell of the side above lights that side');
  for (const col of [0, 3, 4]) {
    assert.deepEqual(rowBand(cell(2, col), { bid: 5, ask: 9 }, 2), { side: 'up', j: 2 }, `column ${col}: the side with more in it`);
    assert.deepEqual(rowBand(cell(2, col), { bid: 9, ask: 5 }, 2), { side: 'down', j: 2 });
  }
  assert.deepEqual(rowBand(cell(0, 0), { bid: 4, ask: 4 }, 2), { side: 'down', j: 0 }, 'even: below');
  assert.deepEqual(rowBand(cell(0, 3), { bid: NaN, ask: NaN }, 2), { side: 'down', j: 0 }, 'not read: below');
  assert.deepEqual(rowBand(cell(0, 4), undefined, 2), { side: 'down', j: 0 });
  assert.equal(rowBand(null, { bid: 1, ask: 2 }, 2), null, 'no row under the pointer');
  assert.equal(rowBand(cell(3, 1), { bid: 1, ask: 2 }, 2), null, 'a band past the one brought forward is not drawn');
  assert.equal(rowBand(cell(-1, 1), undefined, 2), null);
});

test('a row lights its band by the chart\'s own path: the one lit band, painted by the same painter and shaded on the map by the same zone, from the column the table reads', () => {
  const src = fs.readFileSync('src/app/panes/lower-panes.ts', 'utf8').replace(/\r\n/g, '\n');
  // The row under the pointer or tapped (the table's cell, where the table is on), else the pointer over the plot: the same `lit`, which the painter
  // and the zone read. A mouse over the plot lights no row (`PaneTable.owns`), so the row goes first only ahead of a finger's pinned reading.
  assert.match(src, /const \{ lit, fromRow \} = paneLit\(\{ table: this\.#table, on: settings\.table, own: this\.paneSource, hover: hv, rows, top,\n\s+plot: \(\) => overPlot \? bandUnder\([^\n]*\) : null \}\);\n\s+this\.#lit = lit;\n\s+const litCol = !fromRow \? under : liq \? \(pointed && hv!\.t < until \? under : lastX\) : live \? nowX : readX;\n\s+if \(lit\) this\.#litPainter\.paint\(/);
  assert.equal(src.match(/bandUnder\(/g)?.length, 1, 'one place picks the band');
  // The zone's moment is the column read: the pointer's, or for a row the column holding what the table reads, the pin's (the levels: short of
  // now) or, with no pin or one past the newest (a tap in the empty strip the table stands in), the levels' newest snapshot's, the books now
  // (`live`) or the newest column the book reads (`readX`, none in a gap).
  assert.match(src, /m0 = colT\(litCol\), m1 = colT\(litCol \+ 1\);/);
  assert.match(src, /liqHeld\.rowAt\[litCol\]/);
  assert.match(src, /mids\?\.\[litCol\] \?\? NaN/);
  assert.ok(!/colT\(under\)|rowAt\[under\]|mids\?\.\[under\]/.test(src), 'nothing of the zone reads the pointer\'s column alone');
  // The table's figures are read before the band is chosen (the row's two sides pick the side for its name, Δ and ×).
  assert.ok(src.indexOf('let rows: { r: number; bid: number; ask: number }[]') < src.indexOf('const { lit, fromRow } = paneLit('));
  // A finger's tap holds the row lit and leaves a pinned reading here (and the pointer it set) as it was, and takes another Depth pane's reading,
  // a finger's pin there with it (a reading on the map or another kind of pane stays); the row goes when a pin here is set, scrubbed or let go of,
  // and when the pane is no longer drawn. One band lit on the page: the band chosen by `paneLit`, the zone shared by `zoneAfter` (both driven in the
  // next test).
  assert.match(src, /defer: fn => this\.deferOverlay\(fn\), holdTap: true \}, row => this\.#clickRow\(row\)\);/);
  assert.match(src, /protected override claimTap\(p: Pt\): boolean \{\n\s+if \(!this\.#table\.tap\(p\)\) return false;\n\s+if \(this\.#table\.pointed\) this\.takeReading\(isDepthPane\);\n\s+return true;\n\s+\}\n[^\n]*\n\s+protected override pinChanged\(\): void \{ this\.#table\.release\(\); \}/);
  assert.match(src, /protected takeReading\(from: \(source: string\) => boolean\): void \{\n\s+const hv = this\.store\.state\.hover;\n\s+if \(!hv \|\| hv\.source === this\.#source \|\| !from\(hv\.source\)\) return;\n\s+for \(const pane of timePanes\) if \(pane !== this && pane\.#source === hv\.source && pane\.#pinned\) pane\.#dropPin\(\);\n\s+this\.store\.set\(\{ hover: null \}\);\n\s+\}/);
  assert.match(src, /const source = this\.#source = id;\n\s+timePanes\.add\(this\);/);
  assert.match(src, /unsharpen\(this\.#sharp\); timePanes\.delete\(this\);/);
  assert.match(src, /const next = zoneAfter\(this\.store\.state\.depthHover, this\.paneSource, zone\);\n\s+if \(next !== undefined\) this\.store\.set\(\{ depthHover: next \}\);/);
  assert.match(src, /this\.#pinned = p; this\.pinChanged\(\);/);
  assert.match(src, /#unpin\(\): void \{\n\s+this\.#dropPin\(\);/);
  assert.match(src, /#dropPin\(\): void \{ this\.#pinned = null; this\.pointer = null; this\.pinChanged\(\); \}/);
  assert.ok(!/unpinPoint\(\);\n\s+return true;/.test(src), 'a row tap unpins nothing');
  assert.match(src, /this\.#table\.clear\(\); this\.#table\.release\(\);/);
});

test('one band lit on the page: a row held in one Depth pane lets go when another takes the reading (a pin there, a row tapped there, the mouse over its plot or its rows), and the map shows the other\'s, whichever pane draws first', () => {
  // Two panes' own tables (`holdTap`, as the Depth pane's), the band each lights at a drawing (`paneLit`) and its sharing with the map (`zoneAfter`):
  // the functions the Depth pane draws with (pinned in the test above). A pin's or the mouse's band over the plot is `plot`'s, as the Depth pane's
  // `bandUnder` gives it only where the page's reading is the pane's own.
  const ctx = { measureText: (s: string) => ({ width: s.length * 5 }), fillText: () => undefined, fillRect: () => undefined, strokeRect: () => undefined } as unknown as CanvasRenderingContext2D;
  const palette = { panel: 'P', line: 'L', text: 'T', muted: 'M' }, room: TableRoom = { w: 700, h: 140, plotW: 400, axisW: 60, pointing: false };
  const spec: TableSpec = { heads: ['', 'Bid', 'Ask', 'Δ', '×'], minCols: 3, focus: -1, foot: 'newest', rows: Array.from({ length: 4 }, () => ['±1%', '5M', '9M', '−4M', '1.80×'].map(text => ({ text }))) };
  const figures = Array.from({ length: 4 }, () => ({ bid: 5, ask: 9 }));
  const page: { hover: { source: string; touch?: boolean } | null; zone: DepthZone | null } = { hover: null, zone: null };
  /** The pane whose band the map shows (read through a call: each drawing changes it). */
  const shown = (): string | undefined => page.zone?.pane;
  const pane = (own: string) => {
    const listeners = new Map<string, (e: unknown) => void>();
    const canvas = { addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn), getBoundingClientRect: () => ({ left: 0, top: 0 }), style: { cursor: '' } };
    let redraws = 0;
    const table = new PaneTable({ canvas: canvas as unknown as HTMLCanvasElement, left: () => 0, rangeGesture: () => false, invalidate: () => { redraws++; }, holdTap: true }, () => undefined);
    const at = table.draw(ctx, palette, room, spec)!;
    assert.ok(at, 'the table is drawn');
    const rowY = (row: number): number => at.first + row * at.rowH + 1;
    /** A drawing: the band lit here (`band`, the one under a pin or the mouse over the plot), and the map's zone after it. */
    const draw = (band: LitBand | null = null): LitBand | null => {
      const { lit } = paneLit({ table, on: true, own, hover: page.hover, rows: figures, top: 3, plot: () => page.hover?.source === own ? band : null });
      const zone: DepthZone | null = lit ? { pane: own, source: 'book', side: lit.side, inner: 0, outer: (lit.j + 1) / 100, ink: 'ask', across: 'bid', moment: { t0: 0, t1: 1, centre: 100, asOf: null }, ribbon: null, now: null } : null;
      const next = zoneAfter(page.zone, own, zone);
      if (next !== undefined) page.zone = next;
      return lit;
    };
    return { own, table, draw, redraws: () => redraws, tap: (row: number) => table.tap({ x: at.left + 1, y: rowY(row) }), mouse: (row: number) => table.owns(at.left + 1, { y: rowY(row) }) };
  };
  const A = pane('depth:2'), B = pane('depth'), band: LitBand = { side: 'up', j: 0 };
  /** What a finger's row tap does to the page's reading (lower-panes.ts `takeReading`, pinned above): another Depth pane's goes, its pin with it. */
  const takeReading = (own: string): void => { if (page.hover && page.hover.source !== own && isDepthPane(page.hover.source)) page.hover = null; };
  const takes: [string, () => void][] = [
    ['a pin in B', () => { page.hover = { source: 'depth', touch: true }; }],
    ['a row tapped in B', () => { B.tap(2); takeReading('depth'); }],
    ['the mouse over B\'s plot', () => { page.hover = { source: 'depth' }; }],
    // Over a table the pane owns the pointer and reads no time (TimePane: `ownsPoint`, the hover cleared).
    ['the mouse over B\'s row', () => { B.mouse(2); page.hover = null; }],
  ];
  for (const [how, take] of takes) for (const aFirst of [true, false]) {
    const at = `${how}, ${aFirst ? 'A' : 'B'} drawn first`;
    A.table.release(); B.table.release(); page.hover = null; page.zone = null;
    assert.equal(A.tap(1), true);
    assert.deepEqual(A.draw(), { side: 'up', j: 1 }, `${at}: A's row held lights its band (its name: the side with more in it)`);
    assert.equal(B.draw(), null);
    assert.equal(shown(), 'depth:2', `${at}: the map shows A's`);
    const redraws = A.redraws();
    take();
    const lit = new Map((aFirst ? [A, B] : [B, A]).map(p => [p.own, p.draw(band)] as const));
    assert.equal(A.table.pointed, null, `${at}: A lets go of its row`);
    assert.ok(A.redraws() > redraws, `${at}: and is drawn again`);
    assert.equal(lit.get('depth:2'), null, `${at}: A lights nothing`);
    assert.deepEqual(lit.get('depth'), how.includes('row') ? { side: 'up', j: 2 } : band, `${at}: B lights its band`);
    assert.equal(shown(), 'depth', `${at}: the map shows B's`);
    A.draw(); B.draw(band); A.draw();
    assert.equal(shown(), 'depth', `${at}: and still does as either draws again`);
  }
  // The other way about: A's band lit by a pin there, then a finger taps a row in B, which takes the page's reading; without that the pin would keep
  // it (`paneLit` lets a row go while the reading is another's) and B's row would go at its first drawing.
  for (const aFirst of [true, false]) {
    const at = `A pinned, then B's row tapped, ${aFirst ? 'A' : 'B'} drawn first`;
    A.table.release(); B.table.release(); page.hover = { source: 'depth:2', touch: true }; page.zone = null;
    assert.deepEqual(A.draw({ side: 'down', j: 0 }), { side: 'down', j: 0 });
    assert.equal(B.draw(), null);
    assert.equal(shown(), 'depth:2', `${at}: the map shows A's pinned band`);
    assert.equal(B.tap(2), true);
    takeReading('depth');
    const lit = new Map((aFirst ? [A, B] : [B, A]).map(p => [p.own, p.draw(p === A ? { side: 'down', j: 0 } : null)] as const));
    assert.equal(lit.get('depth:2'), null, `${at}: A's pinned band goes with the reading`);
    assert.deepEqual(lit.get('depth'), { side: 'up', j: 2 }, `${at}: B's row lights its band`);
    assert.equal(shown(), 'depth', `${at}: the map shows B's`);
    B.draw(); A.draw();
    assert.deepEqual(B.table.pointed, { row: 2, col: 0 }, `${at}: B's row stays held after its drawings`);
    assert.equal(shown(), 'depth');
  }
  // A reading on the map or another kind of pane (a pin there) lights no Depth band, so a held row stays lit through it (the table reads the newest,
  // as at rest), and a row tapped leaves that pin where it is, as before the review of 74680393.
  for (const elsewhere of ['heat', 'oi']) for (const aFirst of [true, false]) {
    const at = `a pin on ${elsewhere}, ${aFirst ? 'A' : 'B'} drawn first`;
    A.table.release(); B.table.release(); page.hover = null; page.zone = null;
    assert.equal(A.tap(1), true);
    A.draw(); B.draw();
    page.hover = { source: elsewhere, touch: true };
    const lit = new Map((aFirst ? [A, B] : [B, A]).map(p => [p.own, p.draw(band)] as const));
    assert.deepEqual(A.table.pointed, { row: 1, col: 0 }, `${at}: A keeps its row`);
    assert.deepEqual(lit.get('depth:2'), { side: 'up', j: 1 }, `${at}: A still lights its band`);
    assert.equal(lit.get('depth'), null, `${at}: B lights nothing`);
    assert.equal(shown(), 'depth:2', `${at}: the map shows A's`);
    A.table.release(); A.draw(); page.zone = null;
    assert.equal(B.tap(2), true);
    takeReading('depth');
    assert.deepEqual(page.hover, { source: elsewhere, touch: true }, `${at}: a row tapped in B leaves the pin`);
    assert.deepEqual(B.draw(), { side: 'up', j: 2 }, `${at}: and lights its band`);
    assert.equal(shown(), 'depth', `${at}: the map shows B's`);
  }
  A.table.release(); B.table.release();
});
