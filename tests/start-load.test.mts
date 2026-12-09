import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket, WebSocketServer } from 'ws';
import { SqliteColumnStore } from '../src/server/v2/store.mts';
import { FlowRecorder, SqliteFlowStore } from '../src/server/v2/flow.mts';
import { SqliteCoverageStore, TradeCoverage } from '../src/server/v2/coverage.mts';
import { FootprintRecorder, SqliteFootprintStore } from '../src/server/v2/footprint.mts';
import { PrintStream, SqlitePrintStore } from '../src/server/v2/prints.mts';
import { DepthRecorder, HOT_MS } from '../src/server/v2/recorder.mts';
import { StartGate, loadInTurns, type LoadSteps } from '../src/server/v2/start.mts';
import { installV2, installV2Async } from '../src/server/v2/api.mts';
import { createLocalServer } from '../src/server/http.mts';
import { HistoryStore } from '../src/server/history.mts';
import { QuotaLedger } from '../src/core/quota.mts';
import { parseStats, SIZE_EDGES } from '../src/shared/footprint.ts';
import { LT_LENGTH } from '../src/shared/lt-sample.ts';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** The fixture's clock: its minutes are the week and a day before it, so a server started on the real clock reads them as recent. */
const NOW = Math.floor(Date.now() / MIN) * MIN;
const IDS = ['binance:BTCUSDT', 'B:x', 'bybit:BTCUSDT', 'okx:BTC-USDT-SWAP', 'a:BTC'];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await sleep(5); }
  assert.fail(`timed out waiting for ${what}`);
}

/** A seeded generator, so a failure can be read again. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296; };
}
const shuffled = <T,>(items: readonly T[], rnd: () => number): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
};
const floats = (n: number, rnd: () => number, scale: number): Uint8Array => new Uint8Array(Float32Array.from({ length: n }, () => Math.round(rnd() * scale * 100) / 100).buffer);

/**
 * A recordings database as the server keeps it, written the way years of restarts leave one: rows put in no particular order, minutes
 * written again (a new row id each time), rows deleted (holes in the ids), rows another layout wrote (left out by every read), many rows on
 * one time (ties across a page's edge), and rows older than the week.
 */
