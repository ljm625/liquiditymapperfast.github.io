import { defined, fields, list, numeric, textValue, fieldMap, injectMapFixture, injectArrayFixture } from './server-test-helpers.mts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore, OI_HISTORY_BOUNDED_TIME_SQL } from '../src/server/history.mts';
import { HISTORY_DEPTH_LEVELS_PER_SIDE } from '../src/core/representation-limits.mts';
import { logicalRetainedBytes } from '../src/core/retained-bytes.mts';

test('SQLite WAL history preserves OI observations and crossing provenance', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    const start = 1_700_000_040_000;
    history.recordOi({ instrumentId: 'binance:BTCUSDT', sourceTimestamp: start + 1000, receivedAt: start + 1010, base: 12, quote: 1200, quality: 'native' });
    history.recordOi({ instrumentId: 'binance:BTCUSDT', sourceTimestamp: start + 2000, receivedAt: start + 2010, base: 13, quality: 'native' });
    assert.deepEqual(history.listOi('binance:BTCUSDT'), [{
      instrumentId: 'binance:BTCUSDT', interval: '1m', start, end: start + 60_000,
      observationTimestamp: start, sourceTimestamp: start + 2000, timeBasis: 'exchange', receivedAt: start + 2010,
      base: 13, quote: null, open: 12, high: 13, low: 12, close: 13,
      quoteOpen: 1200, quoteHigh: 1200, quoteLow: 1200, quoteClose: null,
      samples: 2, sampleCount: 2, quality: 'sampled',
    }]);
    history.recordCrossing({ levelId: 'liq-1', observedAt: 3000, layer: 'liquidation', markPrice: 77000, direction: 'down', provisional: true });
    history.recordCrossing({ levelId: 'liq-1', observedAt: 3000, layer: 'liquidation', markPrice: 77000, direction: 'down', provisional: true });
  } finally { history.close(); }
});

test('an OI window gives exactly the bars that overlap it, and SQLite reads only the window', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    const MIN = 60_000, start = 1_700_000_040_000;
    let seed = 20261204;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    const ids = ['binance:BTCUSDT', 'bybit:BTCUSDT', 'okx:BTC-USDT-SWAP'];
    for (const id of ids) for (let minute = 0; minute < 400; minute += 1) {
      if (random() < 0.15) continue; // minutes nobody read
      const at = start + minute * MIN + 1 + Math.floor(random() * (MIN - 2));
      history.recordOi({ instrumentId: id, sourceTimestamp: at, receivedAt: at + 10, base: 1_000 + minute, quality: 'native' });
    }
    // Each market's newest bar is still pending (recordOi writes all but the newest), the rest are in SQLite.
    const whole = ids.map(id => history.listOi(id, { limit: 300_000 }));
    ids.forEach((id, index) => {
      const stored = Number(fields(history.db.prepare('SELECT COUNT(*) AS count FROM oi_bars WHERE instrument_id = ?').get(id)).count);
      assert.equal(stored, whole[index].length - 1, `${id}: all but the newest bar stored`);
    });
    const overlap = (rows: readonly Record<string, unknown>[], from: number, to: number) => rows.filter(row => Number(row.end) > from && Number(row.start) < to);
    const key = (row: Record<string, unknown>): string => `${String(row.start)}|${String(row.instrumentId)}`;
    const windows: [number, number][] = [[start + 10 * MIN, start + 11 * MIN], [start + 399 * MIN + 5, start + 400 * MIN], [start - 5 * MIN, start + 1]];
    for (let index = 0; index < 300; index += 1) {
      const inside = random() < 0.7 ? 1 + Math.floor(random() * (MIN - 1)) : 0; // from inside a bar (that bar overlaps) or on its edge
      const from = start + Math.floor(random() * 410 - 5) * MIN + inside;
      windows.push([from, from + 1 + Math.floor(random() * 90 * MIN)]);
    }
    let seen = 0;
    for (const [from, to] of windows) {
      ids.forEach((id, index) => {
        const expected = overlap(whole[index], from, to);
        seen += expected.length;
        assert.deepEqual(history.listOi(id, { from, to, limit: 300_000 }), expected, `${id} [${from}, ${to})`);
      });
      assert.deepEqual(history.listOi(null, { from, to, limit: 300_000 }).map(key).sort(), overlap(whole.flat(), from, to).map(key).sort(), `every market [${from}, ${to})`);
    }
    assert.ok(seen > 10_000, `the windows held bars (${seen})`);
    // Both bounds on bucket_start: SQLite reads the window, not each market's history from its first bar up to `to`.
    const plan = (sql: string): string => history.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => String(fields(row).detail)).join(' | ');
    const perMarket = plan(`SELECT * FROM oi_bars WHERE instrument_id = ? AND interval_ms = ? AND ${OI_HISTORY_BOUNDED_TIME_SQL} ORDER BY bucket_start ASC LIMIT ?`);
    const everyMarket = plan(`SELECT * FROM oi_bars WHERE interval_ms = ? AND ${OI_HISTORY_BOUNDED_TIME_SQL} ORDER BY bucket_start ASC, instrument_id ASC LIMIT ?`);
    assert.match(perMarket, /bucket_start>\? AND bucket_start<\?/, perMarket);
    assert.match(everyMarket, /bucket_start>\? AND bucket_start<\?/, everyMarket);
  } finally { history.close(); }
});

