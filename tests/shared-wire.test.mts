import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  WIRE_COLUMNS, WIRE_LEVELS, WIRE_LT, WIRE_TAPE,
  decodeColumns, decodeLevels, decodeLt, decodeTape,
  encodeColumns, encodeLevels, encodeLt, encodeTape, frameType,
} from '../src/shared/wire.ts';
import * as serverWire from '../src/server/v2/wire.mts';
import type { ValuedBook } from '../src/shared/levels.ts';
import { DepthRecorder, type Column } from '../src/shared/recorder.ts';
import { ColumnHolds } from '../src/app/column-holds.ts';
import { LT_FIELDS, LT_LENGTH } from '../src/shared/lt-sample.ts';
import { packTape } from '../src/shared/tape.ts';

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

/** Fixed byte-exact binary fixtures generated from the pre-refactor (`8a744b3d`) `src/server/v2/wire.mts` encoder. */
const LEGACY_FIXTURES = {
  levels: 'sgEAAHsidHlwZSI6ImxldmVscyIsImFzT2YiOjE3NjcyNjg4MDAwMDAsImluc3RydW1lbnRzIjpbeyJpZCI6ImJpbmFuY2U6QlRDVVNEVCIsInZlbnVlIjoiYmluYW5jZSIsInRpbWVzdGFtcCI6MTc2NzI2ODgwMDAwMCwiY29hcnNlIjpmYWxzZSwiYmlkcyI6MSwiYXNrcyI6MSwidG91Y2giOls5MDAwMCw5MDAxMF0sInN0ZXAiOjIwLCJlcG9jaCI6M31dLCJwYXJ0cyI6W3sia2luZCI6ImY2NCIsIm9mZnNldCI6MCwibGVuZ3RoIjoxfSx7ImtpbmQiOiJmNjQiLCJvZmZzZXQiOjgsImxlbmd0aCI6MX0seyJraW5kIjoiZjY0Iiwib2Zmc2V0IjoxNiwibGVuZ3RoIjoxfSx7ImtpbmQiOiJmNjQiLCJvZmZzZXQiOjI0LCJsZW5ndGgiOjF9LHsia2luZCI6ImY2NCIsIm9mZnNldCI6MzIsImxlbmd0aCI6MX0seyJraW5kIjoiZjY0Iiwib2Zmc2V0Ijo0MCwibGVuZ3RoIjoxfV19AAAAAAAAAPn1QAAAAAAA+fVAAAAAAABM/UAAAAAAoPn1QAAAAACg+fVAAAAAAICiCUE=',
  columns: 'PwEAAHsidHlwZSI6ImNvbHVtbnMiLCJmcm9tIjoxNzY3MjY4ODAwMDAwLCJ0byI6MTc2NzI2ODg2MDAwMCwic3RlcE1zIjo2MDAwMCwiaW5zdHJ1bWVudHMiOlt7ImlkIjoiYmluYW5jZTpCVENVU0RUIiwic3RlcCI6MjAsInRpbWVzIjpbMTc2NzI2ODgwMDAwMF0sImNvdW50cyI6WzJdLCJzYW1wbGVzIjpbMTJdLCJhdCI6WzE3NjcyNjg4NTUwMDBdfV0sInBhcnRzIjpbeyJraW5kIjoiaTMyIiwib2Zmc2V0IjowLCJsZW5ndGgiOjJ9LHsia2luZCI6ImYzMiIsIm9mZnNldCI6OCwibGVuZ3RoIjoyfSx7ImtpbmQiOiJmMzIiLCJvZmZzZXQiOjE2LCJsZW5ndGgiOjJ9XX0AAAAAAAoAAAALAAAAAADIQgAAAAAAAAAAAABIQw==',
  lt: '6QAAAHsidHlwZSI6Imx0IiwiaWQiOjcsImZyb20iOjE3NjcyNjg4MDAwMDAsInRvIjoxNzY3MjY4ODYwMDAwLCJzdGVwTXMiOjYwMDAwLCJoYWxmIjoyLCJkb25lIjp0cnVlLCJpbnN0cnVtZW50cyI6W3siaWQiOiJiaW5hbmNlOkJUQ1VTRFQiLCJ3aW5kb3dzIjoxfV0sInBhcnRzIjpbeyJraW5kIjoiZjY0Iiwib2Zmc2V0IjowLCJsZW5ndGgiOjF9LHsia2luZCI6ImYzMiIsIm9mZnNldCI6OCwibGVuZ3RoIjo0fV19AAAAAABg3Za3eUIAAIA/AAAAQAAAQEAAAIBA',
  tape: 'KQEAAHsidHlwZSI6InRhcGUiLCJzZXEiOjksImRyb3BwZWQiOjAsImlkcyI6WyJiaW5hbmNlOkJUQ1VTRFQiXSwicGFydHMiOlt7ImtpbmQiOiJpMzIiLCJvZmZzZXQiOjAsImxlbmd0aCI6MX0seyJraW5kIjoiZjY0Iiwib2Zmc2V0Ijo4LCJsZW5ndGgiOjF9LHsia2luZCI6ImY2NCIsIm9mZnNldCI6MTYsImxlbmd0aCI6MX0seyJraW5kIjoiZjMyIiwib2Zmc2V0IjoyNCwibGVuZ3RoIjoxfSx7ImtpbmQiOiJmNjQiLCJvZmZzZXQiOjMyLCJsZW5ndGgiOjF9LHsia2luZCI6ImY2NCIsIm9mZnNldCI6NDAsImxlbmd0aCI6MX1dfQAAAAAAAAAAAAAAAABg3Za3eUIAAAAAAPn1QADIL8cAAAAAAAAAALD49UAAAAAAAPn1QA==',
} as const;

