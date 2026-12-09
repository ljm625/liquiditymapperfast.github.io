import test from 'node:test';
import assert from 'node:assert/strict';
import { gapLabel, liqGaps } from '../src/app/panes/depth-gaps.ts';

const H = 3_600_000, rows = (...hours: number[]): { fetchedAt: number }[] => hours.map(h => ({ fetchedAt: h * H }));
const base = { t0: 0, t1: 24 * H, until: 24 * H, holdMs: 1.5 * H, closedTo: -Infinity, held: () => true };
const ask = (list: { fetchedAt: number }[], over: Partial<Parameters<typeof liqGaps>[1]> = {}): (string | number)[][] =>
  liqGaps(list, { ...base, liq: () => list, ...over }).map(g => [g.from / H, g.to / H, g.provider ? 'provider' : 'orders']);

test('a gap runs from when the last snapshot stops standing to the next one', () => {
  assert.deepEqual(ask(rows(0, 1, 2, 8, 9)), [[3.5, 8, 'provider']]);
  assert.deepEqual(ask(rows(0, 1, 2.5, 4)), []);
});

test('where the liquidations were there and only the orders are missing, the provider is not named', () => {
  assert.deepEqual(ask(rows(2, 13), { liq: () => rows(2, 8, 9, 10, 11, 12, 13) }), [[3.5, 8, 'provider'], [8, 13, 'orders']]);
  assert.deepEqual(ask(rows(2, 13), { liq: () => rows(0, 1, 2, 3, 4, 10, 11, 12, 13) }), [[3.5, 5.5, 'orders'], [5.5, 10, 'provider'], [10, 13, 'orders']]);
  assert.deepEqual(ask(rows(2, 13), { liq: () => null }), [[3.5, 13, 'orders']]);
});

test('nothing still loading, newer than the newest snapshot, closed or out of view is a gap', () => {
  assert.deepEqual(ask(rows(2, 8), { held: () => false }), []);
  assert.deepEqual(ask(rows(0, 1, 2)), []);
  assert.deepEqual(ask(rows(2, 8), { closedTo: 5 * H }), [[5, 8, 'provider']]);
  assert.deepEqual(ask(rows(2, 8), { closedTo: 9 * H }), []);
  assert.deepEqual(ask(rows(2, 8), { t0: 8 * H }), []);
  assert.deepEqual(ask(rows(2, 8), { t1: 3 * H }), []);
  assert.deepEqual(ask(rows(2, 8), { until: 6 * H }), [[3.5, 6, 'provider']], 'a replay marks no further than its moment');
  assert.deepEqual(ask(rows(2, 8), { t0: 4 * H, t1: 5 * H }), [[3.5, 8, 'provider']], 'a view inside the gap');
});

test('the words wrap between words, turn on their side in a narrow gap and go where there is no room', () => {
  const measure = (s: string): number => s.length * 6, text = 'No data from provider';
  assert.deepEqual(gapLabel(measure, text, 300, 200), { lines: [text], upright: true });
  assert.deepEqual(gapLabel(measure, text, 70, 200), { lines: ['No data', 'from', 'provider'], upright: true });
  assert.deepEqual(gapLabel(measure, text, 30, 200), { lines: [text], upright: false });
  assert.equal(gapLabel(measure, text, 12, 200), null);
  assert.equal(gapLabel(measure, text, 30, 100), null);
});
