import test from 'node:test';
import assert from 'node:assert/strict';
import { along, between, compareWords, crossed, curve, metBy, shareOfEveryone, walkSide, walksOf, within, columnName, type BandColumn } from '../src/app/liq-band/model.ts';
import { mostOf, rowHistory, venueShares } from '../src/app/heatmap/rest-card.ts';
import { onTheWay, type LiqStanding } from '../src/app/liq-levels.ts';

/** Bins of 10: longs under 100, shorts over it. */
const standing = (): LiqStanding => {
  const k = Int32Array.from([7, 8, 9, 10, 11, 12]), longs = [30, 20, 10, 0, 0, 0], shorts = [0, 0, 0, 5, 15, 40], sum = (a: number[]): Float64Array => { const out = new Float64Array(a.length + 1); a.forEach((v, i) => { out[i + 1] = out[i]! + v; }); return out; };
  return { k, step: 10, long: sum(longs), short: sum(shorts) };
};
const col = (kind: BandColumn['kind'], group: BandColumn['group']): BandColumn => ({ key: `${kind}|${group}`, kind, group });

test('a selection is walked from the side the price comes from, and both ways where the price is inside it', () => {
  assert.deepEqual(walksOf(110, 130, 100), [{ way: 'up', near: 110, far: 130 }]);
  assert.deepEqual(walksOf(70, 90, 100), [{ way: 'down', near: 90, far: 70 }]);
  assert.deepEqual(walksOf(90, 120, 100), [{ way: 'up', near: 100, far: 120 }, { way: 'down', near: 100, far: 90 }]);
  assert.deepEqual(walksOf(90, 90, 100), []);
  assert.deepEqual(walksOf(90, 95, Number.NaN), []);
});

test('what a walk meets is the column\'s own sum, less what stands before the selection', () => {
  const s = standing(), up = walksOf(110, 130, 100)[0]!, down = walksOf(70, 90, 100)[0]!;
  assert.equal(metBy(s, up, 130), 55); assert.equal(metBy(s, up, 110), 0); assert.equal(metBy(s, up, 115), 7.5);
  assert.equal(metBy(s, up, 500), 55, 'cut to the selection');
  assert.equal(metBy(s, down, 70), 50); assert.equal(metBy(s, down, 90), 0);
  assert.equal(between(s, 'up', 100, 110) + metBy(s, up, 130), onTheWay(s, 100, 130)!.usd);
  assert.equal(between(s, 'down', 100, 90) + metBy(s, down, 70), onTheWay(s, 100, 70)!.usd);
});

test('a running sum begins at nothing, never falls and ends at the total', () => {
  const s = standing();
  for (const w of [...walksOf(70, 130, 100), ...walksOf(110, 130, 100)]) {
    const c = curve(s, w, 40);
    assert.equal(c[0], 0); assert.equal(c[40], metBy(s, w, w.far));
    for (let i = 1; i <= 40; i++) assert.ok(c[i]! >= c[i - 1]!);
  }
  const w = walksOf(70, 90, 100)[0]!;
  assert.equal(along(w, 0), 90); assert.equal(along(w, 1), 70); assert.equal(within(w, 60), 70);
});

test('each walk takes the colour of what its orders do', () => {
  assert.equal(walkSide('liq', 'up'), 'buy'); assert.equal(walkSide('liq', 'down'), 'sell');
  assert.equal(walkSide('stops', 'up'), 'buy'); assert.equal(walkSide('takes', 'up'), 'sell');
  assert.equal(walkSide('book', 'up'), 'sell'); assert.equal(walkSide('book', 'down'), 'buy');
});

test('columns are named by what they differ in and compared only where it is true', () => {
  const all = col('liq', 'all'), plus = col('liq', 'profitable'), minus = col('liq', 'losing'), stops = col('stops', 'all');
  assert.equal(columnName(all, [all, plus]), 'Everyone'); assert.equal(columnName(all, [all, stops]), 'Liquidations'); assert.equal(columnName(all, [all, plus, stops]), 'Everyone · Liquidations');
  const total = (column: BandColumn, name: string, value: number): { column: BandColumn; name: string; value: number } => ({ column, name, value });
  const both = [total(all, 'Everyone', 100), total(plus, '+PnL', 70)];
  assert.equal(compareWords(both), ''); assert.equal(shareOfEveryone(both[1]!, both), 70); assert.equal(shareOfEveryone(both[0]!, both), null); assert.equal(shareOfEveryone(total(stops, 'Stops', 5), both), null);
  assert.equal(compareWords([total(plus, '+PnL', 50), total(minus, '−PnL', 100)]), '−PnL: 2.00× as much as +PnL');
  assert.equal(compareWords([total(plus, '+PnL', 100), total(minus, '−PnL', 100)]), 'About even');
  assert.equal(compareWords([total(col('both', 'all'), 'Liq + stops', 100), total(all, 'Liquidations', 60)]), '', 'the same levels twice');
  assert.equal(compareWords([total(plus, '+PnL', 50), total(stops, 'Stops', 60)]), '');
  assert.equal(compareWords([total(all, 'Everyone', 100)]), '');
});

test('a drag takes every column it crosses, once', () => {
  const r = [{ key: 'a', x0: 0, x1: 10 }, { key: 'b', x0: 12, x1: 22 }, { key: 'a', x0: 30, x1: 60 }];
  assert.deepEqual(crossed(r, 5, 5).map(x => x.x0), [0]);
  assert.deepEqual(crossed(r, 40, 5).map(x => x.key), ['a', 'b']);
});

test('the heat pop-up reads one price across the picture, and names the exchanges behind it', () => {
  // 4 columns, 2 rows, [bid, ask] a cell.
  const g = { w: 4, h: 2, data: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 3, 0, 0, 8, 0, 4], bounds: { t0: 0, t1: 400 } };
  const r = rowHistory(g, 1, 0, 400, 2, 10)!;
  assert.deepEqual([...r.bid], [20, 0]); assert.deepEqual([...r.ask], [0, 60]);
  assert.deepEqual(mostOf(r), { t: 300, usd: 60 });
  assert.equal(mostOf(rowHistory(g, 0, 0, 400, 4, 1)!), null);
  assert.equal(rowHistory(g, 2, 0, 400, 4, 1), null); assert.equal(rowHistory(g, 1, 500, 600, 4, 1), null);
  const ids = [5, 9, 1, 7, 3, 2].map((usd, i) => ({ id: `v${i}`, bid: usd, ask: 0 }));
  assert.deepEqual(venueShares(ids, 'bid').map(x => [x.id, x.usd]), [['v1', 9], ['v3', 7], ['v0', 5], ['v4', 3], [null, 3]]);
  assert.deepEqual(venueShares(ids.slice(0, 5), 'bid').length, 5, 'one more than the most is named, not "1 other"');
  assert.deepEqual(venueShares(ids, 'ask'), []);
});