function buildRawFrame(header: unknown, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const headerEnd = Math.ceil((4 + json.byteLength) / 8) * 8;
  const out = new Uint8Array(headerEnd + payload.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, true);
  out.set(json, 4);
  out.set(payload, headerEnd);
  return out;
}

function mutateHeader(frame: Uint8Array, mutate: (h: Record<string, unknown>) => void): Uint8Array {
  const len = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, true);
  const oldBase = Math.ceil((4 + len) / 8) * 8;
  const header = JSON.parse(new TextDecoder().decode(frame.subarray(4, 4 + len))) as Record<string, unknown>;
  mutate(header);
  return buildRawFrame(header, frame.subarray(oldBase));
}

const sampleBook: ValuedBook = {
  instrumentId: 'binance:BTCUSDT',
  venue: 'binance',
  timestamp: T0,
  coarse: false,
  bids: { lo: Float64Array.of(90_000, 89_990), hi: Float64Array.of(90_000, 89_990), usd: Float64Array.of(120_000, 340_000) },
  asks: { lo: Float64Array.of(90_010), hi: Float64Array.of(90_010), usd: Float64Array.of(210_000) },
  touch: { lo: 90_000, hi: 90_010 },
  step: 20,
  epoch: 3,
};

test('shared encoders match fixed pre-refactor (8a744b3d) binary fixtures byte-for-byte', () => {
  const singleBook: ValuedBook = {
    ...sampleBook,
    bids: { lo: Float64Array.of(90_000), hi: Float64Array.of(90_000), usd: Float64Array.of(120_000) },
  };
  const lv = encodeLevels([singleBook], T0);
  assert.equal(Buffer.from(lv).toString('base64'), LEGACY_FIXTURES.levels);
  assert.equal(decodeLevels(Buffer.from(LEGACY_FIXTURES.levels, 'base64')).books[0]!.bids.usd[0], 120_000);

  const col: Column = { t: T0, n: 12, at: T0 + 55_000, bins: Int32Array.of(10, 11), bid: Float32Array.of(100, 0), ask: Float32Array.of(0, 200) };
  const cf = encodeColumns([{ instrumentId: 'binance:BTCUSDT', step: 20, columns: [col] }], T0, T0 + 60_000, 60_000, true);
  assert.equal(Buffer.from(cf).toString('base64'), LEGACY_FIXTURES.columns);
  assert.deepEqual([...decodeColumns(Buffer.from(LEGACY_FIXTURES.columns, 'base64')).instruments[0]!.bins], [10, 11]);

  const ltf = encodeLt(7, T0, T0 + 60_000, 60_000, 2, true, [{ instrumentId: 'binance:BTCUSDT', windows: { times: [T0], values: Float32Array.of(1, 2, 3, 4) } }]);
  assert.equal(Buffer.from(ltf).toString('base64'), LEGACY_FIXTURES.lt);
  assert.deepEqual([...decodeLt(Buffer.from(LEGACY_FIXTURES.lt, 'base64')).instruments[0]!.values], [1, 2, 3, 4]);

  const batch = packTape([{ instrumentId: 'binance:BTCUSDT', tradeId: '1', side: 'sell', price: 90_000, usd: 45_000, lo: 89_995, hi: 90_000, t: T0, fills: 1 }], 9);
  const tf = encodeTape(batch);
  assert.equal(Buffer.from(tf).toString('base64'), LEGACY_FIXTURES.tape);
  assert.equal(decodeTape(Buffer.from(LEGACY_FIXTURES.tape, 'base64'))?.usd[0], -45_000);
});

