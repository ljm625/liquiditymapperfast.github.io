import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeBestFirst } from '../src/core/sorted-levels.mts';
import { sortedBookFromSortedSnapshot } from '../src/core/normalize.mts';
import { applyRows } from '../src/adapters/public-depth-session.mts';

// The allocation cuts of 2026-12-05 (Research_Findings.md): the exact-size merge must equal copying and splicing, and lending held pairs
// must not change a snapshot's answer.

function lcg(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }
type Pair = [number, number];

/** The merge as it was: copy the side, then binary search and splice each update in Map order, then cut. */
function spliced(base: readonly Pair[], updates: Map<number, number>, descending: boolean, limit: number): Pair[] {
  const out = base.slice();
  for (const [price, amount] of updates) {
    let lo = 0, hi = out.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (descending ? out[mid]![0] > price : out[mid]![0] < price) lo = mid + 1; else hi = mid; }
    const hit = lo < out.length && out[lo]![0] === price;
    if (amount > 0) { if (hit) out[lo] = [price, amount]; else out.splice(lo, 0, [price, amount]); } else if (hit) out.splice(lo, 1);
  }
  if (out.length > limit) out.length = limit;
  return out;
}

function side(rand: () => number, count: number, descending: boolean): Pair[] {
  const prices = new Set<number>(); while (prices.size < count) prices.add(1 + Math.floor(rand() * 200) / 2);
  return [...prices].sort((a, b) => descending ? b - a : a - b).map(price => [price, 1 + Math.floor(rand() * 9)]);
}

test('mergeBestFirst equals copying the side and splicing each update in turn, cut included', () => {
  const rand = lcg(20261205);
  for (let round = 0; round < 20_000; round++) {
    const descending = rand() < 0.5, base = side(rand, Math.floor(rand() * 60), descending);
    const updates = new Map<number, number>();
    const n = Math.floor(rand() * 12);
    for (let i = 0; i < n; i++) {
      const price = rand() < 0.5 && base.length ? base[Math.floor(rand() * base.length)]![0] : 1 + Math.floor(rand() * 200) / 2;
      updates.set(price, rand() < 0.35 ? 0 : 1 + Math.floor(rand() * 9));
    }
    const limit = rand() < 0.3 ? Math.floor(rand() * 70) : Infinity;
    const expected = spliced(base, updates, descending, limit);
    const got = mergeBestFirst(base, updates, descending, pair => pair[0], (price, amount): Pair => [price, amount], limit);
    assert.deepEqual(got, expected, `round ${round}`);
    // Untouched levels keep their objects.
    for (const pair of got) if (!updates.has(pair[0])) assert.ok(base.includes(pair), `round ${round}: an untouched level was copied`);
  }
});

test('applyRows over a stream of updates equals the splice version, and keeps untouched frozen levels', () => {
  const rand = lcg(5);
  for (let stream = 0; stream < 300; stream++) {
    const descending = rand() < 0.5, depth = rand() < 0.5 ? 40 : null;
    let book = applyRows(side(rand, 50, descending).map(([price, amount]) => ({ price, amount })), [], descending, depth);
    let reference: Pair[] = book.map(level => [level.price, level.amount]);
    for (let message = 0; message < 60; message++) {
      const rows = Array.from({ length: Math.floor(rand() * 10) }, () => ({ price: 1 + Math.floor(rand() * 200) / 2, amount: rand() < 0.35 ? 0 : 1 + Math.floor(rand() * 9) }));
      const updates = new Map<number, number>(); for (const row of rows) updates.set(row.price, row.amount);
      const next = applyRows(rows, book, descending, depth);
      reference = updates.size === 0 ? reference.slice(0, depth ?? Infinity) : spliced(reference, updates, descending, depth ?? Infinity);
      assert.deepEqual(next.map(level => [level.price, level.amount]), reference, `stream ${stream} message ${message}`);
      for (const level of next) { assert.ok(Object.isFrozen(level)); if (!updates.has(level.price)) assert.ok(book.includes(level), 'untouched level kept'); }
      book = next;
    }
  }
});

test('a snapshot converted with held pairs is the same answer, and shares exactly the pairs equal to its rows', () => {
  const rand = lcg(99);
  for (let round = 0; round < 5000; round++) {
    const bids = side(rand, Math.floor(rand() * 40), true), asks = side(rand, Math.floor(rand() * 40), false);
    const asRows = (pairs: Pair[]) => pairs.map(([price, amount]) => rand() < 0.5 ? Object.freeze({ price, amount }) : [price, amount] as const);
    const snapshot = { complete: true, bids: asRows(bids), asks: asRows(asks) };
    // Held pairs: some equal to the rows, some with another amount, some missing, some extra, sometimes junk or out of order.
    const held = (pairs: Pair[], descending: boolean): unknown[] => {
      const out: unknown[] = [];
      for (const [price, amount] of pairs) { const roll = rand(); if (roll < 0.6) out.push([price, amount]); else if (roll < 0.75) out.push([price, amount + 1]); else if (roll < 0.85) out.push([price + 0.25, amount]); }
      if (rand() < 0.1) out.splice(Math.floor(rand() * (out.length + 1)), 0, null, ['x', 1], { price: 1, amount: 1 });
      if (rand() < 0.1) out.reverse();
      void descending; return out;
    };
    const previous = { bids: held(bids, true), asks: held(asks, false) };
    const plain = sortedBookFromSortedSnapshot(snapshot), lent = sortedBookFromSortedSnapshot(snapshot, previous);
    assert.deepEqual(lent, plain, `round ${round}`);
    for (const key of ['bids', 'asks'] as const) {
      const pool = new Set(previous[key]);
      for (const pair of lent![key]) {
        const equal = (previous[key] as unknown[]).some(p => Array.isArray(p) && p[0] === pair[0] && p[1] === pair[1]);
        if (pool.has(pair)) assert.ok(equal);
        else if (equal && !(previous[key] as unknown[]).some(p => p === null || !Array.isArray(p) || typeof p[0] !== 'number')) {
          // Every equal held pair is lent when the held side is clean and best-first.
          const sorted = (previous[key] as Pair[]).every((p, i, a) => i === 0 || (key === 'bids' ? p[0] < a[i - 1]![0] : p[0] > a[i - 1]![0]));
          if (sorted) assert.fail(`round ${round}: an equal held pair was not lent`);
        }
      }
    }
  }
  // Rejections stay rejections with held pairs.
  assert.equal(sortedBookFromSortedSnapshot({ bids: [[3, 1], [3, 2]], asks: [] }, { bids: [[3, 1]], asks: [] }), null);
  assert.equal(sortedBookFromSortedSnapshot({ bids: [{ price: 3, amount: 1, extra: true }], asks: [] }, { bids: [[3, 1]] }), null);
});