test('receipt-timed OI remains distinct without an exchange timestamp', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    const start = 1_700_000_000_000;
    for (let i = 1; i <= 100; i += 1) history.recordOi({ instrumentId: 'hyperliquid:BTC-PERP', sourceTimestamp: null, observationTimestamp: start + 10_000 + i, receivedAt: start + 10_000 + i, base: i, quality: 'sampled' });
    const rows = history.listOi('hyperliquid:BTC-PERP');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sourceTimestamp, null);
    assert.equal(rows[0].timeBasis, 'receipt');
    assert.equal(rows[0].open, 1);
    assert.equal(rows[0].high, 100);
    assert.equal(rows[0].close, 100);
    assert.equal(rows[0].samples, 100);
    history.recordOi({ instrumentId: 'hyperliquid:BTC-PERP', sourceTimestamp: 0, receivedAt: 20_000, base: 1, quality: 'native' });
    history.recordOi({ instrumentId: 'hyperliquid:BTC-PERP', sourceTimestamp: -1, receivedAt: 20_001, base: 1, quality: 'native' });
    history.recordOi({ instrumentId: 'hyperliquid:BTC-PERP', sourceTimestamp: null, observationTimestamp: 0, receivedAt: 20_002, base: 1, quality: 'sampled' });
    assert.equal(history.listOi('hyperliquid:BTC-PERP').length, 1);
  } finally { history.close(); }
});

test('old OI rows are migrated or quarantined before they are exposed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-oi-migrate-')); const filePath = path.join(directory, 'history.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('CREATE TABLE oi_samples (instrument_id TEXT NOT NULL, source_timestamp INTEGER NOT NULL, received_at INTEGER NOT NULL, base REAL NOT NULL, quote REAL, quality TEXT NOT NULL, PRIMARY KEY (instrument_id, source_timestamp));');
  db.prepare('INSERT INTO oi_samples VALUES (?, ?, ?, ?, ?, ?)').run('legacy:bad', 0, 10, 1, null, 'native');
  db.prepare('INSERT INTO oi_samples VALUES (?, ?, ?, ?, ?, ?)').run('legacy:good', 100, 110, 2, null, 'native');
  db.close();
  const history = new HistoryStore({ filePath });
  try {
    assert.deepEqual(history.listOi('legacy:bad'), []);
    assert.equal(history.listOi('legacy:good')[0].sourceTimestamp, 100);
    assert.equal(history.listOi('legacy:good')[0].timeBasis, 'exchange');
    assert.equal(history.listOi('legacy:good')[0].samples, 1);
    assert.equal(fields(history.db.prepare('SELECT COUNT(*) AS count FROM oi_samples_quarantine').get()).count, 1);
  } finally { history.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('state snapshots keep books and other high-frequency arrays out of the singleton', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    history.recordState({ asOf: 100, markPrice: 10, markets: [], books: { x: { bids: [[1, 2]] } }, oi: [{ base: 1 }], candles: { x: [] }, trades: [{ price: 1 }], layers: {}, statuses: {} });
    const payload = history.latestState();
    assert.equal(Object.hasOwn(defined(payload), 'books'), false);
    assert.equal(Object.hasOwn(defined(payload), 'oi'), false);
    assert.equal(Object.hasOwn(defined(payload), 'candles'), false);
    assert.equal(Object.hasOwn(defined(payload), 'trades'), false);
    assert.equal(Object.hasOwn(defined(payload), 'layers'), false);
    assert.equal(Object.hasOwn(defined(payload), 'layerSummary'), true);
    assert.ok(JSON.stringify(payload).length < 20_000);
    const many = Array.from({ length: 500 }, (_, index) => ({ instrumentId: `x:${index}`, bids: Array.from({ length: 500 }, () => [1, 1]) }));
    history.recordState({ asOf: 101, markets: many, layers: { liquidation: many }, statuses: { huge: { lastError: 'x'.repeat(10_000) } } });
    const bounded = history.latestState();
    assert.ok(list(defined(bounded).markets).length <= 256);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded), 'utf8') <= 64 * 1024);
    assert.equal(fields(fields(defined(bounded).layerSummary).liquidation).sourceTimestamp, null);
  } finally { history.close(); }
});