test('shared encoders and server Buffer wrappers produce identical bytes and round-trip cleanly', () => {
  const lt = new Float32Array(LT_LENGTH).fill(1.5);
  const col: Column = { t: T0, n: 12, at: T0 + 55_000, bins: Int32Array.of(10, 11), bid: Float32Array.of(100, 0), ask: Float32Array.of(0, 200), lt, ltN: 12 };

  const lv = encodeLevels([sampleBook], T0);
  const lvBuf = serverWire.encodeLevels([sampleBook], T0);
  assert.ok(Buffer.isBuffer(lvBuf));
  assert.deepEqual(lv, new Uint8Array(lvBuf.buffer, lvBuf.byteOffset, lvBuf.byteLength));
  assert.equal(frameType(lv), WIRE_LEVELS);
  const decLv = decodeLevels(lv);
  assert.equal(decLv.asOf, T0);
  assert.equal(decLv.books.length, 1);
  assert.equal(decLv.books[0]!.bids.usd.buffer, lv.buffer, 'aligned view stays zero-copy');
  assert.deepEqual([...decLv.books[0]!.bids.usd], [120_000, 340_000]);
  assert.deepEqual([...decLv.books[0]!.asks.lo], [90_010]);
  assert.deepEqual(decLv.books[0]!.touch, { lo: 90_000, hi: 90_010 });
  assert.equal(decLv.books[0]!.step, 20);
  assert.equal(decLv.books[0]!.epoch, 3);

  const cf = encodeColumns([{ instrumentId: 'binance:BTCUSDT', step: 20, columns: [col] }], T0, T0 + 60_000, 60_000, true);
  const cfBuf = serverWire.encodeColumns([{ instrumentId: 'binance:BTCUSDT', step: 20, columns: [col] }], T0, T0 + 60_000, 60_000, true);
  assert.deepEqual(cf, new Uint8Array(cfBuf.buffer, cfBuf.byteOffset, cfBuf.byteLength));
  assert.equal(frameType(cf), WIRE_COLUMNS);
  const decCf = decodeColumns(cf);
  assert.deepEqual([...decCf.instruments[0]!.bins], [10, 11]);
  assert.deepEqual(decCf.instruments[0]!.at, [T0 + 55_000]);
  assert.equal(decCf.instruments[0]!.lt?.length, LT_LENGTH);

  const ltf = encodeLt(7, T0, T0 + 120_000, 60_000, 2, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [T0, T0 + 60_000], values: Float32Array.of(4, 1, 2, 3, NaN, NaN, NaN, NaN) },
  }]);
  const ltfBuf = serverWire.encodeLt(7, T0, T0 + 120_000, 60_000, 2, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [T0, T0 + 60_000], values: Float32Array.of(4, 1, 2, 3, NaN, NaN, NaN, NaN) },
  }]);
  assert.deepEqual(ltf, new Uint8Array(ltfBuf.buffer, ltfBuf.byteOffset, ltfBuf.byteLength));
  assert.equal(frameType(ltf), WIRE_LT);
  const decLt = decodeLt(ltf);
  assert.equal(decLt.instruments[0]!.values[0], 4);
  assert.ok(Number.isNaN(decLt.instruments[0]!.values[4]), 'NaN tracker sentinel preserved');

  // Empty answers remain valid (`from === to`, `times: []`), including mixed recorded and unrecorded (`step: 0`) markets.
  assert.equal(decodeLt(encodeLt(8, T0, T0, 60_000, 0, true, [{ instrumentId: 'binance:BTCUSDT', windows: { times: [], values: new Float32Array(0) } }])).instruments[0]!.times.length, 0);
  const mixed = decodeColumns(encodeColumns([
    { instrumentId: 'binance:BTCUSDT', step: 20, columns: [col] },
    { instrumentId: 'newvenue:BTCUSDT', step: 0, columns: [] },
  ], T0, T0 + 60_000, 60_000));
  assert.equal(mixed.instruments.length, 2);
  assert.equal(mixed.instruments[0]!.step, 20);
  assert.deepEqual([...mixed.instruments[0]!.bins], [10, 11]);
  assert.equal(mixed.instruments[1]!.step, 0);
  assert.equal(mixed.instruments[1]!.times.length, 0);

  // Merged column queries may round the first window start down to a multiple of `stepMs`.
  const merged = decodeColumns(encodeColumns([
    { instrumentId: 'binance:BTCUSDT', step: 20, columns: [{ ...col, t: T0 }] },
  ], T0 + 60_000, T0 + 300_000, 300_000));
  assert.deepEqual(merged.instruments[0]!.times, [T0]);

  // Empty inverted-range frames (`from > to`, e.g. panning ahead of `now` on a live server) decode as 0 columns / windows.
  const emptyInvertedCols = decodeColumns(encodeColumns([
    { instrumentId: 'binance:BTCUSDT', step: 20, columns: [] },
  ], T0 + 180_000, T0 + 60_000, 60_000));
  assert.equal(emptyInvertedCols.instruments[0]!.times.length, 0);
  const emptyInvertedLt = decodeLt(encodeLt(9, T0 + 180_000, T0 + 60_000, 60_000, 0, true, [
    { instrumentId: 'binance:BTCUSDT', windows: { times: [], values: new Float32Array(0) } },
  ]));
  assert.equal(emptyInvertedLt.instruments[0]!.times.length, 0);

  // ColumnHolds.plan skips future-only asks where reach.from >= min(now + 1 min, reach.to).
  const holds = new ColumnHolds();
  const futureView = { t0: T0 + 40 * 60_000, t1: T0 + 100 * 60_000, p0: 80_000, p1: 100_000 };
  assert.deepEqual(holds.plan(['binance:BTCUSDT'], futureView, 60_000, T0, T0, true), []);

  // Backward clock steps in DepthRecorder do not produce out-of-order columns or tracker windows.
  let recNow = T0;
  const rec = new DepthRecorder({ now: () => recNow });
  for (const offsetMin of [0, 1, 2, 1]) {
    recNow = T0 + offsetMin * 60_000;
    rec.sample([{ ...sampleBook, timestamp: recNow }], recNow);
  }
  const cols = rec.query(sampleBook.instrumentId, T0, T0 + 4 * 60_000, 60_000);
  assert.deepEqual(cols.map(c => c.t), [T0, T0 + 60_000, T0 + 120_000]);
  assert.equal(decodeColumns(encodeColumns([{ instrumentId: sampleBook.instrumentId, step: rec.steps.get(sampleBook.instrumentId)!, columns: cols }], T0, T0 + 4 * 60_000, 60_000)).instruments[0]!.times.length, 3);
  const ltWin = rec.queryLt(sampleBook.instrumentId, T0, T0 + 4 * 60_000, 60_000, 0);
  assert.deepEqual(ltWin.times, [T0, T0 + 60_000, T0 + 120_000]);
  assert.equal(decodeLt(encodeLt(10, T0, T0 + 4 * 60_000, 60_000, 0, true, [{ instrumentId: sampleBook.instrumentId, windows: ltWin }])).instruments[0]!.times.length, 3);

  const batch = packTape([{ instrumentId: 'binance:BTCUSDT', tradeId: '1', side: 'sell', price: 90_000, usd: 45_000, lo: 89_995, hi: 90_000, t: T0, fills: 1 }], 9);
  const tf = encodeTape(batch);
  const tfBuf = serverWire.encodeTape(batch);
  assert.deepEqual(tf, new Uint8Array(tfBuf.buffer, tfBuf.byteOffset, tfBuf.byteLength));
  assert.equal(frameType(tf), WIRE_TAPE);
  assert.equal(decodeTape(tf)?.usd[0], -45_000);
});

