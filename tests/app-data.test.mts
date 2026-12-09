import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 as zlibCrc } from 'node:zlib';
import { ABOUT, HEADERS, hourLines, levelsLines, readme, sampleStart, SETS, withNext, type Hour } from '../src/app/data/csv.ts';
import { crc32, ZipWriter } from '../src/app/data/zip.ts';
import { bytesText, countDays, DAY_MS, dayText, fitDays, mostDays, readDay } from '../src/app/data/days.ts';
import { noRows } from '../src/app/browser/history-import.ts';

const T = Date.UTC(2026, 10, 20, 10), all = { from: T, to: T + 3_600_000, markets: null };
const hour = (rows: Partial<Hour['rows']>, columns: Hour['columns'] = []): Hour => ({ columns, rows: { ...noRows(), ...rows } });
const lines = (set: Parameters<typeof hourLines>[0], h: Hour, want: Parameters<typeof hourLines>[2] = all): string[] => [...hourLines(set, h, want)];

test('a ZIP written piece by piece opens, and each file in it is what was written', async () => {
  const pieces: Uint8Array[] = [], zip = new ZipWriter(async bytes => { pieces.push(bytes.slice()); }, new Date(Date.UTC(2026, 11, 7, 10, 20, 30)));
  const big = Array.from({ length: 40_000 }, (_, i) => `${i},${Math.sin(i)}\n`);
  await zip.file('a.csv');
  for (let i = 0; i < big.length; i += 1_000) await zip.write(big.slice(i, i + 1_000).join(''));
  await zip.file('empty.csv');
  await zip.file('README.txt');
  await zip.write('Grüße\n');
  await zip.finish();
  const all = Buffer.concat(pieces);
  assert.equal(all.length, zip.size);
  assert.equal(all.readUInt32LE(all.length - 22), 0x06054b50);
  const count = all.readUInt16LE(all.length - 12), files = new Map<string, string>();
  let at = all.readUInt32LE(all.length - 6);
  assert.equal(at + all.readUInt32LE(all.length - 10), all.length - 22);
  for (let i = 0; i < count; i++) {
    assert.equal(all.readUInt32LE(at), 0x02014b50);
    const crc = all.readUInt32LE(at + 16), packed = all.readUInt32LE(at + 20), size = all.readUInt32LE(at + 24), nameLength = all.readUInt16LE(at + 28), start = all.readUInt32LE(at + 42);
    assert.equal(all.readUInt32LE(start), 0x04034b50);
    const data = start + 30 + all.readUInt16LE(start + 26) + all.readUInt16LE(start + 28), body = inflateRawSync(all.subarray(data, data + packed));
    assert.equal(body.length, size); assert.equal(zlibCrc(body), crc);
    files.set(all.toString('utf8', at + 46, at + 46 + nameLength), body.toString('utf8'));
    at += 46 + nameLength;
  }
  assert.deepEqual([...files.keys()], ['a.csv', 'empty.csv', 'README.txt']);
  assert.equal(files.get('a.csv'), big.join('')); assert.equal(files.get('empty.csv'), ''); assert.equal(files.get('README.txt'), 'Grüße\n');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('a ZIP whose file cannot be written fails instead of waiting for ever', async () => {
  let n = 0;
  const zip = new ZipWriter(async () => { if (++n > 2) throw new Error('disk full'); });
  await zip.file('a.csv');
  await assert.rejects(async () => {
    for (let i = 0; i < 50; i++) await zip.write(Array.from({ length: 20_000 }, () => Math.random()).join('\n'));
    await zip.finish();
  }, /disk full/);
});

test('every set has as many columns in a row as names, and says what they are', () => {
  for (const set of SETS) { assert.ok(ABOUT[set].length > 1); assert.equal(new Set(HEADERS[set]).size, HEADERS[set].length); }
  const h = hour({
    flow: [{ inst: 'bybit:BTCUSDT', t: T, buy: new Float32Array(60).fill(5, 3, 4), sell: new Float32Array(60).fill(2, 3, 5), px: new Float32Array(60).fill(90_000.5, 3, 4) }] as never,
    footprint: [{ inst: 'bybit:BTCUSDT', t: T, step: 20, bins: [[4500, 10.125, 3, 2, 1], [4501, 4, 0]] }] as never,
    prints: [{ id: 'bybit:BTCUSDT', t: T + 5, side: 'buy', price: 90_001.5, usd: 30_000, lo: 90_000, hi: 90_002, n: 3 }] as never,
    liquidations: [{ id: 'bybit:BTCUSDT', t: T + 9, side: 'long', usd: 1_234.5, reported: 89_700, kind: 'bankruptcy', price: 90_000 }] as never,
    oi: [{ venue: 'deribit', t: T, base: 1_000.5, quote: 9e7 }, { venue: 'okx', t: T, base: 20 }] as never,
  }, [{ inst: 'bybit:BTCUSDT', step: 20, column: { t: T, n: 12, bins: Int32Array.of(4499, 4500), bid: Float32Array.of(700, 0), ask: Float32Array.of(0, 800) } as never }]);
  for (const set of SETS) if (set !== 'levels') { const got = lines(set, h); assert.ok(got.length, set); for (const line of got) assert.equal(line.split(',').length, HEADERS[set].length, `${set}: ${line}`); }
  assert.deepEqual(lines('book', h), ['2026-11-20T10:00:00Z,bybit:BTCUSDT,89980,90000,700,0,12', '2026-11-20T10:00:00Z,bybit:BTCUSDT,90000,90020,0,800,12']);
  assert.deepEqual(lines('flow', h), ['2026-11-20T10:00:03Z,bybit:BTCUSDT,5,2,90000.5', '2026-11-20T10:00:04Z,bybit:BTCUSDT,0,2,']);
  assert.deepEqual(lines('footprint', h), ['2026-11-20T10:00:00Z,bybit:BTCUSDT,90000,90020,10.13,3,2,1', '2026-11-20T10:00:00Z,bybit:BTCUSDT,90020,90040,4,0,,']);
  assert.deepEqual(lines('trades', h), ['2026-11-20T10:00:00.005Z,bybit:BTCUSDT,buy,90001.5,30000,90000,90002,3']);
  assert.deepEqual(lines('oi', h), ['2026-11-20T10:00:00Z,deribit,1000.5,90000000', '2026-11-20T10:00:00Z,okx,20,']);
  // Another market, another hour: none of it.
  for (const set of ['book', 'flow', 'footprint', 'trades', 'liquidations', 'oi'] as const) {
    assert.deepEqual(lines(set, h, { ...all, markets: new Set(['okxspot:BTC-USDT']) }), [], set);
    assert.deepEqual(lines(set, h, { ...all, from: T + 3_600_000, to: T + 7_200_000 }), [], set);
  }
});

test('a minute two files hold is written once, the fuller of them, and a late trade stands in its own hour', () => {
  const flow = (n: number): unknown => ({ inst: 'a:X', t: T + 59 * 60_000, buy: new Float32Array(60).fill(n, 0, 1), sell: new Float32Array(60) });
  const print = (t: number): unknown => ({ id: 'a:X', t, side: 'sell', price: 1, usd: 2 });
  const first = hour({ flow: [flow(1)] as never, prints: [print(T + 10)] as never }), next = hour({ flow: [flow(3)] as never, prints: [print(T + 3_599_000), print(T + 3_600_500)] as never });
  const both = withNext(first, next);
  assert.deepEqual(lines('flow', both), ['2026-11-20T10:59:00Z,a:X,3,0,']);
  assert.deepEqual(lines('trades', both).map(l => l.split(',')[0]), ['2026-11-20T10:00:00.010Z', '2026-11-20T10:59:59Z']);
  assert.equal(first.rows.flow.length, 1);
});

test('the levels of a day, each distance that holds something, the open end empty', () => {
  const row = [T, T + 1_000, T + 60_000, 90_000.5, 7, 0, [0, 5], [3, 0]];
  assert.deepEqual([...levelsLines({ rows: [row, [1, 2], null] }, [0.5, 1])], [
    '2026-11-20T10:00:00Z,2026-11-20T10:01:00Z,90000.5,long,0.5,1,5', '2026-11-20T10:00:00Z,2026-11-20T10:01:00Z,90000.5,long,1,,7', '2026-11-20T10:00:00Z,2026-11-20T10:01:00Z,90000.5,short,0,0.5,3',
  ]);
  for (const bad of [null, 7, {}, { rows: 'x' }]) assert.deepEqual([...levelsLines(bad, [1])], []);
});

test('a book\'s sample is read at the price', () => {
  const rows = [...Array.from({ length: 9 }, (_, i) => `t,m,${i},${i + 1},5,0,12`), 't,m,9,10,0,5,12'];
  assert.equal(sampleStart('book', rows), 6); assert.equal(sampleStart('book', []), 0); assert.equal(sampleStart('flow', rows), 0);
  assert.match(readme('flow', 'BTC', T, T + DAY_MS, [T]), /Not recorded \(the hours beginning at\):\r\n2026-11-20T10:00:00Z/);
});

test('the days of a download', () => {
  const span = { first: readDay('2026-11-03'), last: readDay('2026-12-06') }, d = readDay;
  assert.deepEqual(fitDays({ from: d('2026-12-06'), to: d('2026-12-06') }, span, 7), { from: d('2026-12-06'), to: d('2026-12-06') });
  // Past either end, and longer than a download may be: the end just chosen stays.
  assert.deepEqual(fitDays({ from: d('2026-10-01'), to: d('2027-01-01') }, span, 92), span.first ? { from: span.first, to: span.last } : null);
  assert.deepEqual(fitDays({ from: d('2026-11-10'), to: d('2026-12-06') }, span, 7, 'from'), { from: d('2026-11-10'), to: d('2026-11-16') });
  assert.deepEqual(fitDays({ from: d('2026-11-10'), to: d('2026-12-06') }, span, 7, 'to'), { from: d('2026-11-30'), to: d('2026-12-06') });
  assert.deepEqual(fitDays({ from: d('2026-12-05'), to: d('2026-12-01') }, span, 7, 'from'), { from: d('2026-12-05'), to: d('2026-12-05') });
  assert.deepEqual(fitDays({ from: NaN, to: NaN }, span, 7), { from: span.last, to: span.last });
  assert.equal(countDays({ from: d('2026-11-30'), to: d('2026-12-06') }), 7);
  assert.equal(dayText(d('2026-12-06')), '2026-12-06'); assert.ok(Number.isNaN(d('6.12.2026')));
  for (const set of SETS) assert.ok(mostDays(set, true) >= mostDays(set, false));
  assert.deepEqual([400, 84_000, 1_240_000, 84_000_000, 2.1e9].map(bytesText), ['1 KB', '84 KB', '1.2 MB', '84 MB', '2.1 GB']);
});
