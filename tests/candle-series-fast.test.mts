// The startup candle backfill (2026-12-05, Research_Findings.md): an older candle is found and placed in an ordered series by a binary
// search instead of building key strings for every row and merging and sorting the whole series. Each answer here is held to what the old
// expressions gave, the same rows in the same order: `rows.find` by `candleKey` and `mergeCandleRows(rows, [incoming])`, on series of every
// shape (ordered, with a broken row, a start twice, another interval, out of order, starts as text, empty), one candle after another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { candleKey, findCandle, mergeCandle, mergeCandleRows } from '../src/server/http.mts';
import { candleOutsideNativeTail } from '../src/server/native-tail-recovery.mts';
import type { RuntimeCandle } from '../src/domain/runtime-state.mts';

const MIN = 60_000, T0 = 1_800_000_000_000;

/** A small seeded generator (mulberry32), so a failure can be run again. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296; };
}

function candle(next: () => number, start: number | string, interval = '1m'): RuntimeCandle {
  const open = 100 + Math.floor(next() * 20), close = 100 + Math.floor(next() * 20), at = Number(start);
  const source = next() < 0.5 ? 'live' : 'history';
  const sourceTimestamp = next() < 0.2 ? null : at + MIN + Math.floor(next() * 3) * 1_000;
  return { instrumentId: 'x:BTC', interval, start, end: at + MIN, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: Math.floor(next() * 9),
    closed: next() < 0.8, source, sourceTimestamp, receivedAt: at + MIN + Math.floor(next() * 5) * 1_000 } as unknown as RuntimeCandle;
}

/** A copy of `ordered` in one of the shapes a series can have. */
function shaped(next: () => number, ordered: readonly RuntimeCandle[]): RuntimeCandle[] {
  const shape = Math.floor(next() * 8), rows = ordered.slice();
  const at = (): number => Math.floor(next() * rows.length);
  if (shape === 1 && rows.length) { const i = at(); rows[i] = { ...rows[i]!, low: 200, high: 100 } as RuntimeCandle; }                // a broken row, in its place
  if (shape === 2 && rows.length) rows.splice(at(), 0, { ...rows[at()]!, interval: '5m' } as RuntimeCandle);                            // a start twice, another interval
  if (shape === 3 && rows.length > 2) { const i = at(), j = at(); [rows[i], rows[j]] = [rows[j]!, rows[i]!]; }                       // out of order
  if (shape === 4 && rows.length) { const i = at(); rows[i] = { ...rows[i]!, start: String(rows[i]!.start) } as unknown as RuntimeCandle; } // a start as text
  if (shape === 5) return [];
  if (shape === 6 && rows.length) { const i = at(); rows.splice(i, 0, { ...rows[i]!, close: rows[i]!.close } as RuntimeCandle); }       // a start twice, same interval
  return rows;
}

/** A series of about `n` rows, of one of the shapes. */
function series(next: () => number, n: number): RuntimeCandle[] {
  return shaped(next, mergeCandleRows([], Array.from({ length: n }, () => candle(next, T0 + Math.floor(next() * 3 * n) * MIN)), 5_000));
}

function same(got: readonly RuntimeCandle[], want: readonly RuntimeCandle[], label: string): void {
  assert.equal(got.length, want.length, label);
  for (let i = 0; i < want.length; i++) assert.equal(got[i], want[i], `${label}: row ${i}`);
}

/** The scan before it was turned round: from the first row. */
function outsideTailForward(rows: readonly RuntimeCandle[], incoming: RuntimeCandle): boolean {
  let later = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.interval === incoming.interval && row.start > incoming.start && ++later >= 3) return true;
  }
  return false;
}

/**
 * Changes the series in place as no writer does, in ways its length or its ends show (a push, a row taken out, a row put in front, the
 * series turned round): the series is checked again and answered as the old expressions answer it.
 */
function changeInPlace(next: () => number, rows: RuntimeCandle[]): void {
  const way = Math.floor(next() * 5), last = rows[rows.length - 1];
  if (way === 0) rows.push(candle(next, Number(last?.start ?? T0) + (1 + Math.floor(next() * 3)) * MIN));
  if (way === 1 && rows.length) rows.splice(Math.floor(next() * rows.length), 1);
  if (way === 2) rows.unshift(candle(next, Number(rows[0]?.start ?? T0) - (next() < 0.5 ? 0 : MIN)));
  if (way === 3) rows.reverse();
  if (way === 4) rows.pop();
}