test('decoders accept cross-realm ArrayBuffers and reject SharedArrayBuffer inputs', () => {
  const lv = encodeLevels([sampleBook], T0);
  const foreignAb = vm.runInNewContext(`new Uint8Array([${Array.from(lv).join(',')}]).buffer`) as ArrayBuffer;
  assert.equal(foreignAb instanceof ArrayBuffer, false, 'sanity: ArrayBuffer from another realm');
  assert.deepEqual([...decodeLevels(foreignAb).books[0]!.bids.lo], [90_000, 89_990]);

  const foreignView = vm.runInNewContext(`new Uint8Array([${Array.from(lv).join(',')}])`) as Uint8Array;
  assert.deepEqual([...decodeLevels(foreignView).books[0]!.asks.usd], [210_000]);

  const sab = new SharedArrayBuffer(lv.byteLength);
  const sabView = new Uint8Array(sab);
  sabView.set(lv);
  assert.throws(() => decodeLevels(sab as unknown as ArrayBuffer), TypeError);
  assert.throws(() => decodeLevels(sabView), TypeError);
  assert.throws(() => frameType(sabView), TypeError);

  // Spoofing Symbol.toStringTag or prototype on a SharedArrayBuffer must not bypass the intrinsic ArrayBuffer brand check.
  Object.defineProperty(sab, Symbol.toStringTag, { value: 'ArrayBuffer', configurable: true });
  assert.throws(() => decodeLevels(sab as unknown as ArrayBuffer), TypeError);
  assert.throws(() => decodeLevels(sabView), TypeError);
  Object.setPrototypeOf(sab, ArrayBuffer.prototype);
  assert.throws(() => decodeLevels(sab as unknown as ArrayBuffer), TypeError);
  assert.throws(() => decodeLevels(sabView), TypeError);
});

