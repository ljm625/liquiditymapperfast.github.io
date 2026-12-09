import test from 'node:test';
import assert from 'node:assert/strict';
import { TURN_MS, largestPaced, readPaced, slicesOf } from '../src/server/v2/paced-read.mts';
import { largestPrints, type Print } from '../src/shared/prints.ts';
import { largestLiquidations, type Liquidation } from '../src/shared/liquidations.ts';

const MIN = 60_000, HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 1, 0, 0, 0);

/** A repeatable random sequence, so a failure can be read again. */
function randomFrom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

test('slices cover the window without gap or overlap, cut only at whole steps', () => {
  const random = randomFrom(7);
  for (let k = 0; k < 500; k += 1) {
    const step = [MIN, 15 * MIN, HOUR, 6 * HOUR][k % 4]!;
    const from = START + Math.floor(random() * 3 * 24 * HOUR), to = from + Math.floor(random() * 2 * 24 * HOUR);
    const slices = slicesOf(from, to, step);
    if (to <= from) { assert.deepEqual(slices, []); continue; }
    assert.equal(slices[0]![0], from);
    assert.equal(slices[slices.length - 1]![1], to);
    slices.forEach(([a, b], i) => {
      assert.ok(b > a, 'no empty slice');
      if (i > 0) assert.equal(a, slices[i - 1]![1], 'each slice starts where the one before ended');
      if (b < to) assert.equal(b % step, 0, 'a cut is on a whole step');
      assert.ok(b - a <= step, 'no slice longer than a step');
    });
  }
  assert.deepEqual(slicesOf(START, START, HOUR), []);
  assert.throws(() => slicesOf(START, START + HOUR, 0), RangeError);
});

test('a read in slices gives what one read of the whole window gives, and lets other work run once a turn has had its time', async () => {
  // Minute bars read by overlap (as the open-interest store reads them: end > from and start < to) and minute candles by their start.
  const random = randomFrom(11), bars: { start: number; end: number }[] = [];
  for (let t = START; t < START + 3 * 24 * HOUR; t += MIN) if (random() > 0.1) bars.push({ start: t, end: t + MIN });
  const byOverlap = (a: number, b: number) => bars.filter(r => r.end > a && r.start < b);
  const byStart = (a: number, b: number) => bars.filter(r => r.start >= a && r.start < b);
  for (let k = 0; k < 60; k += 1) {
    const from = START + Math.floor(random() * 2 * 24 * HOUR) + (k % 3 === 0 ? 0 : Math.floor(random() * MIN)), to = from + 1 + Math.floor(random() * 30 * HOUR);
    assert.deepEqual(await readPaced(from, to, 6 * HOUR, byOverlap), byOverlap(from, to), `by overlap [${from}, ${to})`);
    assert.deepEqual(await readPaced(from, to, HOUR, byStart), byStart(from, to), `by start [${from}, ${to})`);
  }
  // When the loop is let go, it runs what was waiting (a frame, a request): here a callback that counts. `ranBefore` gives, for each slice,
  // how often it had run when the slice was read.
  const ranBefore = async (turnMs: number | undefined, busyMs: number, slices = 4): Promise<number[]> => {
    let ran = 0, stop = false;
    const seen: number[] = [];
    const tick = (): void => { ran += 1; if (!stop) setImmediate(tick); };
    setImmediate(tick);
    await readPaced(START, START + slices * HOUR, HOUR, (a, b) => {
      seen.push(ran);
      for (const until = performance.now() + busyMs; performance.now() < until;) { /* a slice that takes busyMs */ }
      return byStart(a, b);
    }, turnMs);
    stop = true;
    assert.equal(seen.length, slices);
    return seen;
  };
  const rises = (seen: number[]): boolean => seen.every((n, i) => i === 0 || n > seen[i - 1]!);
  assert.ok(rises(await ranBefore(0, 0)), 'with no time to a turn, the loop runs before every slice but the first');
  assert.equal(new Set(await ranBefore(Infinity, 0)).size, 1, 'with all the time there is, the read is one turn');
  assert.ok(rises(await ranBefore(undefined, TURN_MS + 5)), 'slices that each take longer than a turn let the loop run before the next');
  // Nine slices of two fifths of a turn each: three slices to a turn, so the loop runs twice (four times if every second slice ran late); a
  // turn that did not start again after the loop ran would let it run before every slice from the fourth, six times.
  const turns = new Set(await ranBefore(undefined, TURN_MS / 2.5, 9)).size;
  assert.ok(turns >= 2 && turns <= 5, `a turn starts again after the loop ran: ${turns} turns for nine slices of two fifths of a turn`);
});