test('layer snapshots reject unknown source times', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    history.recordLayer({ layer: 'liquidation', instrumentId: 'hyperliquid:BTC-PERP', revision: 'missing-time', sourceTimestamp: null, receivedAt: 1000, complete: false, levels: [] });
    assert.equal(fields(history.db.prepare('SELECT COUNT(*) AS count FROM layer_snapshots').get()).count, 0);
    history.recordLayer({ layer: 'liquidation', instrumentId: 'hyperliquid:BTC-PERP', revision: 'known-time', sourceTimestamp: 2000, receivedAt: 2100, complete: false, levels: [] });
    assert.equal(fields(history.db.prepare('SELECT COUNT(*) AS count FROM layer_snapshots').get()).count, 1);
  } finally { history.close(); }
});

const insertLayerRow = (db: DatabaseSync, revision: string, payload: object): void => {
  db.prepare('INSERT INTO layer_snapshots (layer, instrument_id, revision, source_timestamp, received_at, complete, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('takeProfit', 'hyperliquid:BTC-PERP', revision, 3_000, 3_000, 1, JSON.stringify(payload));
};
const closedCandle = (start: number) => ({ instrumentId: 'binance:BTCUSDT', interval: '1m', start, end: start + 60_000, open: 100, high: 101, low: 99, close: 100, volume: 1, sourceTimestamp: start + 60_000, closed: true });

test('a mock provider\'s layers are never written; those an earlier version wrote go at start, and the file they left over its budget is compacted so the store writes again', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-mock-layers-')), filePath = path.join(directory, 'history.sqlite');
  const real = { layer: 'liquidation', instrumentId: 'hyperliquid:BTC-PERP', revision: 'real', sourceTimestamp: 2_000, receivedAt: 2_100, complete: true, coverage: 'provider', levels: [] };
  const budget = { maxCacheBytes: 400_000, maxMainBytes: 300_000, maxWalBytes: 100_000 };
  try {
    const first = new HistoryStore({ filePath });
    assert.equal(first.recordLayer({ ...real, revision: 'mock-a', coverage: 'mock', mock: true }), false, 'a mock snapshot is not written');
    assert.equal(first.recordLayer({ ...real, revision: 'mock-b', mock: true }), false);
    first.recordLayer(real); assert.equal(first.recordCandle(closedCandle(1_700_000_000_000)), true);
    first.close();
    // An earlier version wrote mock snapshots until the file passed its budget (on 2026-10-11 they were 206 MiB of 224).
    const raw = new DatabaseSync(filePath);
    for (let i = 0; i < 40; i++) insertLayerRow(raw, `mock-${i}`, { coverage: 'mock', mock: true, levels: 'x'.repeat(20_000) });
    raw.close();
    assert.ok(fs.statSync(filePath).size > budget.maxMainBytes, 'the file is over the budget');
    const history = new HistoryStore({ filePath, ...budget });
    try {
      const count = (table: string): number => Number(fields(history.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).count);
      assert.deepEqual([count('layer_snapshots'), count('candle_samples')], [1, 1], 'the mock snapshots went, the real snapshot and the candle stay');
      assert.ok(fs.statSync(filePath).size <= budget.maxMainBytes, 'compacted under the budget at start');
      assert.equal(fields(history.enforceStorageBudget()).persistenceSuspended, false, 'so the store is not suspended');
      assert.equal(history.recordCandle(closedCandle(1_700_000_060_000)), true, 'and writes again');
    } finally { history.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a file the mock snapshots leave mostly empty is compacted at start even under its budget', () => {
  // A store shut down just under its budget (its last compaction gave back the little room it had) and then rid of the mock snapshots
  // would otherwise keep a file of free pages, as on 2026-10-11 (224 MiB, 206 of them mock).
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-mock-half-')), filePath = path.join(directory, 'history.sqlite');
  try {
    const first = new HistoryStore({ filePath }); assert.equal(first.recordCandle(closedCandle(1_700_000_000_000)), true); first.close();
    const raw = new DatabaseSync(filePath);
    for (let i = 0; i < 40; i++) insertLayerRow(raw, `mock-${i}`, { coverage: 'mock', levels: 'x'.repeat(20_000) });
    raw.close();
    const before = fs.statSync(filePath).size, history = new HistoryStore({ filePath });
    try {
      const after = fs.statSync(filePath).size;
      assert.ok(after * 4 < before, `the room the mock snapshots took is given back (${before} -> ${after} bytes)`);
      assert.equal(Number(fields(history.db.prepare('SELECT COUNT(*) AS count FROM candle_samples').get()).count), 1);
      assert.equal(history.recordCandle(closedCandle(1_700_000_060_000)), true);
    } finally { history.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('busy readers suspend persistence instead of claiming a hard-cap repair', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-budget-busy-'));
  const filePath = path.join(directory, 'history.sqlite');
  const history = new HistoryStore({ filePath, maxCacheBytes: 200_000, maxMainBytes: 160_000, maxWalBytes: 40_000 });
  let reader;
  try {
    for (let index = 1; index <= 100; index += 1) history.recordOi({ instrumentId: 'busy:BTC', sourceTimestamp: index * 60_000, receivedAt: index * 60_000 + 1, base: index, quality: 'sampled' });
    reader = new DatabaseSync(filePath);
    reader.exec('BEGIN; SELECT COUNT(*) FROM oi_bars;');
    const result = history.enforceStorageBudget({ compact: true, maxPasses: 2 });
    assert.equal(result.checkpointBusy, true);
    assert.equal(fields(result).persistenceSuspended, true);
    assert.equal(result.suspensionReason, 'long-reader-or-checkpoint-busy');
    reader.exec('ROLLBACK');
    const recovered = history.enforceStorageBudget({ compact: true, maxPasses: 2 });
    assert.equal(recovered.checkpointBusy, false);
    assert.equal(recovered.persistenceSuspended, false);
    assert.equal(recovered.suspensionReason, null);
  } finally {
    try { reader?.exec('ROLLBACK'); } catch {}
    try { reader?.close(); } catch {}
    history.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('history retained diagnostics grow with the actual in-memory failure payload', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    const before = history.retainedDiagnostics();
    assert.strictEqual(history.retainedDiagnostics({ cached: true }), before);
    injectArrayFixture(history.pendingDepthFailures, { instrumentId: 'binance:BTCUSDT', timestamp: 1, payload: '€'.repeat(2_048) });
    const after = history.retainedDiagnostics();
    assert.ok(defined(after.logicalComponents).pendingDepthFailures > defined(before.logicalComponents).pendingDepthFailures);
    assert.ok(defined(after.logicalComponents).diagnosticsCache > defined(before.logicalComponents).diagnosticsCache);
    assert.equal(defined(after.logicalComponents).diagnosticsCache, logicalRetainedBytes(history.retainedDiagnosticsCache));
    assert.ok(defined(after.logicalBytes) > defined(before.logicalBytes));
    assert.equal(after.logicalBytes, Object.values(defined(after.logicalComponents)).reduce((sum, bytes) => sum + bytes, 0));
    assert.ok(defined(history.retainedDiagnostics({ cached: true }).logicalBytes) > defined(before.logicalBytes));
  } finally { history.close(); }
});

test('legacy positive OI promotion is bounded across multiple migration batches', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-oi-batch-')); const filePath = path.join(directory, 'history.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('CREATE TABLE oi_samples (instrument_id TEXT NOT NULL, source_timestamp INTEGER NOT NULL, received_at INTEGER NOT NULL, base REAL NOT NULL, quote REAL, quality TEXT NOT NULL, PRIMARY KEY (instrument_id, source_timestamp));');
  const insert = db.prepare('INSERT INTO oi_samples VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try { for (let index = 1; index <= 1_201; index += 1) insert.run('legacy:batch', index, index + 1, index, null, 'native'); db.exec('COMMIT'); }
  catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  db.close();
  const history = new HistoryStore({ filePath });
  try {
    assert.equal(history.listOi('legacy:batch').length, 1);
    assert.equal(history.listOi('legacy:batch')[0].samples, 1_201);
    assert.equal(history.listOi('legacy:batch')[0].open, 1);
    assert.equal(history.listOi('legacy:batch')[0].close, 1_201);
    assert.equal(fields(history.db.prepare('SELECT COUNT(*) AS count FROM oi_samples').get()).count, 0);
  } finally { history.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('legacy OI migration freezes its rowid cutoff and preserves later receipt-time rows', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-oi-cutoff-')); const filePath = path.join(directory, 'history.sqlite');
  const legacyCount = 5_005;
  const db = new DatabaseSync(filePath);
  db.exec('CREATE TABLE oi_samples (instrument_id TEXT NOT NULL, source_timestamp INTEGER NOT NULL, received_at INTEGER NOT NULL, base REAL NOT NULL, quote REAL, quality TEXT NOT NULL, PRIMARY KEY (instrument_id, source_timestamp));');
  const insert = db.prepare('INSERT INTO oi_samples VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try { for (let index = 1; index <= legacyCount; index += 1) insert.run('legacy:cutoff', index, index + 1, index, null, 'native'); db.exec('COMMIT'); }
  catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  db.close();
  let first; let second; let third;
  try {
    first = new HistoryStore({ filePath, legacyOiMigrationMaxRows: 1 });
    assert.equal(fields(first.db.prepare("SELECT COUNT(*) AS count FROM oi_samples WHERE source_time IS NULL AND (time_basis IS NULL OR time_basis = 'exchange')").get()).count, legacyCount - 1);
    assert.equal(fields(first.db.prepare("SELECT value FROM migration_state WHERE key = 'oi-legacy-pending'").get() ?? {}).value, '1');
    first.recordOi({ instrumentId: 'receipt:cutoff', sourceTimestamp: null, observationTimestamp: 99_999, receivedAt: 100_000, base: 42, quality: 'sampled' });
    first.close(); first = null;
    second = new HistoryStore({ filePath, legacyOiMigrationMaxRows: 1 });
    assert.equal(fields(second.db.prepare("SELECT COUNT(*) AS count FROM oi_samples WHERE source_time IS NULL AND (time_basis IS NULL OR time_basis = 'exchange')").get()).count, legacyCount - 2);
    assert.equal(second.listOi('receipt:cutoff')[0].sourceTimestamp, null);
    assert.equal(second.listOi('receipt:cutoff')[0].timeBasis, 'receipt');
    second.close(); second = null;
    third = new HistoryStore({ filePath, legacyOiMigrationMaxRows: 1 });
    assert.equal(third.listOi('receipt:cutoff')[0].sourceTimestamp, null);
    assert.equal(third.listOi('receipt:cutoff')[0].timeBasis, 'receipt');
    assert.equal(fields(third.db.prepare("SELECT value FROM migration_state WHERE key = 'oi-legacy-pending'").get() ?? {}).value, '1');
  } finally {
    for (const store of [third, second, first]) { try { store?.close(); } catch {} }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('legacy Hyperliquid OI samples still waiting to become bars are halved once, with their USD, however many starts the migration takes', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-oi-hl-legacy-')); const filePath = path.join(directory, 'history.sqlite');
  const db = new DatabaseSync(filePath);
  db.exec('CREATE TABLE oi_samples (instrument_id TEXT NOT NULL, source_timestamp INTEGER NOT NULL, received_at INTEGER NOT NULL, base REAL NOT NULL, quote REAL, quality TEXT NOT NULL, PRIMARY KEY (instrument_id, source_timestamp));');
  const insert = db.prepare('INSERT INTO oi_samples VALUES (?, ?, ?, ?, ?, ?)');
  // Hyperliquid's own two-sided figure, a minute apart, as a build from before both migrations stored its readings.
  for (let index = 1; index <= 3; index += 1) insert.run('hyperliquid:BTC-PERP', index * 60_000, index * 60_000 + 1, 100 * index, 8_000_000 * index, 'native');
  db.close();
  let store: HistoryStore | null = null;
  try {
    for (let start = 0; start < 10; start += 1) {
      store = new HistoryStore({ filePath, legacyOiMigrationMaxRows: 1 });
      assert.equal(fields(store.db.prepare("SELECT value FROM migration_state WHERE key = 'hyperliquid-oi-single'").get() ?? {}).value, '1', 'marked at the first start');
      const left = Number(fields(store.db.prepare('SELECT COUNT(*) AS count FROM oi_samples').get()).count);
      if (left === 0) break;
      store.close(); store = null;
    }
    const bars = defined(store).listOi('hyperliquid:BTC-PERP') as { close?: number; quote?: number | null }[];
    assert.deepEqual(bars.map(bar => [bar.close, bar.quote]), [[50, 4_000_000], [100, 8_000_000], [150, 12_000_000]], 'one side, never a quarter');
  } finally {
    try { store?.close(); } catch {}
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('durable candles strip provider payloads while retaining closed/native provenance', () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    assert.equal(history.recordCandle({ instrumentId: 'x:BTC', interval: '1m', start: 0, end: 60_000, open: 100, high: 101, low: 99, close: 100.5, volume: 2, sourceTimestamp: 60_000, receivedAt: 60_001, closed: false, quality: 'forming' }), false);
    assert.equal(fields(history.db.prepare('SELECT COUNT(*) AS count FROM candle_samples').get()).count, 0);
    assert.equal(history.recordCandle({ instrumentId: 'x:BTC', interval: '1m', start: 60_000, end: 120_000, open: 100, high: 101, low: 99, close: 100.5, volume: 2, sourceTimestamp: 120_000, receivedAt: 120_001, closed: true, quality: 'native', payload: { raw: 'x'.repeat(100_000), rows: Array(1000).fill(1) } }), true);
    const row = history.db.prepare('SELECT payload_json AS payload FROM candle_samples').get();
    assert.ok(textValue(fields(row).payload).length < 2_000);
    assert.equal(JSON.parse(textValue(fields(row).payload)).closed, true);
  } finally { history.close(); }
});

test('modern receipt-time OI keeps nullable exchange provenance across restart', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-oi-receipt-')); const filePath = path.join(directory, 'history.sqlite');
  try {
    const first = new HistoryStore({ filePath });
    first.recordOi({ instrumentId: 'receipt:BTC', sourceTimestamp: null, observationTimestamp: 123_000, receivedAt: 123_010, base: 42, quality: 'sampled' });
    first.close();
    const second = new HistoryStore({ filePath });
    try {
      const [row] = second.listOi('receipt:BTC');
      assert.equal(row.sourceTimestamp, null);
      assert.equal(row.timeBasis, 'receipt');
      assert.equal(fields(second.db.prepare("SELECT value FROM migration_state WHERE key = 'oi-legacy-pending'").get() ?? {}).value ?? '0', '0');
    } finally { second.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('prior-schema migration preserves valid durable observations', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-schema-preserve-'));
  const filePath = path.join(directory, 'history.sqlite');
  const legacy = new DatabaseSync(filePath);
  legacy.exec('CREATE TABLE oi_samples (instrument_id TEXT NOT NULL, source_timestamp INTEGER NOT NULL, received_at INTEGER NOT NULL, base REAL NOT NULL, quote REAL, quality TEXT NOT NULL, PRIMARY KEY (instrument_id, source_timestamp));');
  legacy.prepare('INSERT INTO oi_samples VALUES (?, ?, ?, ?, ?, ?)').run('legacy:keep', 123_000, 123_010, 42, 5_000, 'native');
  legacy.close();
  const history = new HistoryStore({ filePath });
  try {
    assert.deepEqual(history.listOi('legacy:keep'), [{
      instrumentId: 'legacy:keep', interval: '1m', start: 120_000, end: 180_000,
      observationTimestamp: 120_000, sourceTimestamp: 123_000, timeBasis: 'exchange', receivedAt: 123_010,
      base: 42, quote: 5_000, open: 42, high: 42, low: 42, close: 42,
      quoteOpen: 5_000, quoteHigh: 5_000, quoteLow: 5_000, quoteClose: 5_000,
      samples: 1, sampleCount: 1, quality: 'native',
    }]);
    assert.equal(fields(history.db.prepare('SELECT COUNT(*) AS count FROM oi_samples_quarantine').get()).count, 0);
  } finally { history.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});