test('decoders accept unaligned Uint8Array views without throwing alignment errors', () => {
  const lv = encodeLevels([sampleBook], T0);
  const padded = new Uint8Array(lv.byteLength + 3);
  padded.set(lv, 3);
  const unaligned = padded.subarray(3, 3 + lv.byteLength);
  const decoded = decodeLevels(unaligned);
  assert.deepEqual([...decoded.books[0]!.bids.lo], [90_000, 89_990]);
});

test('open rejects truncated buffers, bad UTF-8, bad headers, invalid part specs, and misaligned offsets', () => {
  assert.throws(() => frameType(new ArrayBuffer(3)), RangeError);
  assert.throws(() => frameType(new ArrayBuffer(8)), /header length/);
  assert.throws(() => frameType(buildRawFrame(['not-an-object'])), /Malformed frame header/);
  assert.throws(() => frameType(buildRawFrame({ type: 123, parts: [] })), /Malformed frame header/);
  assert.throws(() => frameType(buildRawFrame({ type: 'levels' })), /part table/);

  // Truncated 8-byte header padding (header fits in 4+len, but buffer cuts off before padded payload start).
  const rawJson = new TextEncoder().encode('{"type":"levels","parts":[]}');
  const shortPad = new Uint8Array(4 + rawJson.byteLength);
  new DataView(shortPad.buffer).setUint32(0, rawJson.byteLength, true);
  shortPad.set(rawJson, 4);
  if ((4 + rawJson.byteLength) % 8 !== 0) {
    assert.throws(() => frameType(shortPad), /padding/);
  }

  // Invalid UTF-8 bytes in header.
  const badUtf8 = new Uint8Array(16);
  new DataView(badUtf8.buffer).setUint32(0, 4, true);
  badUtf8.set([0xff, 0xfe, 0xfd, 0xfc], 4);
  assert.throws(() => frameType(badUtf8));

  const valid = encodeLevels([sampleBook], T0);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.kind = 'u8'; })), /invalid kind/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.offset = -8; })), /invalid offset/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.offset = 1.5; })), /invalid offset/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.offset = 4; })), /invalid offset/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.length = -1; })), /invalid length/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.length = Number.MAX_SAFE_INTEGER; })), /exceeds/);
});

