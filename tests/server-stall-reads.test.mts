// The reads and writes that held 8787's only thread for seconds (2026-12-05, Research_Findings.md): the footprint and flow stores' prunes
// read every row of their tables every 30 s, the open interest route read a market's whole month for each question, and the candle and
// open interest routes built every stored field of tens of thousands of rows at once. Each answer here is held to the one before the fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { createLocalServer } from '../src/server/http.mts';
import { installV2 } from '../src/server/v2/api.mts';
import { HistoryStore, OI_HISTORY_BOUNDED_TIME_SQL } from '../src/server/history.mts';
import { QuotaLedger } from '../src/core/quota.mts';
import { FlowRecorder } from '../src/server/v2/flow.mts';
import { FootprintRecorder } from '../src/server/v2/footprint.mts';
import { PRUNE_EVERY_MS, PruneClock, pruneSql } from '../src/server/v2/prune.mts';
import { aggregateCandles, aggregateOi, quoteRows, withLiveOi, type CandleRow, type OiRow } from '../src/shared/series.ts';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000, WEEK = 7 * DAY;

test("the footprint and flow stores let minutes past the retention go through the key's index, never by reading every row", () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE footprint_minutes (inst TEXT NOT NULL, t INTEGER NOT NULL, step REAL NOT NULL, rows TEXT NOT NULL, stats TEXT, PRIMARY KEY (inst, t));'
    + 'CREATE TABLE flow_minutes (inst TEXT NOT NULL, t INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (inst, t));');
  const plan = (sql: string): string[] => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(0) as { detail: string }[]).map(row => row.detail);
  for (const table of ['footprint_minutes', 'flow_minutes']) {
    assert.deepEqual(plan(`DELETE FROM ${table} WHERE t < ?`), [`SCAN ${table}`], 'the delete it replaced read every row');
    const steps = plan(pruneSql(table));
    assert.ok(steps.some(step => step.includes('COVERING INDEX')), steps.join(' / '));
    assert.ok(!steps.includes(`SCAN ${table}`), steps.join(' / '));
  }
  db.close();
});

test("a store prunes at its first save, then only once the retention's edge has moved ten minutes", () => {
  const clock = new PruneClock(), edge = 1_800_000_000_000;
  assert.equal(clock.due(edge), true, 'none yet: what a restart finds past the edge goes at once');
  clock.done(edge);
  assert.equal(clock.due(edge + PRUNE_EVERY_MS - 1), false);
  assert.equal(clock.due(edge + PRUNE_EVERY_MS), true);
  assert.equal(PRUNE_EVERY_MS, 10 * MIN);
  // The machine's clock put back an hour: the edge is behind the last prune, which would otherwise wait the hour and ten minutes.
  clock.done(edge + PRUNE_EVERY_MS);
  assert.equal(clock.due(edge - HOUR), true, 'an edge behind the last prune prunes (nothing new goes) and starts the clock again from there');
  clock.done(edge - HOUR);
  assert.equal(clock.due(edge - HOUR + PRUNE_EVERY_MS - 1), false);
});