function fixture(): { dir: string; db: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-load-')), db = path.join(dir, 'depth-v2.sqlite');
  // The stores make their tables and indexes, as the server's do.
  for (const store of [new SqliteColumnStore(db), new SqliteFlowStore(db), new SqliteCoverageStore(db), new SqliteFootprintStore(db), new SqlitePrintStore(db)]) store.close();
  const raw = new DatabaseSync(db), rnd = random(20261205);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)]!;
  raw.exec('BEGIN');
  // Flow: 720 bytes a minute (480 before prices were kept, another length from another layout).
  const flow = raw.prepare('INSERT OR REPLACE INTO flow_minutes (inst, t, data) VALUES (?, ?, ?)');
  const flowData = (): Uint8Array => { const r = rnd(); return r < 0.01 ? floats(25, rnd, 9) : r < 0.1 ? floats(120, rnd, 5e4) : new Uint8Array([...floats(120, rnd, 5e4), ...floats(60, rnd, 1e5)]); };
  const flowKeys = IDS.flatMap(inst => Array.from({ length: (8 * DAY) / (5 * MIN) }, (_, i) => [inst, NOW - 8 * DAY + i * 5 * MIN] as const));
  for (const [inst, t] of shuffled(flowKeys, rnd)) flow.run(inst, t, flowData());
  for (const [inst, t] of shuffled(flowKeys, rnd).slice(0, flowKeys.length / 10)) flow.run(inst, t, flowData());
  for (const [inst, t] of shuffled(flowKeys, rnd).slice(0, flowKeys.length / 20)) raw.prepare('DELETE FROM flow_minutes WHERE inst = ? AND t = ?').run(inst, t);
  // Footprint: rows of three or five numbers, statistics of this version, of none, or unreadable; the step can change within an instrument.
  const footprint = raw.prepare('INSERT OR REPLACE INTO footprint_minutes (inst, t, step, rows, stats) VALUES (?, ?, ?, ?, ?)');
  const fpRow = (): [number, string, string | null] => {
    const counted = rnd() < 0.5, base = 90_000 + Math.floor(rnd() * 500);
    const rows = Array.from({ length: 1 + Math.floor(rnd() * 6) }, (_, i) => counted ? [base + i, rnd() * 1e5, rnd() * 1e5, Math.floor(rnd() * 9), Math.floor(rnd() * 9)] : [base + i, rnd() * 1e5, rnd() * 1e5]);
    const bucket = () => SIZE_EDGES.map(() => Math.round(rnd() * 1e6));
    const r = rnd(), stats = r < 0.6 ? JSON.stringify([Math.floor(rnd() * 50), Math.floor(rnd() * 50), bucket(), bucket(), 2]) : r < 0.7 ? '[1, 2' : null;
    return [pick([0.5, 1, 5]), JSON.stringify(rows), stats];
  };
  const fpKeys = IDS.flatMap(inst => Array.from({ length: (8 * DAY) / (15 * MIN) }, (_, i) => [inst, NOW - 8 * DAY + i * 15 * MIN] as const));
  for (const [inst, t] of shuffled(fpKeys, rnd)) footprint.run(inst, t, ...fpRow());
  for (const [inst, t] of shuffled(fpKeys, rnd).slice(0, fpKeys.length / 10)) footprint.run(inst, t, ...fpRow());
  for (const [inst, t] of shuffled(fpKeys, rnd).slice(0, fpKeys.length / 20)) raw.prepare('DELETE FROM footprint_minutes WHERE inst = ? AND t = ?').run(inst, t);
  // Coverage: twelve ends only, so hundreds of stretches end at each; metrics and kinds of other layouts; stretches written again.
  const coverage = raw.prepare('INSERT OR REPLACE INTO coverage (inst, metric, t0, t1, kind, first_id, first_t, last_id, last_t) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const stretch = (inst: string, metric: string, t0: number): void => {
    const t1 = NOW - 8 * DAY + Math.floor(rnd() * 12) * 16 * HOUR, seam = rnd() < 0.5;
    coverage.run(inst, metric, t0, t1, pick(['live', 'live', 'recovered', 'gap']), seam ? `f${t0}` : null, seam ? t0 + 5 : null, rnd() < 0.5 ? `l${t0}` : null, rnd() < 0.5 ? t1 - 5 : null);
  };
  const covKeys = Array.from({ length: 9_000 }, () => [pick(IDS), pick(['trades', 'trades', 'trades', 'depth', 'other']), NOW - 9 * DAY + Math.floor(rnd() * 8 * DAY)] as const);
  for (const [inst, metric, t0] of covKeys) stretch(inst, metric, t0);
  for (const [inst, metric, t0] of shuffled(covKeys, rnd).slice(0, 900)) stretch(inst, metric, t0);
  // Prints: twenty-four times only (each hundreds of prints), sides of another layout, sizes either side of the sums' smallest band.
  const prints = raw.prepare('INSERT INTO prints (t, inst, side, price, usd, lo, hi, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 9_000; i++) prints.run(NOW - 8 * DAY + Math.floor(rnd() * 12) * 16 * HOUR + (rnd() < 0.5 ? 0 : 1), pick(IDS), pick(['buy', 'sell', 'buy', 'sell', 'other']), 90_000 + Math.round(rnd() * 1e5) / 100, Math.round(Math.exp(Math.log(5e4) + rnd() * Math.log(100))), null, null, null);
  raw.exec('DELETE FROM prints WHERE rowid % 17 = 3');
  // Depth: whole and broken blobs; trackers of the layout, of another length, with no samples, and for minutes with no column.
  const columns = raw.prepare('INSERT OR REPLACE INTO depth_columns (inst, t, n, step, data) VALUES (?, ?, ?, ?, ?)');
  const trackers = raw.prepare('INSERT OR REPLACE INTO depth_lt (inst, t, n, data) VALUES (?, ?, ?, ?)');
  const depthKeys = [...IDS, 'c:ETH'].flatMap(inst => Array.from({ length: (8 * DAY) / (30 * MIN) }, (_, i) => [inst, NOW - 8 * DAY + i * 30 * MIN] as const));
  for (const [inst, t] of shuffled(depthKeys, rnd)) {
    const count = 1 + Math.floor(rnd() * 6), bins = new Uint8Array(Int32Array.from({ length: count }, (_, i) => 4_500 + i).buffer);
    columns.run(inst, t, 1 + Math.floor(rnd() * 12), pick([1, 5]), rnd() < 0.02 ? new Uint8Array(13) : new Uint8Array([...bins, ...floats(count, rnd, 1e6), ...floats(count, rnd, 1e6)]));
    const r = rnd();
    if (r < 0.6) trackers.run(inst, t, Math.floor(rnd() * 4), floats(LT_LENGTH, rnd, 1e6));
    else if (r < 0.65) trackers.run(inst, t, 3, floats(LT_LENGTH + 1, rnd, 1e6));
    else if (r < 0.7) trackers.run(inst, t + 7 * MIN, 2, floats(LT_LENGTH, rnd, 1e6));
  }
  raw.exec('COMMIT');
  raw.close();
  return { dir, db };
}