test('the largest of a window read in slices are the largest of the window read whole, oldest first', async () => {
  const random = randomFrom(23), prints: Print[] = [], liquidations: Liquidation[] = [];
  let t = START;
  for (let k = 0; k < 20_000; k += 1) {
    t += 1 + Math.floor(random() * 20_000);
    // Sizes from a short list, so many orders tie on size and the newest must win.
    const usd = [25_000, 50_000, 100_000, 250_000, 1_000_000, 3_000_000][Math.floor(random() ** 3 * 6)]!;
    prints.push({ t, id: random() < 0.5 ? 'binance:BTCUSDT' : 'bybit:BTCUSDT', side: random() < 0.5 ? 'buy' : 'sell', price: 90_000, usd });
    if (k % 4 === 0) liquidations.push({ t, id: 'bybit:BTCUSDT', side: random() < 0.5 ? 'long' : 'short', price: 90_000, usd: usd / 10, reported: 90_000, kind: 'fill' });
  }
  // What the recorder answers for a stretch: its largest `limit` from `min` (or from the floor, when that is higher), oldest first.
  const printsIn = (min: number, limit: number, list = prints) => (a: number, b: number, floor = -Infinity) =>
    largestPrints(list.filter(p => p.t >= a && p.t < b && p.usd >= Math.max(min, floor)), limit);
  const liquidationsIn = (limit: number) => (a: number, b: number, floor = -Infinity) =>
    largestLiquidations(liquidations.filter(l => l.t >= a && l.t < b && l.usd >= floor), limit);
  for (const [k, limit] of [1, 5, 20, 50, 5_000].entries()) {
    const from = START + Math.floor(random() * 6 * HOUR), to = Math.min(t + 1, from + (k + 1) * 9 * HOUR);
    for (const min of [25_000, 1_000_000]) {
      const whole = printsIn(min, limit)(from, to);
      assert.deepEqual(await largestPaced(from, to, 15 * MIN, limit, printsIn(min, limit), largestPrints), whole, `orders: ${limit} from ${min}`);
      assert.ok(whole.length > 0);
    }
    assert.deepEqual(await largestPaced(from, to, HOUR, limit, liquidationsIn(limit), largestLiquidations), liquidationsIn(limit)(from, to), `liquidations: ${limit}`);
  }
  // With sizes that seldom tie, the floor rises to the smallest of the largest kept and later slices hand over far fewer rows: the same answer.
  const smooth = prints.map(p => ({ ...p, usd: 25_000 + Math.floor(random() * 10_000_000) }));
  const counted = (floored: boolean) => {
    let rows = 0;
    const read = (a: number, b: number, floor: number) => { const got = printsIn(25_000, 5, smooth)(a, b, floored ? floor : -Infinity); rows += got.length; return got; };
    return { read, rows: () => rows };
  };
  const [withFloor, without] = [counted(true), counted(false)];
  const [from, to] = [START, START + 48 * HOUR];
  const answer = await largestPaced(from, to, 15 * MIN, 5, withFloor.read, largestPrints);
  assert.deepEqual(answer, await largestPaced(from, to, 15 * MIN, 5, without.read, largestPrints));
  assert.deepEqual(answer, printsIn(25_000, 5, smooth)(from, to));
  assert.ok(withFloor.rows() < without.rows() / 3, `slices handed over ${withFloor.rows()} rows with the floor, ${without.rows()} without`);
});