test('the flow and footprint stores take a minute past the edge at the next prune due and keep every minute inside the week', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-prune-'));
  try {
    const T0 = 1_800_000_000_000;
    let now = T0;
    const flowFile = path.join(dir, 'flow.sqlite'), footprintFile = path.join(dir, 'footprint.sqlite');
    const flow = new FlowRecorder(flowFile, () => now), footprint = new FootprintRecorder(footprintFile, () => now);
    flow.flush(); footprint.flush(); // the first saves prune (nothing yet)
    // Minutes written behind the stores' backs: one past the edge, one just inside it.
    const flowDb = new DatabaseSync(flowFile), footprintDb = new DatabaseSync(footprintFile);
    const past = Math.floor((now - WEEK) / MIN) * MIN - MIN, inside = Math.floor((now - WEEK) / MIN) * MIN + 30 * MIN;
    for (const t of [past, inside]) {
      flowDb.prepare('INSERT INTO flow_minutes (inst, t, data) VALUES (?, ?, ?)').run('x:BTC', t, new Uint8Array(720));
      footprintDb.prepare('INSERT INTO footprint_minutes (inst, t, step, rows, stats) VALUES (?, ?, ?, ?, ?)').run('x:BTC', t, 10, '[]', null);
    }
    const held = (db: DatabaseSync, table: string): number[] => (db.prepare(`SELECT t FROM ${table} ORDER BY t`).all() as { t: number }[]).map(row => row.t);
    now += MIN; flow.flush(); footprint.flush();
    assert.deepEqual(held(flowDb, 'flow_minutes'), [past, inside], 'a minute later no prune is due: the minute past the edge waits');
    assert.deepEqual(held(footprintDb, 'footprint_minutes'), [past, inside]);
    now = T0 + PRUNE_EVERY_MS; flow.flush(); footprint.flush();
    assert.deepEqual(held(flowDb, 'flow_minutes'), [inside], 'ten minutes on, it goes and the minute inside stays');
    assert.deepEqual(held(footprintDb, 'footprint_minutes'), [inside]);
    flowDb.close(); footprintDb.close(); flow.close(); footprint.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** Two days and a bit of one market's open interest, a reading every 30 s (USD on two of three), another market between them. */
function oiStore(): { history: HistoryStore; id: string; t0: number; end: number } {
  const history = new HistoryStore({ filePath: ':memory:' });
  const id = 'x:BTC-PERP', t0 = Math.floor(Date.now() / DAY) * DAY - 2 * DAY - 2 * HOUR, end = t0 + 50 * HOUR;
  for (let t = t0; t < end; t += 30_000) {
    history.recordOi({ instrumentId: id, sourceTimestamp: t, receivedAt: t, base: 1_000 + Math.round(50 * Math.sin(t / 1e7)), quote: (t / 30_000) % 3 ? 85_000_000 + (t % 7_000) : null, quality: 'native' });
    if (t % MIN === 0) history.recordOi({ instrumentId: 'y:BTC-PERP', sourceTimestamp: t, receivedAt: t, base: 7, quality: 'native' });
  }
  return { history, id, t0, end };
}
const projected = (rows: unknown[]): unknown[] => (rows as Record<string, unknown>[]).map(row => ({ start: row.start, open: row.open, high: row.high, low: row.low, close: row.close, quoteOpen: row.quoteOpen, quoteHigh: row.quoteHigh, quoteLow: row.quoteLow, quoteClose: row.quoteClose }));

test("oiBarsFor answers listOi's bars for any window, those still waiting to be written too, with only the fields they are added up from", () => {
  const { history, id, t0, end } = oiStore();
  try {
    assert.ok(history.pendingOiBars.size > 0, 'the newest minute is still waiting to be written');
    const windows: [number, number][] = [[t0, end + MIN], [t0 + 12_345, t0 + 7 * HOUR + 999], [t0 + 5 * MIN + 30_000, t0 + 9 * MIN], [t0 + 6 * MIN, t0 + 8 * MIN], [end - 2 * MIN, end + HOUR], [0, t0], [end + HOUR, end + 2 * HOUR]];
    for (const [from, to] of windows) assert.deepEqual(history.oiBarsFor(id, from, to), projected(history.listOi(id, { from, to, limit: 300_000 })), `[${from - t0}, ${to - t0})`);
    // The bound on the key: a bar that ends at `from` is not in the window, one that ends after it is.
    assert.equal(history.oiBarsFor(id, t0 + 6 * MIN, t0 + 8 * MIN)[0]!.start, t0 + 6 * MIN);
    assert.equal(history.oiBarsFor(id, t0 + 6 * MIN - 1, t0 + 8 * MIN)[0]!.start, t0 + 5 * MIN);
  } finally { history.close(); }
});

test("an open interest window reads the market's key from the window's start, not from its oldest bar", () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  try {
    const steps = (history.db.prepare(`EXPLAIN QUERY PLAN SELECT bucket_start FROM oi_bars WHERE instrument_id = ? AND interval_ms = ? AND ${OI_HISTORY_BOUNDED_TIME_SQL}`).all('x', 60_000, 0, 0, 1) as { detail: string }[]).map(row => row.detail).join(' / ');
    assert.match(steps, /bucket_start>\? AND bucket_start<\?/, steps);
  } finally { history.close(); }
});

async function served(history: HistoryStore, run: (base: string, app: ReturnType<typeof createLocalServer>) => Promise<void>): Promise<void> {
  const app = createLocalServer({ history, quota: new QuotaLedger({ filePath: ':memory:' }), persistFixture: false });
  const v2 = installV2(app, { dataDir: '', persist: false, liveMs: 20, heartbeatMs: 500 });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  try { await run(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, app); } finally {
    v2.close(); app.server.closeAllConnections(); await new Promise<void>(resolve => app.server.close(() => resolve())); await app.close();
  }
}
const json = async (url: string): Promise<{ status: number; body: any }> => { const response = await fetch(url); return { status: response.status, body: await response.json() }; };

test('/api/v2/oi reads a long window a page at a time and answers what the whole read answered, in coins and in USD', async () => {
  const { history, id, t0, end } = oiStore();
  await served(history, async (base, app) => {
    // Live readings the server holds: two in the newest minutes, one after the window (left out), one of the other market.
    const from = t0 - 3 * HOUR + 17, to = end + 2 * HOUR;
    app.state.oi = [end - 50_000, end + 20_000, to + MIN].map((t, k) => ({ instrumentId: id, observationTimestamp: t, sourceTimestamp: t, receivedAt: t, base: 1_100 + k, quote: 86_000_000 + k, quality: 'native' }))
      .concat([{ instrumentId: 'y:BTC-PERP', observationTimestamp: end, sourceTimestamp: end, receivedAt: end, base: 9, quote: 9, quality: 'native' }]) as typeof app.state.oi;
    const at = (s: OiRow): number => Number(s.observationTimestamp ?? s.sourceTimestamp ?? s.receivedAt);
    for (const [tf, tfMs] of [['1h', HOUR], ['15m', 15 * MIN], ['1m', MIN]] as const) for (const usd of [false, true]) {
      const stored = history.listOi(id, { from, to, limit: 300_000 }) as OiRow[];
      const live = ((app.state.oi ?? []) as OiRow[]).filter(s => (s as { instrumentId?: unknown }).instrumentId === id && at(s) >= from && at(s) < to);
      assert.equal(live.length, 2);
      const before = aggregateOi(usd ? withLiveOi(quoteRows(stored), quoteRows(live)) : withLiveOi(stored, live), tfMs);
      const got = await json(`${base}/api/v2/oi?inst=${id}&tf=${tf}&from=${from}&to=${to}${usd ? '&usd=1' : ''}`);
      assert.equal(got.status, 200);
      assert.ok(before.length > 40, `${tf}: ${before.length} bars`);
      assert.deepEqual(got.body.bars, JSON.parse(JSON.stringify(before)), `${tf}${usd ? ' in USD' : ''}`);
    }
  });
});

test('/api/v2/oi answers a window of any length in a few reads of the store: the bars it holds, a page at a time', async () => {
  const { history, id, t0, end } = oiStore();
  const read = history.oiBarsFor.bind(history);
  let reads = 0;
  history.oiBarsFor = (...args: Parameters<HistoryStore['oiBarsFor']>) => { reads++; return read(...args); };
  await served(history, async base => {
    // From 1970 to the last safe millisecond: a day at a time that was 10^8 reads. The 3,000 minutes held are three pages of 1,440.
    const to = Number.MAX_SAFE_INTEGER;
    const got = await json(`${base}/api/v2/oi?inst=${id}&tf=1h&from=0&to=${to}`);
    assert.equal(got.status, 200);
    assert.equal(reads, 3);
    const stored = history.listOi(id, { from: 0, to, limit: 300_000 }) as OiRow[];
    assert.equal(stored.length, (end - t0) / MIN);
    assert.deepEqual(got.body.bars, JSON.parse(JSON.stringify(aggregateOi(withLiveOi(stored, []), HOUR))));
    // Years with nothing stored: one read.
    reads = 0;
    const empty = await json(`${base}/api/v2/oi?inst=${id}&tf=1d&from=0&to=${t0 - DAY}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.bars, []);
    assert.equal(reads, 1);
  });
});

test('candleBars keeps the rows listCandles keeps, and /api/v2/candles reads its minutes a page at a time with the answer the whole read gave', async () => {
  const history = new HistoryStore({ filePath: ':memory:' });
  const id = 'x:BTCUSDT', t0 = Math.floor(Date.now() / HOUR) * HOUR - 210 * HOUR, count = 12_100; // three pages of 5,000 and a part
  for (let k = 0; k < count; k++) {
    const t = t0 + k * MIN, open = 85_000 + (k % 97), close = open + ((k * 7) % 13) - 6;
    history.recordCandle({ instrumentId: id, interval: '1m', start: t, end: t + MIN, open, high: Math.max(open, close) + 3, low: Math.min(open, close) - 2, close, volume: k % 5, sourceTimestamp: t + MIN, receivedAt: t + MIN + 50, closed: true });
  }
  // Rows a writer before the checks could have left: neither read keeps them.
  const insert = history.db.prepare('INSERT OR REPLACE INTO candle_samples (instrument_id, interval, start_timestamp, end_timestamp, open, high, low, close, volume, source_timestamp, source_provenance, received_at, closed, quality, origin, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)');
  insert.run(id, '1m', t0 + 100 * MIN, t0 + 101 * MIN, 85_000, 84_000, 85_100, 85_050, 1, t0 + 101 * MIN, 'legacy-unverified', t0 + 101 * MIN, 'history', '{}');
  insert.run(id, '1m', t0 + 101 * MIN, t0 + 102 * MIN, 85_000, 85_100, 84_900, 85_050, -1, t0 + 102 * MIN, 'explicit-provider-end', t0 + 102 * MIN, 'history', '{}');
  const lean = (rows: unknown[]): unknown[] => (rows as Record<string, unknown>[]).map(row => ({ start: row.start, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume, receivedAt: Number(row.receivedAt) }));
  for (const [from, to] of [[t0, t0 + 5_000 * MIN], [t0 + 90 * MIN + 1, t0 + 130 * MIN], [t0 - DAY, t0 + 3 * MIN]] as [number, number][])
    assert.deepEqual(history.candleBars(id, '1m', from, to, 5_000), lean(history.listCandles(id, { interval: '1m', from, to, limit: 5_000 })), `[${from - t0}, ${to - t0})`);
  assert.equal(history.candleBars(id, '1m', t0 + 99 * MIN, t0 + 103 * MIN).map(bar => bar.start).join(), [t0 + 99 * MIN, t0 + 102 * MIN].join(), 'the two broken rows are left out');
  // A page that keeps fewer rows than it read ends the paging, before as now: the pages below are whole.
  history.db.prepare('DELETE FROM candle_samples WHERE start_timestamp IN (?, ?)').run(t0 + 100 * MIN, t0 + 101 * MIN);
  await served(history, async (base, app) => {
    for (const [tf, tfMs] of [['1h', HOUR], ['5m', 5 * MIN]] as const) {
      const from = t0 - HOUR, to = t0 + count * MIN + HOUR;
      // What the route answered before: listCandles a page at a time, then the live minutes it holds.
      const byStart = new Map<number, CandleRow & { receivedAt?: unknown }>();
      const take = (row: CandleRow & { receivedAt?: unknown }): void => { const held = byStart.get(row.start); if (!held || !(Number(held.receivedAt) > Number(row.receivedAt))) byStart.set(row.start, row); };
      let cursor = from;
      for (let page = 0; page < 12; page++) {
        const got = history.listCandles(id, { interval: '1m', from: cursor, to, limit: 5_000 }) as unknown as CandleRow[];
        for (const row of got) take(row);
        if (got.length < 5_000) break;
        cursor = got[got.length - 1]!.start + 1;
      }
      for (const row of app.state.candles?.[id] ?? []) if (row.start >= from && row.start < to) take(row as unknown as CandleRow);
      const before = aggregateCandles(byStart.values(), tfMs);
      const got = await json(`${base}/api/v2/candles?inst=${id}&tf=${tf}&from=${from}&to=${to}`);
      assert.equal(got.status, 200);
      assert.ok(before.length > 100, `${tf}: ${before.length} candles`);
      assert.deepEqual(got.body.candles, JSON.parse(JSON.stringify(before)), tf);
    }
  });
});

test('an open interest read in pieces stops when the server shuts down: nothing more is read from the closing store, nothing fails', async () => {
  const { history, id, t0, end } = oiStore();
  const app = createLocalServer({ history, quota: new QuotaLedger({ filePath: ':memory:' }), persistFixture: false });
  const v2 = installV2(app, { dataDir: '', persist: false, liveMs: 20, heartbeatMs: 500 });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  // Each piece holds the thread 30 ms, so the read lets the loop go after it (as a month of minutes does on the live store), and the first
  // piece starts the shutdown in the next turn, the order main.mts closes in: the store is closed before the read's next piece.
  const read = history.oiBarsFor.bind(history);
  let pieces = 0, shut: Promise<void> | null = null;
  history.oiBarsFor = (...args: Parameters<HistoryStore['oiBarsFor']>) => {
    pieces++;
    for (const until = performance.now() + 30; performance.now() < until;) { /* the thread held */ }
    shut ??= new Promise<void>(resolve => setImmediate(() => { v2.close(); void app.close().then(() => resolve()); }));
    return read(...args);
  };
  const errors: unknown[][] = [], error = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    await fetch(`${base}/api/v2/oi?inst=${id}&tf=1m&from=${t0}&to=${end}`).then(response => response.text(), () => null);
    await shut;
    await new Promise(resolve => setTimeout(resolve, 100));
  } finally {
    console.error = error;
    if (!shut) { v2.close(); await app.close(); }
  }
  assert.equal(pieces, 1, 'no piece read once the shutdown began');
  assert.deepEqual(errors.filter(args => String(args[0]).includes('/api/v2/oi')), [], 'no read of the closed store failed');
});