test('findCandle and mergeCandle answer what rows.find by key and mergeCandleRows answered, row for row, on series of every shape', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed);
    const limit = next() < 0.5 ? 2_000 : 5 + Math.floor(next() * 60);
    let rows = series(next, Math.floor(next() * 80));
    for (let step = 0; step < 60; step++) {
      // Now and then the series is broken again (a copy in another shape) or changed in place, so not only the first step meets them.
      const turn = next();
      if (turn < 0.08) rows = shaped(next, rows);
      else if (turn < 0.12) changeInPlace(next, rows);
      // A candle at a start the series holds, one between, before or after it, now and then of another interval or with its start as text.
      const starts = rows.map(row => Number(row.start)).filter(Number.isFinite);
      const pick = next(), held = starts.length ? starts[Math.floor(next() * starts.length)]! : T0;
      let start: number | string = pick < 0.4 ? held : pick < 0.8 ? T0 + Math.floor(next() * 300) * MIN : held + (next() < 0.5 ? -1 : 1) * Math.floor(next() * 50) * MIN;
      if (next() < 0.03) start = String(start);
      const incoming = candle(next, start, next() < 0.05 ? '5m' : '1m');
      const label = `seed ${seed} step ${step}`;
      assert.equal(findCandle(rows, incoming), rows.find(row => candleKey(row) === candleKey(incoming)), label);
      assert.equal(candleOutsideNativeTail(rows, incoming), outsideTailForward(rows, incoming), `${label}: native tail`);
      const want = mergeCandleRows(rows, [incoming], limit), got = mergeCandle(rows, incoming, limit);
      same(got, want, label);
      assert.notEqual(got, rows, `${label}: a new series, as before`);
      rows = got;
    }
  }
});

test('odd candles and limits take the old expressions: a start that is no number, no candle, odd intervals, a limit of 0, 1 or below 0', () => {
  const next = random(11);
  const ordered = mergeCandleRows([], Array.from({ length: 12 }, (_, k) => candle(next, T0 + k * MIN)), 5_000);
  const odd: unknown[] = [
    null, undefined, {}, { ...candle(next, T0 + 3 * MIN), start: Number.NaN }, { ...candle(next, T0 + 3 * MIN), start: 'soon' },
    { ...candle(next, T0 + 3 * MIN), start: '' }, { ...candle(next, T0 + 3 * MIN), interval: undefined }, { ...candle(next, T0 + 3 * MIN), interval: null },
    { ...candle(next, T0 + 3 * MIN), interval: '' }, { ...candle(next, T0 + 3 * MIN), interval: '1m|1' }, { ...candle(next, T0 + 3 * MIN), interval: 1 },
    { ...candle(next, T0 + 3 * MIN), start: -0 }, { ...candle(next, T0 + 3 * MIN), start: ` ${T0 + 3 * MIN} ` }, { ...candle(next, T0 + 3 * MIN), start: `${(T0 + 3 * MIN) / 1e3}e3` },
    { ...candle(next, T0 + 3 * MIN), low: 300 },
  ];
  const outcome = (fn: () => unknown): [string, unknown] => { try { return ['value', fn()]; } catch (error) { return ['threw', (error as Error).constructor.name]; } };
  for (const rows of [ordered, [], [{ ...ordered[0]!, interval: '' }, { ...ordered[1]!, interval: '' }] as RuntimeCandle[]]) {
    for (const [index, incoming] of odd.entries()) {
      const label = `candle ${index}, ${rows.length} rows`;
      const got = outcome(() => findCandle(rows, incoming as RuntimeCandle)), want = outcome(() => rows.find(row => candleKey(row) === candleKey(incoming as RuntimeCandle)));
      assert.equal(got[0], want[0], label); assert.equal(got[1], want[1], label);
      for (const limit of [2_000, 5, 1, 0, -1, -3, -20]) {
        const want = mergeCandleRows(rows, [incoming as RuntimeCandle], limit), got = mergeCandle(rows, incoming as RuntimeCandle, limit);
        same(got, want, `${label}, limit ${limit}`);
      }
    }
  }
  // A limit that leaves nothing gives an empty series, as before, and an empty series is not taken for an ordered one after.
  const none = mergeCandle(ordered, candle(next, T0 + 40 * MIN), -20);
  same(none, mergeCandleRows(ordered, [candle(next, T0 + 40 * MIN)], -20), 'limit -20');
  const after = candle(next, T0 + 41 * MIN);
  same(mergeCandle(none, after), mergeCandleRows(none, [after]), 'after an empty series');
});

test('the history read at a start, 1,500 older candles one by one behind the live bar, leaves the series the old merge left', () => {
  const next = random(7);
  const live = candle(next, T0 + 2_000 * MIN);
  let fast: RuntimeCandle[] = [live], old: RuntimeCandle[] = [live];
  for (let k = 0; k < 1_500; k++) {
    const incoming = { ...candle(next, T0 + (500 + k) * MIN), source: 'history', closed: true } as RuntimeCandle;
    assert.equal(findCandle(fast, incoming), old.find(row => candleKey(row) === candleKey(incoming)));
    assert.equal(candleOutsideNativeTail(fast, incoming), outsideTailForward(old, incoming));
    fast = mergeCandle(fast, incoming); old = mergeCandleRows(old, [incoming]);
  }
  same(fast, old, 'after the history');
  assert.equal(fast.length, 1_501);
});
