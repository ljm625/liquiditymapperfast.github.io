import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LIVE_FLOW_DAYS_KEPT, LIVE_FLOW_ROLLUP_MS, LIVE_FLOW_SHORT_MAX_DAYS, LIVE_FLOW_TAIL_MS, LIVE_FLOW_TODAY_MS,
  LiveFlowCandleCache, LiveFlows, ZERO_CELL, buildLiveFlowBars, cellBought, cellNet, cellOfGroup, cellSold,
  liveFlowCardLines, liveFlowInfoColor, liveFlowRangeLines, liveFlowStretch, liveFlowTableCells, liveFlowTableFoot,
  liveFlowTableRows, liveFlowTableSummary, liveFlowTitle, liveFlowUrls, mergeLiveMinutes, mergeLiveRowsForTf,
  readLiveFlowDay, readLiveFlowRollup, readLiveFlowTail, utcDayName,
  type LiveCell, type LiveFlowDataView, type LiveFlowPick, type LiveFlowRow, flowLean, liveFlowHeadline, unusualFlow, type LiveFlowBar,
} from '../src/app/live-flows.ts';
import type { LiqAnswer } from '../src/app/liq-history.ts';
import { POSITIONS_STORE, PositionsPrefs, readPositionsSettings } from '../src/app/positions/settings.ts';
import { paletteOf } from '../src/app/theme.ts';
import { setUnits } from '../src/app/units.ts';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const LEVELS_URL = 'https://levels.liquiditymapper.com/v1/btc/liquidations.json';
const CELL_NAMES = ['longOpened', 'longClosed', 'shortOpened', 'shortClosed', 'buyUnknown', 'sellUnknown'];
const PNL_IDS = [8, 9, 10, 11, 12, 13, 14, 15];
const SIZE_IDS = [16, 1, 2, 3, 4, 5, 6, 7];

const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0));
const flush = async (n = 12): Promise<void> => { for (let i = 0; i < n; i++) await tick(); };

const addCells = (list: readonly LiveCell[]): LiveCell => {
  let u0 = 0, u1 = 0, u2 = 0, u3 = 0, u4 = 0, u5 = 0;
  for (const c of list) { u0 += c[0]; u1 += c[1]; u2 += c[2]; u3 += c[3]; u4 += c[4]; u5 += c[5]; }
  return [u0, u1, u2, u3, u4, u5];
};
const eight = (fill?: (i: number) => LiveCell): LiveCell[] => Array.from({ length: 8 }, (_, i) => fill ? fill(i) : ZERO_CELL);

function makeRow(t: number, o: Partial<{
  coverMs: number; price: number; pnl: LiveCell[]; pnlOther: LiveCell; size: LiveCell[]; sizeOther: LiveCell; makers: LiveCell | null; all: LiveCell;
}> = {}): LiveFlowRow {
  const pnl = o.pnl ?? eight();
  const pnlOther = o.pnlOther ?? ZERO_CELL;
  const makers = o.makers ?? null;
  const all = o.all ?? addCells([...pnl, pnlOther, ...(makers ? [makers] : [])]);
  const size = o.size ?? eight();
  const sizeOther = o.sizeOther ?? (() => {
    const s = addCells([...size, ...(makers ? [makers] : [])]);
    return [
      Math.max(0, all[0] - s[0]), Math.max(0, all[1] - s[1]), Math.max(0, all[2] - s[2]),
      Math.max(0, all[3] - s[3]), Math.max(0, all[4] - s[4]), Math.max(0, all[5] - s[5]),
    ] as LiveCell;
  })();
  return { t, coverMs: o.coverMs ?? MIN, price: o.price ?? 100_000, all, pnl, pnlOther, size, sizeOther, makers };
}

function encodeCell(c: LiveCell): unknown {
  if (c[0] === 0 && c[1] === 0 && c[2] === 0 && c[3] === 0 && c[4] === 0 && c[5] === 0) return 0;
  if (c[4] === 0 && c[5] === 0) return [c[0], c[1], c[2], c[3]];
  return [c[0], c[1], c[2], c[3], c[4], c[5]];
}

function encodeRow(r: LiveFlowRow): unknown[] {
  return [
    r.t, r.coverMs, r.price, encodeCell(r.all),
    r.pnl.map(encodeCell), encodeCell(r.pnlOther),
    r.size.map(encodeCell), encodeCell(r.sizeOther),
    r.makers === null ? null : encodeCell(r.makers),
  ];
}

function tailJson(rows: readonly LiveFlowRow[], at: number, since: number | null): Record<string, unknown> {
  return { v: 1, coin: 'BTC', cell: CELL_NAMES, pnl: PNL_IDS, size: SIZE_IDS, at, since, rows: rows.map(encodeRow) };
}

function dayJson(day: string, rows: readonly LiveFlowRow[]): Record<string, unknown> {
  return { v: 1, coin: 'BTC', day, cell: CELL_NAMES, pnl: PNL_IDS, size: SIZE_IDS, rows: rows.map(encodeRow) };
}

function rollupJson(rows: readonly LiveFlowRow[]): Record<string, unknown> {
  return { v: 1, coin: 'BTC', hours: 1, cell: CELL_NAMES, pnl: PNL_IDS, size: SIZE_IDS, rows: rows.map(encodeRow) };
}

/* ----------------------------------------------------------- URLs & parsing -- */

test('liveFlowUrls derives tail, day and 1h rollup URLs beside the levels URL', () => {
  const u = liveFlowUrls(LEVELS_URL)!;
  assert.equal(u.tail, 'https://levels.liquiditymapper.com/v1/plus/btc/live-flows.json');
  assert.equal(u.day('2026-12-08'), 'https://levels.liquiditymapper.com/v1/plus/btc/live-flows/2026-12-08.json');
  assert.equal(u.rollup, 'https://levels.liquiditymapper.com/v1/plus/btc/live-flows-1h.json');
  assert.equal(liveFlowUrls('http://127.0.0.1:8791/v1/btc/liquidations.json')!.tail, 'http://127.0.0.1:8791/v1/plus/btc/live-flows.json');
  assert.equal(liveFlowUrls('http://localhost:8790/other.json'), null);
});