test('decoders reject overlapping or aliased part byte ranges while allowing disjoint out-of-order and shared zero-length parts', () => {
  const valid = encodeLevels([sampleBook], T0);
  // Point usd (part 2) at lo (part 0) so two parts share identical bytes.
  const aliased = mutateHeader(valid, h => {
    const parts = h.parts as { offset: number; length: number }[];
    parts[2]!.offset = parts[0]!.offset;
  });
  assert.throws(() => decodeLevels(aliased), /overlap/);

  // Partial overlap with extra trailing bytes (total claimed <= payloadBytes) caught by sorted finish() check.
  const paddedPayload = new Uint8Array(valid.byteLength + 128);
  paddedPayload.set(valid);
  const partialOverlap = mutateHeader(paddedPayload, h => {
    const parts = h.parts as { offset: number; length: number }[];
    parts[1]!.offset = parts[0]!.offset + 8; // overlaps second f64 of part 0
  });
  assert.throws(() => decodeLevels(partialOverlap), /overlap/);

  // Unaligned view with aliased parts exceeding payloadBytes rejected before copying.
  const repeated = buildRawFrame({
    type: WIRE_LEVELS,
    asOf: T0,
    instruments: [{ id: 'a:BTC', venue: 'a', timestamp: T0, coarse: false, bids: 2, asks: 2 }],
    parts: Array.from({ length: 6 }, () => ({ kind: 'f64', offset: 0, length: 2 })),
  }, new Uint8Array(16));
  const unalignedBuf = new Uint8Array(repeated.byteLength + 1);
  unalignedBuf.set(repeated, 1);
  assert.throws(() => decodeLevels(unalignedBuf.subarray(1)), /overlap/);

  // Disjoint out-of-order parts still decode cleanly.
  const swapped = mutateHeader(valid, h => {
    const parts = h.parts as { kind: string; offset: number; length: number }[];
    const tmp = parts[0]!;
    parts[0] = parts[1]!;
    parts[1] = tmp;
  });
  assert.equal(decodeLevels(swapped).books[0]!.bids.lo.length, 2);

  // Empty books share offset 0 across zero-length parts without tripping overlap detection.
  const emptyBook: ValuedBook = {
    ...sampleBook,
    bids: { lo: new Float64Array(0), hi: new Float64Array(0), usd: new Float64Array(0) },
    asks: { lo: new Float64Array(0), hi: new Float64Array(0), usd: new Float64Array(0) },
  };
  assert.equal(decodeLevels(encodeLevels([emptyBook, emptyBook], T0)).books.length, 2);
});

test('decodeLevels rejects wrong part kinds, side length mismatches, declared count mismatches, and bad item fields', () => {
  const valid = encodeLevels([sampleBook], T0);

  // Older servers without explicit `bids`/`asks` counts still decode if all three side arrays agree.
  const withoutCounts = mutateHeader(valid, h => {
    const inst = (h.instruments as Record<string, unknown>[])[0]!;
    delete inst.bids;
    delete inst.asks;
  });
  assert.equal(decodeLevels(withoutCounts).books[0]!.bids.usd.length, 2);

  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.kind = 'f32'; })), /part kind/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[1]!.length = 1; })), /side length/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.bids = 5; })), /side length/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.bids = -1; })), /side count/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.coarse = 'yes'; })), /Malformed levels frame/);
  assert.throws(() => decodeLevels(mutateHeader(valid, h => { h.asOf = null; })), /Malformed levels frame/);
});