// The reads the stores made in one go before 2026-12-05, as they were: what each read a page at a time must give, in the same order.
type FlowOut = { inst: string; t: number; buy: Float32Array; sell: Float32Array; px?: Float32Array };
function flowOnce(raw: DatabaseSync, since: number): FlowOut[] {
  return (raw.prepare('SELECT inst, t, data FROM flow_minutes WHERE t >= ?').all(since) as { inst: string; t: number; data: Uint8Array }[]).flatMap(row => {
    if (row.data.byteLength !== 480 && row.data.byteLength !== 720) return [];
    const copy = row.data.slice().buffer;
    return [{ inst: row.inst, t: row.t, buy: new Float32Array(copy, 0, 60), sell: new Float32Array(copy, 240, 60), ...(row.data.byteLength === 720 ? { px: new Float32Array(copy, 480, 60) } : {}) }];
  });
}
function footprintOnce(raw: DatabaseSync, since: number) {
  return (raw.prepare('SELECT inst, t, step, rows, stats FROM footprint_minutes WHERE t >= ?').all(since) as { inst: string; t: number; step: number; rows: string; stats: string | null }[])
    .map(row => ({ inst: row.inst, t: row.t, step: row.step, bins: JSON.parse(row.rows) as [number, number, number][], stats: parseStats(row.stats) }));
}
function coverageOnce(raw: DatabaseSync, since: number) {
  type Row = { inst: string; metric: string; t0: number; t1: number; kind: string; first_id: string | null; first_t: number | null; last_id: string | null; last_t: number | null };
  const seam = (id: string | null, t: number | null) => id !== null && t !== null && Number.isFinite(t) ? { id, t } : undefined;
  return (raw.prepare('SELECT inst, metric, t0, t1, kind, first_id, first_t, last_id, last_t FROM coverage WHERE t1 >= ?').all(since) as Row[]).flatMap(row => {
    if ((row.metric !== 'trades' && row.metric !== 'depth') || (row.kind !== 'live' && row.kind !== 'recovered')) return [];
    const first = seam(row.first_id, row.first_t), last = seam(row.last_id, row.last_t);
    return [{ inst: row.inst, metric: row.metric, from: row.t0, to: row.t1, kind: row.kind, ...(first ? { first } : {}), ...(last ? { last } : {}) }];
  });
}
function printsOnce(raw: DatabaseSync, since: number, minUsd: number) {
  return (raw.prepare('SELECT t, inst, side, price, usd, lo, hi, n FROM prints WHERE t >= ? AND usd >= ?').all(since, minUsd) as { t: number; inst: string; side: string; price: number; usd: number }[])
    .flatMap(row => row.side === 'buy' || row.side === 'sell' ? [{ t: row.t, id: row.inst, side: row.side, price: row.price, usd: row.usd }] : []);
}
function depthOnce(raw: DatabaseSync, since: number) {
  const lt = new Map<string, { n: number; values: Float32Array }>();
  for (const row of raw.prepare('SELECT inst, t, n, data FROM depth_lt WHERE t >= ? ORDER BY inst, t').all(since) as { inst: string; t: number; n: number; data: Uint8Array }[]) {
    if (row.data.byteLength !== LT_LENGTH * 4 || !(row.n > 0)) continue;
    lt.set(`${row.inst}|${row.t}`, { n: row.n, values: new Float32Array(row.data.slice().buffer) });
  }
  return (raw.prepare('SELECT inst, t, n, step, data FROM depth_columns WHERE t >= ? ORDER BY inst, t').all(since) as { inst: string; t: number; n: number; step: number; data: Uint8Array }[]).flatMap(row => {
    const count = row.data.byteLength / 12;
    if (!Number.isInteger(count)) return [];
    const copy = row.data.slice().buffer, tracker = lt.get(`${row.inst}|${row.t}`);
    return [{ instrumentId: row.inst, step: row.step, column: {
      t: row.t, n: row.n, bins: new Int32Array(copy, 0, count), bid: new Float32Array(copy, count * 4, count), ask: new Float32Array(copy, count * 8, count),
      ...(tracker ? { lt: tracker.values, ltN: tracker.n } : {}) } }];
  });
}

