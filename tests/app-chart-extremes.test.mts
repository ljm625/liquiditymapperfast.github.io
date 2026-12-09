import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTREME_LEAD, EXTREME_TAG_H, extremeTagPlace, viewExtremes } from '../src/app/chart-extremes.ts';
import { LAYOUT_KEYS, readSettings, type CandleRow } from '../src/app/store.ts';

const H = 3_600_000, T = Date.UTC(2026, 11, 1);
/** A candle: start (hours after T), open, high, low, close. */
const c = (h: number, o: number, hi: number, lo: number, cl: number): CandleRow => [T + h * H, o, hi, lo, cl, 1];

test('the highest high and the lowest low of the candles whose middle is in view, each at the first candle that reaches it', () => {
  const rows = [c(0, 100, 130, 90, 120), c(1, 120, 125, 80, 110), c(2, 110, 140, 95, 100), c(3, 100, 140, 70, 105), c(4, 105, 200, 50, 150)];
  // The view holds the middles of candles 1 to 3: 2's high (the first to reach 140), 3's low.
  const got = viewExtremes(rows, H, T + 1.2 * H, T + 3.8 * H);
  assert.deepEqual(got, { high: { t: T + 2 * H, price: 140 }, low: { t: T + 3 * H, price: 70 } });
  // A candle half out of view counts by its middle: candle 0's middle (0.5 h) is before a view from 0.6 h.
  assert.deepEqual(viewExtremes(rows, H, T + 0.6 * H, T + 1.6 * H), { high: { t: T + H, price: 125 }, low: { t: T + H, price: 80 } });
  // Of the closes where the price is a line.
  assert.deepEqual(viewExtremes(rows, H, T, T + 3.9 * H, true), { high: { t: T, price: 120 }, low: { t: T + 2 * H, price: 100 } });
  // None after a replay's moment: candle 4 begins after it.
  assert.deepEqual(viewExtremes(rows, H, T, T + 10 * H, false, T + 3.5 * H)?.high, { t: T + 2 * H, price: 140 });
  // Nothing in view, or nothing at all.
  assert.equal(viewExtremes(rows, H, T + 20 * H, T + 30 * H), null);
  assert.equal(viewExtremes([], H, T, T + H), null);
  // A row that is not a price is left out, never taken as a low of 0.
  assert.deepEqual(viewExtremes([c(0, 100, 110, 0, 105), c(1, 100, NaN, 95, 100), c(2, 100, 105, 99, 101)], H, T, T + 3 * H), { high: { t: T + 2 * H, price: 105 }, low: { t: T + 2 * H, price: 99 } });
});

test('a tag sits on a short leader to the right of its candle where it fits in the plot, else to the left; none for a price off the plot', () => {
  const right = extremeTagPlace(100, 50, 60, 800, 400, 5)!;
  assert.deepEqual(right, { from: 105, to: 105 + EXTREME_LEAD, left: 105 + EXTREME_LEAD, top: 50 - EXTREME_TAG_H / 2, y: 50 });
  // Near the plot's right edge: on the left, the tag ending where the leader does.
  const left = extremeTagPlace(780, 50, 60, 800, 400, 5)!;
  assert.deepEqual([left.from, left.to, left.left], [775, 775 - EXTREME_LEAD, 775 - EXTREME_LEAD - 60]);
  // Kept inside the plot's height, the leader still at the price.
  const top = extremeTagPlace(100, 2, 60, 800, 400, 5)!;
  assert.deepEqual([top.top, top.y], [1, 2]);
  const bottom = extremeTagPlace(100, 399, 60, 800, 400, 5)!;
  assert.equal(bottom.top, 400 - EXTREME_TAG_H - 1);
  assert.equal(extremeTagPlace(100, -3, 60, 800, 400, 5), null, 'above the plot');
  assert.equal(extremeTagPlace(100, 401, 60, 800, 400, 5), null, 'below the plot');
});

test('the tags are a saved and layout setting, on for every save from before them', () => {
  assert.deepEqual([readSettings({}).extremeTags, readSettings({ extremeTags: false }).extremeTags, readSettings({ extremeTags: 'no' }).extremeTags], [true, false, true]);
  assert.ok((LAYOUT_KEYS as readonly string[]).includes('extremeTags'));
});