test('strict parsing accepts 0, 4-element and 6-element cells and makers null or cell, and refuses any malformed file whole', () => {
  const dayStart = Date.UTC(2026, 11, 8, 0, 0, 0);
  const r0 = makeRow(dayStart, { coverMs: MIN, price: 95_000, pnl: eight(i => i === 0 ? [100, 20, 30, 40, 0, 0] : ZERO_CELL) });
  const r1 = makeRow(dayStart + MIN, {
    coverMs: 45_000, price: 96_000,
    pnl: eight(i => i === 7 ? [10, 20, 30, 40, 5, 6] : ZERO_CELL),
    makers: [1, 2, 3, 4, 0, 0],
  });

  // Tail valid
  const tParsed = readLiveFlowTail(tailJson([r0, r1], dayStart + 2 * MIN, dayStart));
  assert.ok(tParsed);
  assert.equal(tParsed.rows.length, 2);
  assert.deepEqual(tParsed.rows[0]!.pnl[0], [100, 20, 30, 40, 0, 0]);
  assert.deepEqual(tParsed.rows[0]!.pnl[1], [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(tParsed.rows[1]!.pnl[7], [10, 20, 30, 40, 5, 6]);
  assert.deepEqual(tParsed.rows[1]!.makers, [1, 2, 3, 4, 0, 0]);
  assert.equal(tParsed.rows[0]!.makers, null);

  // Day valid
  const dParsed = readLiveFlowDay(dayJson('2026-12-08', [r0, r1]), '2026-12-08');
  assert.ok(dParsed);
  assert.equal(dParsed.dayStart, dayStart);
  assert.equal(dParsed.rows.length, 2);

  // Rollup valid
  const h0 = makeRow(dayStart, { coverMs: HOUR, price: 95_500 });
  const h1 = makeRow(dayStart + HOUR, { coverMs: 30 * MIN, price: 96_000 });
  const hParsed = readLiveFlowRollup(rollupJson([h0, h1]));
  assert.ok(hParsed);
  assert.equal(hParsed.rows.length, 2);

  // Refusals: whole file becomes null on ANY bad field or row
  const badRowCases: unknown[][] = [
    // wrong row length
    [dayStart, MIN, 95_000, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0],
    // non-minute t
    [dayStart + 1_000, MIN, 95_000, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // coverMs > MIN
    [dayStart, MIN + 1, 95_000, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // negative coverMs
    [dayStart, -1, 95_000, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // non-finite price
    [dayStart, MIN, NaN, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // negative price
    [dayStart, MIN, -5, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // 5-element cell (only 0, 4 or 6 allowed)
    [dayStart, MIN, 95_000, [1, 2, 3, 4, 5], eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // negative cell entry
    [dayStart, MIN, 95_000, [1, -2, 3, 4], eight().map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // wrong pnl band count (7 instead of 8)
    [dayStart, MIN, 95_000, 0, eight().slice(0, 7).map(encodeCell), 0, eight().map(encodeCell), 0, null],
    // bad makers (string instead of null or cell)
    [dayStart, MIN, 95_000, 0, eight().map(encodeCell), 0, eight().map(encodeCell), 0, 'bad'],
  ];
  for (const bad of badRowCases) {
    assert.equal(readLiveFlowTail({ v: 1, coin: 'BTC', cell: CELL_NAMES, pnl: PNL_IDS, size: SIZE_IDS, at: dayStart + MIN, since: dayStart, rows: [encodeRow(r0), bad] }), null, 'tail must refuse whole file on bad row');
  }
  // Non-ascending t refused whole (duplicate and decreasing)
  assert.equal(readLiveFlowTail(tailJson([r0, r0], dayStart + 2 * MIN, dayStart)), null);
  assert.equal(readLiveFlowTail(tailJson([r1, r0], dayStart + 2 * MIN, dayStart)), null);
  // Day mismatch or row outside UTC day refused whole
  assert.equal(readLiveFlowDay(dayJson('2026-12-08', [r0]), '2026-12-09'), null);
  assert.equal(readLiveFlowDay(dayJson('2026-12-08', [makeRow(dayStart + DAY)]), '2026-12-08'), null);
  assert.equal(readLiveFlowDay(dayJson('2026-02-30', []), '2026-02-30'), null);
  // Rollup rejects minute-aligned non-hour t and hours !== 1
  assert.equal(readLiveFlowRollup(rollupJson([makeRow(dayStart + MIN, { coverMs: MIN })])), null);
  assert.equal(readLiveFlowRollup({ ...rollupJson([h0]), hours: 4 }), null);
  // Wrong version / coin / headers refused
  assert.equal(readLiveFlowTail({ ...tailJson([r0], dayStart, dayStart), v: 2 }), null);
  assert.equal(readLiveFlowTail({ ...tailJson([r0], dayStart, dayStart), coin: 'ETH' }), null);
  assert.equal(readLiveFlowTail({ ...tailJson([r0], dayStart, dayStart), cell: CELL_NAMES.slice(0, 4) }), null);
  assert.equal(readLiveFlowTail({ ...tailJson([r0], dayStart, dayStart), since: dayStart + 123 }), null);
});

/* ------------------------------------------------ deduplication & bucketing -- */

test('no minute counted twice across day file, tail and 1h rollup', () => {
  const h10 = Date.UTC(2026, 11, 8, 10, 0, 0);
  const h11 = h10 + HOUR;
  const h12 = h11 + HOUR;

  // Tail replaces same minute in day file
  const dayM0 = makeRow(h11, { pnl: eight(i => i === 0 ? [100, 0, 0, 0, 0, 0] : ZERO_CELL) });
  const tailM0 = makeRow(h11, { pnl: eight(i => i === 0 ? [250, 0, 0, 0, 0, 0] : ZERO_CELL) });
  const tailM1 = makeRow(h11 + MIN, { pnl: eight(i => i === 0 ? [50, 0, 0, 0, 0, 0] : ZERO_CELL) });
  const mergedMins = mergeLiveMinutes([dayM0], [tailM0, tailM1]);
  assert.equal(mergedMins.length, 2);
  assert.equal(mergedMins[0]!.all[0], 250, 'tail replaces day file for the same minute');
  assert.equal(mergedMins[1]!.all[0], 50);

  // 1h rollup vs minutes for tfMs >= HOUR:
  // - h10: only in rollup (bought = 1000) -> rollup used
  // - h11: in rollup (bought = 2000, coverMs = HOUR) AND all 60 minutes in day+tail (bought = 3000, coverMs = HOUR) -> minutes used (3000, NOT 5000!)
  // - h12: only in minutes (10 minutes, bought = 600) -> minutes used
  const rollupH10 = makeRow(h10, { coverMs: HOUR, pnl: eight(i => i === 0 ? [1000, 0, 0, 0, 0, 0] : ZERO_CELL) });
  const rollupH11 = makeRow(h11, { coverMs: HOUR, pnl: eight(i => i === 0 ? [2000, 0, 0, 0, 0, 0] : ZERO_CELL) });
  const minsH11 = Array.from({ length: 60 }, (_, m) => makeRow(h11 + m * MIN, { pnl: eight(i => i === 0 ? [50, 0, 0, 0, 0, 0] : ZERO_CELL) }));
  const minsH12 = Array.from({ length: 10 }, (_, m) => makeRow(h12 + m * MIN, { pnl: eight(i => i === 0 ? [60, 0, 0, 0, 0, 0] : ZERO_CELL) }));

  const data: LiveFlowDataView = { dayRows: [...minsH11.slice(0, 55), ...minsH12.slice(0, 5)], tailRows: [...minsH11.slice(55), ...minsH12.slice(5)], tailAt: h12 + 10 * MIN, rollupRows: [rollupH10, rollupH11] };
  const merged = mergeLiveRowsForTf(data, HOUR, null);
  const bars = buildLiveFlowBars(merged, HOUR, { kind: 'preset', group: 'all' });
  assert.equal(bars.length, 3);
  assert.equal(bars[0]!.t, h10); assert.equal(bars[0]!.bought, 1000); assert.equal(bars[0]!.coverMs, HOUR);
  assert.equal(bars[1]!.t, h11); assert.equal(bars[1]!.bought, 3000, 'minutes replace rollup for h11 without double counting'); assert.equal(bars[1]!.coverMs, HOUR);
  assert.equal(bars[2]!.t, h12); assert.equal(bars[2]!.bought, 600); assert.equal(bars[2]!.coverMs, 10 * MIN); assert.equal(bars[2]!.partial, true);

  // If tail only overlaps the last 10 min of h11 while today's day file hasn't arrived yet, rollup (60 min) wins without double counting
  const partialOverlap: LiveFlowDataView = { dayRows: [], tailRows: [...minsH11.slice(50), ...minsH12], tailAt: h12 + 10 * MIN, rollupRows: [rollupH10, rollupH11] };
  const barsPartial = buildLiveFlowBars(mergeLiveRowsForTf(partialOverlap, HOUR, null), HOUR, { kind: 'preset', group: 'all' });
  assert.equal(barsPartial[1]!.bought, 2000, 'full rollup hour is not clobbered or double-counted by partial tail overlap');
  assert.equal(barsPartial[1]!.coverMs, HOUR);
});

test('bars add up to the minutes across groups (+PnL, −PnL, Everyone, single band, No group)', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const rows = [
    makeRow(t0, {
      pnl: eight(i => i === 0 ? [100, 10, 20, 30, 5, 2] : i === 4 ? [10, 50, 40, 5, 0, 3] : ZERO_CELL),
      pnlOther: [7, 8, 9, 10, 1, 2],
    }),
    makeRow(t0 + MIN, {
      pnl: eight(i => i === 1 ? [200, 30, 40, 10, 0, 0] : i === 6 ? [0, 20, 80, 15, 4, 1] : ZERO_CELL),
      pnlOther: [3, 2, 1, 0, 0, 0],
    }),
    makeRow(t0 + 2 * MIN, {
      pnl: eight(i => i === 3 ? [50, 5, 5, 25, 2, 1] : ZERO_CELL),
    }),
  ];
  const picks: LiveFlowPick[] = [
    { kind: 'preset', group: 'profitable' },
    { kind: 'preset', group: 'losing' },
    { kind: 'preset', group: 'all' },
    { kind: 'band', split: 'pnl', key: 'pnl8', index: 0 },
    { kind: 'other', split: 'pnl' },
  ];
  for (const pick of picks) {
    const [bar] = buildLiveFlowBars(rows, 5 * MIN, pick);
    assert.ok(bar);
    const sumBought = rows.reduce((s, r) => s + cellBought(cellOfGroup(r, pick)), 0);
    const sumSold = rows.reduce((s, r) => s + cellSold(cellOfGroup(r, pick)), 0);
    const sumNet = rows.reduce((s, r) => s + cellNet(cellOfGroup(r, pick)), 0);
    assert.equal(bar.bought, sumBought);
    assert.equal(bar.sold, sumSold);
    assert.equal(bar.net, sumNet);
  }
  // Profitable + losing + other === Everyone
  const [pos] = buildLiveFlowBars(rows, 5 * MIN, { kind: 'preset', group: 'profitable' });
  const [neg] = buildLiveFlowBars(rows, 5 * MIN, { kind: 'preset', group: 'losing' });
  const [oth] = buildLiveFlowBars(rows, 5 * MIN, { kind: 'other', split: 'pnl' });
  const [all] = buildLiveFlowBars(rows, 5 * MIN, { kind: 'preset', group: 'all' });
  assert.equal(pos!.bought + neg!.bought + oth!.bought, all!.bought);
  assert.equal(pos!.sold + neg!.sold + oth!.sold, all!.sold);
  assert.equal(pos!.net + neg!.net + oth!.net, all!.net);
});

test('partial candles are flagged hollow, complete candles solid, and zero-coverage slots are gaps', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const c0 = Array.from({ length: 5 }, (_, m) => makeRow(t0 + m * MIN, { coverMs: MIN, pnl: eight(i => i === 0 ? [100, 0, 0, 0, 0, 0] : ZERO_CELL) }));
  // Candle 1: only 3 of 5 minutes recorded -> 60% partial
  const c1 = Array.from({ length: 3 }, (_, m) => makeRow(t0 + 5 * MIN + m * MIN, { coverMs: MIN, pnl: eight(i => i === 0 ? [100, 0, 0, 0, 0, 0] : ZERO_CELL) }));
  // Candle 2: no rows -> gap
  // Candle 3: 5 minutes, one with 30s outage -> 90% partial
  const c3 = Array.from({ length: 5 }, (_, m) => makeRow(t0 + 15 * MIN + m * MIN, { coverMs: m === 2 ? 30_000 : MIN, pnl: eight(i => i === 0 ? [100, 0, 0, 0, 0, 0] : ZERO_CELL) }));

  const bars = buildLiveFlowBars([...c0, ...c1, ...c3], 5 * MIN, { kind: 'preset', group: 'all' });
  assert.equal(bars.length, 3, 'gap candle produces no bar');
  assert.equal(bars[0]!.t, t0); assert.equal(bars[0]!.partial, false); assert.equal(bars[0]!.coverShare, 1);
  assert.equal(bars[1]!.t, t0 + 5 * MIN); assert.equal(bars[1]!.partial, true); assert.equal(bars[1]!.coverShare, 0.6);
  assert.equal(bars[2]!.t, t0 + 15 * MIN); assert.equal(bars[2]!.partial, true); assert.equal(bars[2]!.coverShare, 0.9);
  assert.match(liveFlowTableFoot(bars[1]!, true), /60% recorded/);
  assert.doesNotMatch(liveFlowTableFoot(bars[0]!, true), /recorded/);
});

test('units: coins divide each row by its own price before summing, never total dollars over one price', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const r0 = makeRow(t0, { price: 100_000, pnl: eight(i => i === 0 ? [100_000, 0, 0, 0, 0, 0] : ZERO_CELL) }); // 1.0 BTC bought
  const r1 = makeRow(t0 + MIN, { price: 50_000, pnl: eight(i => i === 0 ? [100_000, 0, 0, 0, 0, 0] : ZERO_CELL) }); // 2.0 BTC bought
  const [bar] = buildLiveFlowBars([r0, r1], 5 * MIN, { kind: 'preset', group: 'all' });
  assert.ok(bar);
  assert.equal(bar.bought, 200_000);
  assert.ok(Math.abs(bar.boughtCoin - 3) < 1e-12, `expected 3 BTC, got ${bar.boughtCoin}`);
  assert.ok(Math.abs(bar.netCoin - 3) < 1e-12);

  try {
    setUnits('usd');
    const usdCard = liveFlowCardLines(bar, { kind: 'preset', group: 'all' }, '5m', false);
    assert.equal(usdCard.find(l => l.label === 'Bought')?.text, '$200K');
    setUnits('coin');
    const coinCard = liveFlowCardLines(bar, { kind: 'preset', group: 'all' }, '5m', true);
    assert.equal(coinCard.find(l => l.label === 'Bought')?.text, '3 BTC');
  } finally {
    setUnits('usd');
  }
});

/* ------------------------------------------- table, colours, sign & Range -- */

test('table rows add up to Everyone across both PnL and size splits, full and capped', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const pnl = eight(i => [100 * (i + 1), 10 * (i + 1), 20 * (i + 1), 30 * (i + 1), i, 1]);
  const size = eight(i => [50 * (i + 1), 5 * (i + 1), 10 * (i + 1), 15 * (i + 1), 0, 0]);
  const pnlOther: LiveCell = [55, 44, 33, 22, 11, 9];
  const makers: LiveCell = [12, 8, 6, 4, 0, 0];
  const row = makeRow(t0, { price: 80_000, pnl, pnlOther, size, makers });
  const totalBought = cellBought(row.all), totalSold = cellSold(row.all), totalNet = cellNet(row.all);

  for (const split of ['pnl', 'size'] as const) {
    for (const cap of [9, 6, 3, 1]) {
      const rows = liveFlowTableRows([row], split, cap);
      assert.equal(rows.length, Math.min(9, cap));
      const sumB = rows.reduce((s, r) => s + r.bought, 0);
      const sumS = rows.reduce((s, r) => s + r.sold, 0);
      const sumN = rows.reduce((s, r) => s + r.net, 0);
      assert.equal(sumB, totalBought, `${split} cap=${cap} bought adds up to Everyone`);
      assert.equal(sumS, totalSold, `${split} cap=${cap} sold adds up to Everyone`);
      assert.equal(sumN, totalNet, `${split} cap=${cap} net adds up to Everyone`);
      const sumBC = rows.reduce((s, r) => s + r.boughtCoin, 0);
      const sumSC = rows.reduce((s, r) => s + r.soldCoin, 0);
      assert.ok(Math.abs(sumBC - totalBought / 80_000) < 1e-9);
      assert.ok(Math.abs(sumSC - totalSold / 80_000) < 1e-9);
      if (cap < 9) assert.equal(rows[rows.length - 1]!.pick, null, 'overflow row is not pickable');
    }
  }
});

test('two-sided colours: positive buy, negative sell, tie neutral; no minus sign on named parts; not known shown only when non-zero', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const p = paletteOf('dark');
  assert.equal(liveFlowInfoColor(100), 'below');
  assert.equal(liveFlowInfoColor(-100), 'above');
  assert.equal(liveFlowInfoColor(0), 'text');

  // Tie candle: bought === sold (1000 === 1000), zero unknown
  const tieRow = makeRow(t0, { pnl: eight(i => i === 0 ? [600, 300, 700, 400, 0, 0] : ZERO_CELL) });
  const [tieBar] = buildLiveFlowBars([tieRow], MIN, { kind: 'preset', group: 'all' });
  assert.ok(tieBar);
  assert.equal(tieBar.net, 0);
  const tieCard = liveFlowCardLines(tieBar, { kind: 'preset', group: 'all' }, '1m', false);
  assert.equal(tieCard.find(l => l.label === 'Net')?.color, 'text', 'tie has neither buy nor sell colour');
  assert.equal(tieCard.find(l => l.label === 'Not known'), undefined, 'Not known omitted when zero');
  // Four parts have no minus signs and carry buy/sell colours
  const lo = tieCard.find(l => l.label === '≈ Opened longs')!;
  const sc = tieCard.find(l => l.label === '≈ Closed shorts')!;
  const so = tieCard.find(l => l.label === '≈ Opened shorts')!;
  const lc = tieCard.find(l => l.label === '≈ Closed longs')!;
  assert.equal(lo.color, 'below'); assert.equal(sc.color, 'below');
  assert.equal(so.color, 'above'); assert.equal(lc.color, 'above');
  for (const part of [lo, sc, so, lc]) assert.doesNotMatch(part.text, /[-−]/, 'no minus sign beside named opened/closed part');

  // Table net cell on tie has undefined (neutral) colour
  const tRows = liveFlowTableRows([tieRow], 'pnl', 9);
  const cells = liveFlowTableCells(tRows, p, false);
  assert.equal(cells[0]![3]!.color, undefined, 'table Net tie cell has neither colour');

  // Candle with non-zero unknown shows Not known line in card, table summary and Range summary
  const unkRow = makeRow(t0, { pnl: eight(i => i === 0 ? [500, 100, 200, 50, 75, 25] : ZERO_CELL) });
  const [unkBar] = buildLiveFlowBars([unkRow], MIN, { kind: 'preset', group: 'all' });
  assert.ok(unkBar);
  const unkCard = liveFlowCardLines(unkBar, { kind: 'preset', group: 'all' }, '1m', false);
  const unkLine = unkCard.find(l => l.label === 'Not known');
  assert.ok(unkLine);
  assert.match(unkLine.text, /\$75 bought/);
  assert.match(unkLine.text, /\$25 sold/);
  const summary = liveFlowTableSummary(unkBar, { kind: 'preset', group: 'all' }, false);
  assert.ok(summary.lines.some(l => l.label === 'Not known'));

  // Title helper
  assert.equal(liveFlowTitle({ kind: 'preset', group: 'profitable' }), '+PnL traders\' market orders');
  assert.equal(liveFlowTitle({ kind: 'preset', group: 'losing' }), '−PnL traders\' market orders');
  assert.equal(liveFlowTitle({ kind: 'preset', group: 'all' }), 'Everyone\'s market orders');
  assert.equal(liveFlowTitle({ kind: 'other', split: 'pnl' }), 'No group: market orders');
});

test('Range summary sums Bought, Sold, Net, four parts, Not known and share recorded', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const r0 = makeRow(t0, { coverMs: MIN, pnl: eight(i => i === 0 ? [1000, 200, 300, 400, 50, 0] : ZERO_CELL) });
  const r1 = makeRow(t0 + MIN, { coverMs: 30_000, pnl: eight(i => i === 0 ? [500, 100, 100, 200, 0, 20] : ZERO_CELL) });
  const bars = buildLiveFlowBars([r0, r1], MIN, { kind: 'preset', group: 'profitable' });
  const held = { key: 'k', pick: { kind: 'preset', group: 'profitable' } as LiveFlowPick, tfMs: MIN, tfName: '1m', bars, since: t0, replayAt: null, capped: false };
  const sel = { t0, t1: t0 + 2 * MIN, p0: null, p1: null, draft: false, live: false, pane: 'positions' as const };
  const stretch = liveFlowStretch(held, sel);
  assert.equal(stretch.bought, 2150);
  assert.equal(stretch.sold, 720);
  assert.equal(stretch.net, 1430);
  assert.equal(stretch.coverMs, 90_000);
  assert.equal(stretch.coverShare, 0.75);

  const lines = liveFlowRangeLines(sel, held, true, false);
  assert.equal(lines.find(l => l.key === 'lf-net')?.tone, 'buy');
  assert.equal(lines.find(l => l.key === 'lf-cover')?.cells[1], '75%');
  assert.ok(lines.find(l => l.key === 'lf-unk'));
});

/* ------------------------------------------- incremental candle cache -- */

test('LiveFlowCandleCache reuses closed candle objects and rebuilds only the open candle on a tail tick', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const c0 = Array.from({ length: 5 }, (_, m) => makeRow(t0 + m * MIN, { pnl: eight(i => i === 0 ? [100, 0, 0, 0, 0, 0] : ZERO_CELL) }));
  const c1 = Array.from({ length: 5 }, (_, m) => makeRow(t0 + 5 * MIN + m * MIN, { pnl: eight(i => i === 0 ? [200, 0, 0, 0, 0, 0] : ZERO_CELL) }));
  const open1 = [makeRow(t0 + 10 * MIN, { coverMs: 20_000, pnl: eight(i => i === 0 ? [50, 0, 0, 0, 0, 0] : ZERO_CELL) })];
  const open2 = [makeRow(t0 + 10 * MIN, { coverMs: 40_000, pnl: eight(i => i === 0 ? [175, 0, 0, 0, 0, 0] : ZERO_CELL) })];
  const pick: LiveFlowPick = { kind: 'preset', group: 'profitable' };
  const cache = new LiveFlowCandleCache();

  const bars1 = cache.get({ historyVersion: 1, tailVersion: 1, tailChangedFrom: t0 + 10 * MIN, pick, tfMs: 5 * MIN, t0, t1: t0 + 15 * MIN, replayAt: null }, { dayRows: [...c0, ...c1], tailRows: open1, tailAt: t0 + 10 * MIN + 20_000, rollupRows: [] });
  assert.equal(bars1.length, 3);
  assert.equal(cache.lastRebuilt, 3);

  // Repeat frame: zero work
  const barsSame = cache.get({ historyVersion: 1, tailVersion: 1, tailChangedFrom: t0 + 10 * MIN, pick, tfMs: 5 * MIN, t0, t1: t0 + 15 * MIN, replayAt: null }, { dayRows: [...c0, ...c1], tailRows: open1, tailAt: t0 + 10 * MIN + 20_000, rollupRows: [] });
  assert.equal(barsSame, bars1);
  assert.equal(cache.lastRebuilt, 0);

  // Tail update touches only t0 + 10 * MIN -> only open candle rebuilt, closed candles keep exact reference
  const bars2 = cache.get({ historyVersion: 1, tailVersion: 2, tailChangedFrom: t0 + 10 * MIN, pick, tfMs: 5 * MIN, t0, t1: t0 + 15 * MIN, replayAt: null }, { dayRows: [...c0, ...c1], tailRows: open2, tailAt: t0 + 10 * MIN + 40_000, rollupRows: [] });
  assert.equal(cache.lastRebuilt, 1, 'only the open candle is rebuilt on a tail tick');
  assert.equal(bars2[0], bars1[0], 'closed candle 0 keeps object identity');
  assert.equal(bars2[1], bars1[1], 'closed candle 1 keeps object identity');
  assert.notEqual(bars2[2], bars1[2]);
  assert.equal(bars2[2]!.bought, 175);
});

/* ------------------------------------------- reader gate, clock, queue -- */

test('gate: nothing asked when not a member, hidden, other coin or other view', async () => {
  const asked: string[] = [];
  let pass: string | null = 'pass-1';
  const lf = new LiveFlows(async url => { asked.push(url); return { status: 200, body: null }; }, () => pass, () => LEVELS_URL);
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  const base = { t0: now - 2 * HOUR, t1: now + 10 * MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' };

  // Not a member
  pass = null;
  lf.ensure(base);
  await flush();
  assert.equal(asked.length, 0, 'nothing asked without pass');

  // Hidden page
  pass = 'pass-1';
  lf.ensure({ ...base, visible: false });
  await flush();
  assert.equal(asked.length, 0, 'nothing asked while hidden');

  // Other coin
  lf.ensure({ ...base, coin: 'ETH' });
  await flush();
  assert.equal(asked.length, 0, 'nothing asked on other coin');

  // Other view (New positions)
  lf.ensure({ ...base, active: false });
  await flush();
  assert.equal(asked.length, 0, 'nothing asked in another view');
});

test('tail clock (a minute live reaching present), today (5m), ended day (once) and rollup (15m)', async () => {
  const asked: string[] = [];
  const day = Date.UTC(2026, 11, 8, 0, 0, 0);
  let now = day + 12 * HOUR + 30_000;
  const tailUrl = liveFlowUrls(LEVELS_URL)!.tail;
  const todayUrl = liveFlowUrls(LEVELS_URL)!.day('2026-12-08');
  const yestUrl = liveFlowUrls(LEVELS_URL)!.day('2026-12-07');
  const rollupUrl = liveFlowUrls(LEVELS_URL)!.rollup;

  const lf = new LiveFlows(async url => {
    asked.push(url);
    if (url === tailUrl) return { status: 200, body: tailJson([makeRow(Math.floor(now / MIN) * MIN, { coverMs: 30_000 })], now, day - DAY) };
    if (url === todayUrl) return { status: 200, body: dayJson('2026-12-08', [makeRow(day + 11 * HOUR)]) };
    if (url === yestUrl) return { status: 200, body: dayJson('2026-12-07', [makeRow(day - HOUR)]) };
    if (url === rollupUrl) return { status: 200, body: rollupJson([makeRow(day - HOUR, { coverMs: HOUR })]) };
    return { status: 404, body: null };
  }, () => 'pass-1', () => LEVELS_URL);

  // Initial short-candle 2-day live view: asks tail, then today, then yesterday (newest first)
  lf.ensure({ t0: day - 6 * HOUR, t1: now + 5 * MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [tailUrl, todayUrl, yestUrl]);
  assert.equal(lf.since, day - DAY);

  // 5 s later: tail not due yet
  asked.length = 0;
  now += 5_000;
  lf.ensure({ t0: day - 6 * HOUR, t1: now + 5 * MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, []);

  // A minute after the initial fetch: tail re-asked, days NOT re-asked
  now += LIVE_FLOW_TAIL_MS - 5_000;
  lf.ensure({ t0: day - 6 * HOUR, t1: now + 5 * MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [tailUrl]);

  // Panned away from present: tail NOT asked even past a minute
  asked.length = 0;
  now += LIVE_FLOW_TAIL_MS;
  lf.ensure({ t0: day - 6 * HOUR, t1: day + 2 * HOUR, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [], 'tail not asked when view does not reach present');

  // 5 minutes later: today re-asked, ended day NOT re-asked
  now += LIVE_FLOW_TODAY_MS;
  lf.ensure({ t0: day - 6 * HOUR, t1: day + 2 * HOUR, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [todayUrl], 'today re-asked every 5 min; ended day asked once');

  // Long candle (>= 1h): asks rollup, then re-asks rollup only after 15 min while today refreshes every 5 min
  asked.length = 0;
  lf.ensure({ t0: day - 5 * DAY, t1: day + 2 * HOUR, tfMs: HOUR, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [rollupUrl]);

  // 5 min later: today refreshes, rollup does NOT
  asked.length = 0;
  now += LIVE_FLOW_TODAY_MS;
  lf.ensure({ t0: day - 5 * DAY, t1: day + 2 * HOUR, tfMs: HOUR, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [todayUrl]);

  // 10 min after rollup: today refreshes, rollup STILL does NOT
  asked.length = 0;
  now += LIVE_FLOW_TODAY_MS;
  lf.ensure({ t0: day - 5 * DAY, t1: day + 2 * HOUR, tfMs: HOUR, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [todayUrl]);

  // 15 min after rollup: both rollup and today refresh
  asked.length = 0;
  now += LIVE_FLOW_ROLLUP_MS - 2 * LIVE_FLOW_TODAY_MS;
  lf.ensure({ t0: day - 5 * DAY, t1: day + 2 * HOUR, tfMs: HOUR, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.deepEqual(asked, [rollupUrl, todayUrl]);
});

test('one request at a time, newest day first, 3-day short cap, and at most 8 days held', async () => {
  const day = Date.UTC(2026, 11, 10, 0, 0, 0);
  const now = day + 12 * HOUR;
  let inFlight = 0, maxInFlight = 0;
  const order: string[] = [];

  const lf = new LiveFlows(async url => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    order.push(url);
    await tick();
    inFlight--;
    const m = /live-flows\/(\d{4}-\d{2}-\d{2})\.json$/.exec(url);
    if (m) {
      const dStart = Date.parse(`${m[1]}T00:00:00Z`);
      return { status: 200, body: dayJson(m[1]!, [makeRow(dStart + HOUR)]) };
    }
    return { status: 200, body: tailJson([], now, day - 30 * DAY) };
  }, () => 'pass-1', () => LEVELS_URL);

  // 5-day view of 5m candles -> capped to newest 3 days, newest first, 1 request at a time
  lf.ensure({ t0: now - 5 * DAY, t1: now - 2 * HOUR, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  assert.equal(lf.capped, true);
  await flush(25);
  assert.equal(maxInFlight, 1, 'strictly one request in flight at a time');
  const expectedDays = [utcDayName(day), utcDayName(day - DAY), utcDayName(day - 2 * DAY), utcDayName(day - 3 * DAY)];
  const fetchedDays = order.map(u => /live-flows\/(\d{4}-\d{2}-\d{2})\.json$/.exec(u)?.[1]).filter((d): d is string => typeof d === 'string');
  assert.equal(fetchedDays[0], expectedDays[0], 'newest day asked first');
  assert.ok(fetchedDays.length <= LIVE_FLOW_SHORT_MAX_DAYS + 1, 'capped to newest 3 days of the view');
  for (let i = 1; i < fetchedDays.length; i++) assert.ok(fetchedDays[i]! < fetchedDays[i - 1]!, 'days fetched strictly newest first');

  // Pan across 12 distinct days -> cache never holds more than LIVE_FLOW_DAYS_KEPT (8)
  for (let offset = 0; offset < 12; offset++) {
    const d = day - offset * DAY;
    lf.ensure({ t0: d, t1: d + 12 * HOUR, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
    await flush();
    assert.ok(lf.heldDays <= LIVE_FLOW_DAYS_KEPT, `heldDays ${lf.heldDays} exceeds ${LIVE_FLOW_DAYS_KEPT}`);
  }
  assert.equal(lf.heldDays, LIVE_FLOW_DAYS_KEPT);
});

test('404 on tail marks featureOff (not past day 404); 403 refusal stops asks until accessChanged; 503 respects Retry-After', async () => {
  const day = Date.UTC(2026, 11, 8, 0, 0, 0);
  let now = day + 12 * HOUR;
  let responder: (url: string) => LiqAnswer = () => ({ status: 404, body: null });
  let calls = 0;
  let refusedPass: string | null = null;
  const lf = new LiveFlows(async url => { calls++; return responder(url); }, () => 'pass-1', () => LEVELS_URL, p => { refusedPass = p; });

  // 404 on tail -> featureOff
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(lf.featureOff, true);
  assert.equal(calls, 1);

  // Subsequent ensures ask nothing while featureOff
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now: now + 60_000, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(calls, 1);

  // 404 on an older day file is a gap, NOT featureOff
  lf.accessChanged();
  assert.equal(lf.featureOff, false);
  calls = 0;
  responder = () => ({ status: 404, body: null });
  lf.ensure({ t0: day - 2 * DAY, t1: day - DAY, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(lf.featureOff, false, '404 on an older day file must not disable the feature');

  // 403 plus_required stops asks until accessChanged
  lf.accessChanged();
  responder = () => ({ status: 403, body: { error: 'plus_required' } });
  calls = 0;
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(lf.refused, true);
  assert.equal(refusedPass, 'pass-1');
  const callsAfterRefusal = calls;
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now: now + 600_000, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(calls, callsAfterRefusal, 'no further asks after 403 refusal');

  // accessChanged clears refusal; test 503 with Retry-After: 120s
  lf.accessChanged();
  responder = () => ({ status: 503, body: null, retryAfter: 120 });
  calls = 0;
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(calls, 2, 'tail failed 503, then tried today day file once');
  assert.equal(lf.trouble, 'not-ready');

  calls = 0;
  now += 60_000; // still within 120s Retry-After
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(calls, 0, 'respects 120s Retry-After');

  now += 60_000; // 120s elapsed
  responder = url => url.endsWith('/live-flows.json')
    ? { status: 200, body: tailJson([], now, day) }
    : { status: 200, body: dayJson('2026-12-08', []) };
  lf.ensure({ t0: now - HOUR, t1: now + MIN, tfMs: 5 * MIN, now, visible: true, replayAt: null, active: true, coin: 'BTC' });
  await flush();
  assert.equal(calls, 2, 'retries once Retry-After elapses');
  assert.equal(lf.trouble, null);
});

test('replay: asks no tail and includes only whole minutes and whole hours before replayAt', async () => {
  const day = Date.UTC(2026, 11, 8, 0, 0, 0);
  const h10 = day + 10 * HOUR;
  const replayAt = h10 + 3 * MIN + 30_000; // 10:03:30 UTC
  const asked: string[] = [];
  const lf = new LiveFlows(async url => {
    asked.push(url);
    return {
      status: 200,
      body: dayJson('2026-12-08', [
        makeRow(h10, { pnl: eight(i => i === 0 ? [100, 0, 0, 0, 0, 0] : ZERO_CELL) }),
        makeRow(h10 + MIN, { pnl: eight(i => i === 0 ? [200, 0, 0, 0, 0, 0] : ZERO_CELL) }),
        makeRow(h10 + 2 * MIN, { pnl: eight(i => i === 0 ? [300, 0, 0, 0, 0, 0] : ZERO_CELL) }),
        // 10:03 ends at 10:04 > 10:03:30 -> NOT a whole minute before replayAt
        makeRow(h10 + 3 * MIN, { pnl: eight(i => i === 0 ? [999, 0, 0, 0, 0, 0] : ZERO_CELL) }),
        makeRow(h10 + 4 * MIN, { pnl: eight(i => i === 0 ? [999, 0, 0, 0, 0, 0] : ZERO_CELL) }),
      ]),
    };
  }, () => 'pass-1', () => LEVELS_URL);

  lf.ensure({ t0: h10, t1: h10 + 10 * MIN, tfMs: 5 * MIN, now: day + 12 * HOUR, visible: true, replayAt, active: true, coin: 'BTC' });
  await flush();
  assert.ok(asked.every(u => !u.endsWith('/live-flows.json')), 'replay never asks the live tail');

  const rows = mergeLiveRowsForTf(lf.dataView(), 5 * MIN, replayAt);
  assert.deepEqual(rows.map(r => r.t), [h10, h10 + MIN, h10 + 2 * MIN]);
  const [bar] = buildLiveFlowBars(rows, 5 * MIN, { kind: 'preset', group: 'all' });
  assert.ok(bar);
  assert.equal(bar.bought, 600, 'only whole minutes before replayAt counted');
  assert.equal(bar.partial, true, '3 of 5 minutes covered -> hollow');

  // Hourly rollup row spanning replayAt (10:00..11:00) is excluded; whole prior hour (09:00..10:00) included
  const h09 = h10 - HOUR;
  const hRows = mergeLiveRowsForTf({
    dayRows: lf.dataView().dayRows,
    tailRows: [],
    tailAt: null,
    rollupRows: [
      makeRow(h09, { coverMs: HOUR, pnl: eight(i => i === 0 ? [5000, 0, 0, 0, 0, 0] : ZERO_CELL) }),
      makeRow(h10, { coverMs: HOUR, pnl: eight(i => i === 0 ? [99999, 0, 0, 0, 0, 0] : ZERO_CELL) }),
    ],
  }, HOUR, replayAt);
  const hBars = buildLiveFlowBars(hRows, HOUR, { kind: 'preset', group: 'all' });
  assert.equal(hBars.length, 2);
  assert.equal(hBars[0]!.t, h09); assert.equal(hBars[0]!.bought, 5000); assert.equal(hBars[0]!.partial, false);
  assert.equal(hBars[1]!.t, h10); assert.equal(hBars[1]!.bought, 600); assert.equal(hBars[1]!.partial, true);
});

test('saved view in lmf.positions defaults to positions, persists flow, and rejects unknown values', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  assert.equal(readPositionsSettings(null).view, 'positions');
  assert.equal(readPositionsSettings('{"v":1,"view":"flow"}').view, 'flow');
  assert.equal(readPositionsSettings('{"v":1,"view":"other"}').view, 'positions');

  const prefs = new PositionsPrefs(storage);
  assert.equal(prefs.value.view, 'positions');
  prefs.set({ view: 'flow' });
  assert.equal(prefs.value.view, 'flow');
  assert.equal(JSON.parse(data.get(POSITIONS_STORE)!).view, 'flow');
  assert.equal(new PositionsPrefs(storage).value.view, 'flow');
});

test('pane and help wiring: view segment, hidden controls in flow view, and no forbidden methodology text', () => {
  const pane = fs.readFileSync('src/app/panes/positions-pane.ts', 'utf8');
  const main = fs.readFileSync('src/app/main.ts', 'utf8');
  const help = fs.readFileSync('src/app/help.ts', 'utf8');
  const guide = fs.readFileSync('src/app/guide/content.ts', 'utf8');
  assert.match(pane, /New positions/);
  assert.match(pane, /Market orders/);
  assert.match(pane, /this\.#sizes\.hidden !== isFlow/);
  assert.match(pane, /this\.#legend\.hidden !== isFlow/);
  assert.match(main, /new LiveFlows\(/);
  assert.match(help, /id: 'flow'/);
  assert.match(guide, /\*\*Market orders\*\*/);
});

test('the one sentence names the group and the side that led; a candle about even leans neither way', () => {
  setUnits('usd');
  const bar = (bought: number, sold: number, net = bought - sold): LiveFlowBar => ({ t: 0, coverMs: MIN, coverShare: 1, partial: false, usd: ZERO_CELL, coin: ZERO_CELL, bought, sold, net, boughtCoin: 0, soldCoin: 0, netCoin: 0 });
  const everyone = { kind: 'preset', group: 'all' } as const;
  assert.match(liveFlowHeadline(bar(5e6, 2e6), everyone, false, false), /^Everyone: .*3M.* more bought than sold$/);
  assert.match(liveFlowHeadline(bar(2e6, 5e6), everyone, true, false), /more sold than bought · unusually large$/);
  assert.equal(liveFlowHeadline(bar(1e6, 1.01e6), everyone, true, false), 'Everyone: bought and sold about even');
  assert.deepEqual([flowLean(bar(0, 0)), flowLean(bar(1, 0)), flowLean(bar(0, 1))], [0, 1, -1]);
});

test('only a candle far past the ones before it stands out, on either side; one recorded in part is no baseline', () => {
  const nets = Array.from({ length: 20 }, (_, i) => (i % 2 ? 1 : -1) * (10 + i % 3));
  nets.push(-60, 11);
  const bars = nets.map((net, i): LiveFlowBar => ({ t: i, coverMs: MIN, coverShare: 1, partial: i === 3, usd: ZERO_CELL, coin: ZERO_CELL, bought: 0, sold: 0, net: i === 3 ? 9_000 : net, boughtCoin: 0, soldCoin: 0, netCoin: 0 }));
  assert.deepEqual([...unusualFlow(bars, b => b.net, { length: 72, mult: 2 })], [20]);
});