test('each store read a page at a time gives what one read of it gave, in the same order', () => {
  const { dir, db } = fixture();
  // A cut that falls on one of the coverage's and prints' times, so the rows on it are kept and the ones before it are not.
  const since = NOW - 8 * DAY + 3 * 16 * HOUR;
  const raw = new DatabaseSync(db);
  const flow = new SqliteFlowStore(db), footprint = new SqliteFootprintStore(db), coverage = new SqliteCoverageStore(db), prints = new SqlitePrintStore(db), depth = new SqliteColumnStore(db);
  try {
    const flowOne = flowOnce(raw, since);
    assert.ok(flowOne.length > 6_000, 'three pages');
    assert.deepEqual([...flow.load(since)], flowOne);
    const footprintOne = footprintOnce(raw, since);
    assert.ok(footprintOne.length > 2_000 && footprintOne.some(row => row.stats) && footprintOne.some(row => !row.stats));
    assert.deepEqual([...footprint.load(since)], footprintOne);
    const coverageOne = coverageOnce(raw, since);
    assert.ok(coverageOne.length > 3_000 && coverageOne.some(row => row.from < since && row.to === since), 'pages, and stretches that end at the cut');
    assert.deepEqual([...coverage.load(since)], coverageOne);
    const printsOne = printsOnce(raw, since, 100_000);
    assert.ok(printsOne.length > 2_500 && printsOne.some(p => p.t === since), 'pages, and prints at the cut');
    assert.deepEqual([...prints.summed(since, 100_000)], printsOne);
    const depthOne = depthOnce(raw, since);
    assert.ok(depthOne.length > 1_000 && depthOne.some(row => row.column.lt) && depthOne.some(row => !row.column.lt));
    assert.deepEqual([...depth.load(since)], depthOne);
  } finally {
    for (const store of [flow, footprint, coverage, prints, depth, raw]) store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a recorder read in turns of the event loop holds what it holds when read in one go in its constructor', async () => {
  const { dir, db } = fixture();
  const now = () => NOW;
  // Turns of no time: 31 rows each, so every recorder is read over hundreds of turns.
  const inTurns = async (loading: LoadSteps | null): Promise<void> => { assert.ok(loading, 'a store to read'); await loadInTurns([loading], undefined, 0); };
  const open: { close(): void }[] = [];
  try {
    const depthStores = [new SqliteColumnStore(db), new SqliteColumnStore(db)];
    open.push(...depthStores);
    const depthOne = new DepthRecorder({ store: depthStores[0]!, now }), depthTurns = new DepthRecorder({ store: depthStores[1]!, now, defer: true });
    assert.equal(depthTurns.columns.size, 0, 'nothing is read before its turns');
    await inTurns(depthTurns.loading);
    assert.ok(depthOne.columns.size === IDS.length + 1);
    assert.deepEqual(depthTurns.columns, depthOne.columns);
    assert.deepEqual(depthTurns.steps, depthOne.steps);
    assert.ok([...depthTurns.columns.values()].every(list => list.every((column, i) => i === 0 || list[i - 1]!.t < column.t)), 'the columns of each instrument by time');

    const flowOne = new FlowRecorder(db, now), flowTurns = new FlowRecorder(db, now, true);
    open.push(flowOne, flowTurns);
    await inTurns(flowTurns.loading);
    assert.ok(flowOne.instruments.length === IDS.length);
    assert.deepEqual(flowTurns.instruments, flowOne.instruments);
    assert.deepEqual(flowTurns.frame(IDS, NOW - 6 * HOUR, NOW), flowOne.frame(IDS, NOW - 6 * HOUR, NOW));
    assert.deepEqual(flowTurns.minutes(IDS, NOW - 7 * DAY, NOW), flowOne.minutes(IDS, NOW - 7 * DAY, NOW));
    assert.deepEqual(flowTurns.coverage(), flowOne.coverage());

    const fpOne = new FootprintRecorder(db, now), fpTurns = new FootprintRecorder(db, now, HOT_MS, true);
    open.push(fpOne, fpTurns);
    await inTurns(fpTurns.loading);
    for (const id of IDS) { assert.equal(fpTurns.step(id), fpOne.step(id)); assert.equal(fpTurns.lastMinute(id), fpOne.lastMinute(id)); }
    const bars = fpOne.queryMany(IDS, NOW - 7 * DAY, NOW, HOUR, 1, [], Infinity, false, true);
    assert.ok(bars.bars.length > 100);
    assert.deepEqual(fpTurns.queryMany(IDS, NOW - 7 * DAY, NOW, HOUR, 1, [], Infinity, false, true), bars);
    assert.deepEqual(fpTurns.profile(IDS, NOW - 2 * DAY, NOW, 1), fpOne.profile(IDS, NOW - 2 * DAY, NOW, 1));
    assert.deepEqual(fpTurns.sizes(IDS, [60, 24 * 60]), fpOne.sizes(IDS, [60, 24 * 60]));

    const covOne = new TradeCoverage(db, now), covTurns = new TradeCoverage(db, now, true);
    open.push(covOne, covTurns);
    await inTurns(covTurns.loading);
    assert.ok(IDS.every(id => covOne.spans(id).length > 0));
    // The stretches come by their ends; the reading's last step puts them in the order of their starts, as the record keeps them.
    const sorted = (list: { from: number }[]) => list.every((span, i) => i === 0 || list[i - 1]!.from <= span.from);
    assert.ok(IDS.every(id => sorted(covTurns.spans(id))), 'the stretches by their starts once the reading is done');
    for (const id of IDS) {
      assert.deepEqual(covTurns.spans(id), covOne.spans(id));
      assert.deepEqual(covTurns.gaps(id, NOW - 7 * DAY, NOW), covOne.gaps(id, NOW - 7 * DAY, NOW));
    }

    const printsOne = new PrintStream(db, now), printsTurns = new PrintStream(db, now, true);
    open.push(printsOne, printsTurns);
    await inTurns(printsTurns.loading);
    const sums = printsOne.printSums(IDS, NOW - 7 * DAY, NOW, 100_000, HOUR);
    assert.ok(sums && sums.rows.length > 0);
    assert.deepEqual(printsTurns.printSums(IDS, NOW - 7 * DAY, NOW, 100_000, HOUR), sums);
  } finally {
    for (const item of open) item.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stopServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
const reply = async (url: string, init?: RequestInit): Promise<{ status: number; body: string; retry: string | null }> => {
  const response = await fetch(url, init);
  return { status: response.status, body: await response.text(), retry: response.headers.get('retry-after') };
};
const STILL_READING = JSON.stringify({ error: 'the server is still reading its recordings' });

test('the start gate answers ready and the page at once, holds what the data plane answers until the recordings are read, then answers it in order', async () => {
  const server = http.createServer((req, res) => { res.end(`legacy ${new URL(req.url ?? '/', 'http://localhost').pathname}`); });
  const gate = new StartGate(server, { holdMs: 10_000, maxHeld: 3 });
  const base = await listen(server);
  try {
    assert.deepEqual(await reply(`${base}/index.html`), { status: 200, body: 'legacy /index.html', retry: null }, 'the page itself at once');
    assert.equal((await reply(`${base}/api/state`)).body, 'legacy /api/state', 'and the legacy routes');
    const ready = await reply(`${base}/api/v2/ready`);
    assert.deepEqual([ready.status, JSON.parse(ready.body)], [200, { ready: false }]);
    // Held one after another, so they come in a known order; one the page gives up on is let go.
    const held = [reply(`${base}/api/v2/a`)];
    await until(() => gate.waiting === 1, 'the first request held');
    const giveUp = new AbortController();
    const given = fetch(`${base}/api/v2/given-up`, { signal: giveUp.signal }).then(() => 'answered', () => 'given up');
    await until(() => gate.waiting === 2, 'the second request held');
    giveUp.abort();
    assert.equal(await given, 'given up');
    await until(() => gate.waiting === 1, 'the request given up let go');
    held.push(reply(`${base}/api/v2/b`));
    await until(() => gate.waiting === 2, 'the third request held');
    held.push(reply(`${base}/api/v2/c?x=1`));
    await until(() => gate.waiting === 3, 'the fourth request held');
    assert.deepEqual(await reply(`${base}/api/v2/d`), { status: 503, body: STILL_READING, retry: '5' }, 'one past the most held: answered at once');
    const order: string[] = [];
    gate.ready({
      handle: (req, res) => { const where = new URL(req.url ?? '/', base).pathname; if (!where.startsWith('/api/v2/')) return false; order.push(where); res.end(`v2 ${where}`); return true; },
      upgrade: (_req, socket) => { socket.destroy(); },
    });
    assert.equal(gate.waiting, 0);
    assert.deepEqual((await Promise.all(held)).map(answer => answer.body), ['v2 /api/v2/a', 'v2 /api/v2/b', 'v2 /api/v2/c']);
    assert.deepEqual(order, ['/api/v2/a', '/api/v2/b', '/api/v2/c'], 'in the order they came, and the one given up on not at all');
    assert.equal((await reply(`${base}/api/v2/ready`)).body, 'v2 /api/v2/ready', 'once read, the data plane answers everything of its own');
    assert.equal((await reply(`${base}/other`)).body, 'legacy /other', 'and leaves the rest to the legacy routes');
  } finally {
    gate.close();
    await stopServer(server);
  }
});

test('a request held past its time is answered 503, and once the start fails every one is, while ready and the page still answer', async () => {
  const server = http.createServer((_req, res) => { res.end('legacy'); });
  const gate = new StartGate(server, { holdMs: 150 });
  const base = await listen(server);
  try {
    assert.deepEqual(await reply(`${base}/api/v2/slow`), { status: 503, body: STILL_READING, retry: '5' });
    assert.equal(gate.waiting, 0);
    const held = reply(`${base}/api/v2/held`);
    await until(() => gate.waiting === 1, 'a request held');
    gate.fail('the recordings could not be read');
    const failed = JSON.stringify({ error: 'the recordings could not be read' });
    assert.deepEqual(await held, { status: 503, body: failed, retry: '5' });
    assert.deepEqual(await reply(`${base}/api/v2/after`), { status: 503, body: failed, retry: '5' }, 'and one that comes after, at once');
    assert.deepEqual(JSON.parse((await reply(`${base}/api/v2/ready`)).body), { ready: false });
    assert.equal((await reply(`${base}/index.html`)).body, 'legacy');
  } finally {
    gate.close();
    await stopServer(server);
  }
});

test('a WebSocket handshake waits for the recordings, one past the most held is refused, and one dropped while it waits harms nothing', async () => {
  const server = http.createServer((_req, res) => { res.end('legacy'); });
  const gate = new StartGate(server, { maxSockets: 2 });
  const base = await listen(server), port = (server.address() as AddressInfo).port, socketUrl = `${base.replace('http', 'ws')}/api/v2/ws`;
  const wss = new WebSocketServer({ noServer: true });
  const clients: WebSocket[] = [];
  try {
    const first = new WebSocket(socketUrl);
    clients.push(first);
    const greeted = new Promise<string>((resolve, reject) => { first.once('message', data => resolve(String(data))); first.once('error', reject); });
    await until(() => gate.waiting === 1, 'the first handshake held');
    // A connection reset while its handshake waits: its error reaches no one, and it is let go.
    const raw = net.connect(port, '127.0.0.1');
    raw.on('error', () => {});
    raw.write(`GET /api/v2/ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    await until(() => gate.waiting === 2, 'the second handshake held');
    raw.resetAndDestroy();
    await until(() => gate.waiting === 1, 'the reset one let go');
    const second = new WebSocket(socketUrl);
    clients.push(second);
    second.on('error', () => {});
    await until(() => gate.waiting === 2, 'the third handshake held');
    const third = new WebSocket(socketUrl);
    clients.push(third);
    third.on('error', () => {});
    const refused = await new Promise<number>(resolve => third.once('unexpected-response', (_req, res) => resolve((res as { statusCode?: number }).statusCode ?? 0)));
    assert.equal(refused, 503, 'one past the most held is refused at once');
    gate.ready({ handle: () => false, upgrade: (req, socket, head) => { wss.handleUpgrade(req, socket, head, client => client.send('hello')); } });
    assert.equal(await greeted, 'hello', 'the held handshake is handed over once the recordings are read');
    assert.equal(await new Promise<string>(resolve => second.once('message', data => resolve(String(data)))), 'hello');
  } finally {
    for (const client of clients) client.terminate();
    await new Promise(resolve => wss.close(resolve));
    gate.close();
    await stopServer(server);
  }
});

const localServer = () => createLocalServer({ history: new HistoryStore({ filePath: ':memory:' }), quota: new QuotaLedger({ filePath: ':memory:' }), persistFixture: false });

test('a server reading its recordings in turns answers what it holds once they are read, and says so', async () => {
  const { dir } = fixture();
  const app = localServer();
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  let v2: Awaited<ReturnType<typeof installV2Async>> | null = null;
  try {
    const starting = installV2Async(app, { dataDir: dir, persist: true, liveMs: 20, heartbeatMs: 500 });
    // Asked while the recordings may still be read: answered, whenever that is.
    const early = reply(`${base}/api/v2/coverage?inst=${encodeURIComponent(IDS[0]!)}&metric=trades&from=${NOW - DAY}&to=${NOW}`);
    v2 = await starting;
    assert.equal((await early).status, 200);
    assert.deepEqual(JSON.parse((await reply(`${base}/api/v2/ready`)).body), { ready: true });
    assert.ok(v2.footprint.instruments.length === IDS.length, 'the footprint read');
    assert.ok(v2.flow.instruments.length === IDS.length, 'the flow read');
    assert.equal(v2.recorder.columns.size, IDS.length + 1, 'the depth read');
  } finally {
    v2?.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a start stopped while it reads its recordings rejects, refuses the data plane and closes every store', async () => {
  const { dir, db } = fixture();
  const app = localServer();
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  // Stopped at the third turn, whatever this machine's speed: every store is asked at least once, so the reading is under way then.
  const stop = new DOMException('the server is stopping', 'AbortError');
  let turns = 0;
  const signal = { get aborted() { return turns >= 3; }, reason: stop, throwIfAborted() { if (++turns >= 3) throw stop; } } as unknown as AbortSignal;
  try {
    await assert.rejects(installV2Async(app, { dataDir: dir, persist: true }, signal), (error: unknown) => error === stop);
    assert.equal((await reply(`${base}/api/v2/state`)).status, 503);
    assert.equal(fs.existsSync(`${db}-wal`), false, 'no connection left open (SQLite removes the log as the last one closes)');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A raw request on its own connection: its status line, as soon as it comes, or '' where none came within `waitMs` (an upgrade no listener takes). */
function rawStatus(port: number, head: string, waitMs = 2_000): Promise<string> {
  return new Promise(resolve => {
    let out = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`${head}\r\nHost: 127.0.0.1:${port}\r\n\r\n`));
    const done = (): void => { clearTimeout(timer); socket.destroy(); resolve(out.split('\r\n')[0] ?? ''); };
    const timer = setTimeout(done, waitMs);
    socket.on('data', chunk => { out += String(chunk); if (out.includes('\r\n')) done(); });
    socket.on('close', done);
    socket.on('error', done);
  });
}
const NO_URL = ['GET // HTTP/1.1', 'GET /// HTTP/1.1', 'GET //a:b@ HTTP/1.1'];
const NO_URL_SOCKET = 'GET // HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==';

test('a request whose target is no URL is answered and the server goes on, while the recordings are read and after', async () => {
  // The gate alone, before the recordings are read: the legacy routes answer it.
  const server = http.createServer((req, res) => { res.end(`legacy ${req.url}`); });
  const gate = new StartGate(server, { holdMs: 10_000 });
  // A handshake no listener takes stays open on the server's side (as it always did), so the test closes what it opened.
  const opened = new Set<net.Socket>();
  server.on('connection', socket => opened.add(socket));
  await listen(server);
  const gatePort = (server.address() as AddressInfo).port;
  try {
    for (const head of NO_URL) assert.equal(await rawStatus(gatePort, head), 'HTTP/1.1 200 OK', `${head} while the recordings are read`);
    assert.equal(await rawStatus(gatePort, NO_URL_SOCKET, 300), '', 'a handshake that is no URL is no one else\'s, and harms nothing');
    assert.equal((await reply(`http://127.0.0.1:${gatePort}/api/v2/ready`)).status, 200);
  } finally {
    gate.close();
    for (const socket of opened) socket.destroy();
    await stopServer(server);
  }
  // A server whose recordings are read, either way it reads them.
  for (const start of ['in turns', 'in one go'] as const) {
    const { dir } = fixture();
    const app = localServer();
    const appOpened = new Set<net.Socket>();
    app.server.on('connection', socket => appOpened.add(socket));
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as AddressInfo).port;
    const v2 = start === 'in turns' ? await installV2Async(app, { dataDir: dir, persist: false }) : installV2(app, { dataDir: dir, persist: false });
    try {
      for (const head of NO_URL) assert.match(await rawStatus(port, head), /^HTTP\/1\.1 \d{3} /, `${head}, read ${start}`);
      assert.equal(await rawStatus(port, NO_URL_SOCKET, 300), '', `a handshake that is no URL, read ${start}`);
      assert.deepEqual(JSON.parse((await reply(`http://127.0.0.1:${port}/api/v2/ready`)).body), { ready: true }, `still answering, read ${start}`);
    } finally {
      v2.close();
      for (const socket of appOpened) socket.destroy();
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