test('decodeColumns rejects wrong part kinds, counts mismatch, aliased lt parts, unordered times, bad ranges, and extra keys', () => {
  const col1: Column = { t: T0, n: 12, bins: Int32Array.of(10, 11), bid: Float32Array.of(100, 0), ask: Float32Array.of(0, 200), lt: new Float32Array(LT_LENGTH).fill(1), ltN: 12 };
  const col2: Column = { t: T0 + 60_000, n: 12, bins: Int32Array.of(10), bid: Float32Array.of(50), ask: Float32Array.of(0), lt: new Float32Array(LT_LENGTH).fill(2), ltN: 12 };
  const valid = encodeColumns([{ instrumentId: 'binance:BTCUSDT', step: 20, columns: [col1, col2] }], T0, T0 + 120_000, 60_000);

  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.parts as Record<string, unknown>[])[0]!.kind = 'f32'; })), /part kind/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.counts = [3, 1]; })), /counts mismatch/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.counts = [-1, 1]; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.samples = [12]; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { h.stepMs = 'bad'; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { h.stepMs = 0; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { h.from = T0 + 180_000; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.step = 0; })), /Malformed columns frame/);

  // Negative step on empty instrument, zero step on populated instrument, and out-of-range column starts are rejected.
  assert.throws(() => decodeColumns(encodeColumns([{ instrumentId: 'x:BTC', step: -1, columns: [] }], T0, T0, 60_000)), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.times = [T0 - 60_000, T0]; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.times = [T0, T0 + 120_000]; })), /Malformed columns frame/);

  // Descending and duplicate window timestamps are rejected.
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.times = [T0 + 60_000, T0]; })), /Malformed columns frame/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.times = [T0, T0]; })), /Malformed columns frame/);

  // Tracker reference pointing into an instrument's bid/ask section (< 3 * instruments.length) is rejected.
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.lt = 1; })), /lt/);
  assert.throws(() => decodeColumns(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.lt = -1; })), /lt/);

  // Two instruments claiming the same appended tracker part are rejected.
  const twoInst = encodeColumns([
    { instrumentId: 'a:BTC', step: 20, columns: [col1] },
    { instrumentId: 'b:BTC', step: 20, columns: [col1] },
  ], T0, T0 + 60_000, 60_000);
  assert.throws(() => decodeColumns(mutateHeader(twoInst, h => {
    const insts = h.instruments as Record<string, unknown>[];
    insts[1]!.lt = insts[0]!.lt;
  })), /aliased/);

  const withExtra = mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.injected = 'nope'; });
  const decoded = decodeColumns(withExtra).instruments[0] as unknown as Record<string, unknown>;
  assert.equal('injected' in decoded, false);
});

test('decodeLt rejects non-object rows, negative windows, bad ranges, and descending/duplicate/NaN starts', () => {
  const valid = encodeLt(1, T0, T0 + 60_000, 60_000, 0, true, [{ instrumentId: 'binance:BTCUSDT', windows: { times: [T0], values: new Float32Array(LT_FIELDS) } }]);
  assert.throws(() => decodeLt(mutateHeader(valid, h => { h.instruments = [null]; })), /Malformed tracker frame/);
  assert.throws(() => decodeLt(mutateHeader(valid, h => { (h.instruments as Record<string, unknown>[])[0]!.windows = -1; })), /Malformed tracker frame/);
  assert.throws(() => decodeLt(mutateHeader(valid, h => { h.stepMs = 0; })), /Malformed tracker frame/);
  assert.throws(() => decodeLt(mutateHeader(valid, h => { h.from = T0 + 120_000; })), /Malformed tracker frame/);

  const descending = encodeLt(1, T0, T0 + 120_000, 60_000, 0, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [T0 + 60_000, T0], values: new Float32Array(LT_FIELDS * 2) },
  }]);
  assert.throws(() => decodeLt(descending), /Malformed tracker frame/);

  const duplicate = encodeLt(1, T0, T0 + 120_000, 60_000, 0, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [T0, T0], values: new Float32Array(LT_FIELDS * 2) },
  }]);
  assert.throws(() => decodeLt(duplicate), /Malformed tracker frame/);

  const nonFinite = encodeLt(1, T0, T0 + 60_000, 60_000, 0, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [NaN], values: new Float32Array(LT_FIELDS) },
  }]);
  assert.throws(() => decodeLt(nonFinite), /Malformed tracker frame/);

  // Window starts must fall strictly inside [from, to) so mergeWindows never duplicates the adjacent window.
  const atEnd = encodeLt(1, T0, T0 + 60_000, 60_000, 0, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [T0 + 60_000], values: new Float32Array(LT_FIELDS) },
  }]);
  assert.throws(() => decodeLt(atEnd), /Malformed tracker frame/);

  const beforeStart = encodeLt(1, T0, T0 + 60_000, 60_000, 0, true, [{
    instrumentId: 'binance:BTCUSDT',
    windows: { times: [T0 - 60_000], values: new Float32Array(LT_FIELDS) },
  }]);
  assert.throws(() => decodeLt(beforeStart), /Malformed tracker frame/);
});
