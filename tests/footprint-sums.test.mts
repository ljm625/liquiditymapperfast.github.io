import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FootprintRecorder, SqliteFootprintStore, decodeSum } from '../src/server/v2/footprint.mts';
import { RETENTION_MS } from '../src/server/v2/recorder.mts';
import { SIZE_EDGES, parseStats, statsText, storedSum, type FootprintMinuteRow, type StoredBin } from '../src/shared/footprint.ts';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const IDS = ['binance:BTCUSDT', 'bybit:BTCUSDT', 'okx:BTC-USDT-SWAP'];
const SINCE = NOW - RETENTION_MS;

/** A seeded generator, so a failure can be read again. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296; };
}
/** Minutes as the recorder writes them: rows of three numbers, or of five in a minute that counts orders; statistics or none; two steps. */
function minutes(from: number, to: number, rnd: () => number): FootprintMinuteRow[] {
  const out: FootprintMinuteRow[] = [];
  const bucket = (): number[] => SIZE_EDGES.map(() => Math.round(rnd() * 1e6));
  for (const inst of IDS) for (let t = from; t < to; t += 10 * MIN) {
    const counted = rnd() < 0.5, base = 90_000 + Math.floor(rnd() * 400);
    const bins: StoredBin[] = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i): StoredBin => counted ? [base + i, rnd() * 1e5, rnd() * 1e5, Math.floor(rnd() * 9), Math.floor(rnd() * 9)] : [base + i, rnd() * 1e5, rnd() * 1e5]);
    out.push({ inst, t, step: rnd() < 0.8 ? 1 : 5, bins, stats: rnd() < 0.7 ? { buyN: Math.floor(rnd() * 40), sellN: Math.floor(rnd() * 40), buy: bucket(), sell: bucket(), v: 2 } : null });
  }
  return out;
}
const scratch = (): { dir: string; db: string } => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'footprint-sums-')); return { dir, db: path.join(dir, 'depth-v2.sqlite') }; };
type Kept = { sum: Uint8Array; stats: string | null };
const keptOf = (raw: DatabaseSync, inst: string, t: number): Kept | undefined => raw.prepare('SELECT sum, stats FROM footprint_sums WHERE inst = ? AND t = ?').get(inst, t) as Kept | undefined;
/** What an old build writes: the row alone. */
const writeRow = (raw: DatabaseSync, row: { inst: string; t: number; step: number; rows: string; stats: string | null }): void => {
  raw.prepare('INSERT OR REPLACE INTO footprint_minutes (inst, t, step, rows, stats) VALUES (?, ?, ?, ?, ?)').run(row.inst, row.t, row.step, row.rows, row.stats);
};
const asStored = (row: FootprintMinuteRow) => ({ inst: row.inst, t: row.t, step: row.step, rows: JSON.stringify(row.bins), stats: row.stats ? statsText(row.stats) : null });

/** Two recorders hold the same when they answer every question alike: the sums, the statistics, the steps, and the rows read back. */
function assertSameRecorder(a: FootprintRecorder, b: FootprintRecorder): void {
  assert.deepEqual(a.instruments.sort(), b.instruments.sort());
  for (const id of IDS) { assert.equal(a.step(id), b.step(id)); assert.equal(a.lastMinute(id), b.lastMinute(id)); }
  const bars = a.queryMany(IDS, SINCE, NOW, HOUR, 1, [], Infinity, false, true);
  assert.ok(bars.bars.length > 24);
  assert.deepEqual(b.queryMany(IDS, SINCE, NOW, HOUR, 1, [], Infinity, false, true), bars);
  assert.deepEqual(b.sizes(IDS, [60, 24 * 60, 3 * 24 * 60]), a.sizes(IDS, [60, 24 * 60, 3 * 24 * 60]));
  assert.deepEqual(b.profile(IDS, NOW - 2 * DAY, NOW, 1), a.profile(IDS, NOW - 2 * DAY, NOW, 1));
  assert.deepEqual(b.query(IDS[0]!, NOW - 3 * DAY, NOW, HOUR, 1), a.query(IDS[0]!, NOW - 3 * DAY, NOW, HOUR, 1));
}

test('a minute saved keeps its sums beside its rows, and the start reads an older minute from them alone, holding what it held', () => {
  const { dir, db } = scratch(), rnd = random(1);
  const rows = minutes(NOW - 3 * DAY, NOW, rnd);
  const store = new SqliteFootprintStore(db), raw = new DatabaseSync(db);
  const now = () => NOW;
  const open: { close(): void }[] = [store];
  try {
    store.save(rows, SINCE);
    assert.equal((raw.prepare('SELECT count(*) AS n FROM footprint_sums').get() as { n: number }).n, rows.length);
    for (const row of rows) {
      const kept = keptOf(raw, row.inst, row.t)!;
      assert.deepEqual(decodeSum(kept.sum), storedSum(row), 'the sums the start works out from the row');
      assert.equal(kept.stats, row.stats ? statsText(row.stats) : null, 'and the statistics as the row has them');
    }
    const hotFrom = NOW - DAY;
    const loaded = [...store.load(SINCE, hotFrom)];
    assert.equal(loaded.length, rows.length);
    for (const row of loaded) {
      const saved = rows.find(r => r.inst === row.inst && r.t === row.t)!;
      assert.deepEqual(row.stats, parseStats(saved.stats ? statsText(saved.stats) : null));
      if (row.t < hotFrom) assert.deepEqual([row.bins, row.sum], [[], storedSum(saved)], 'an older minute: its sums, not its rows');
      else assert.deepEqual([row.bins, row.sum], [saved.bins, undefined], 'a minute held in memory: its rows');
    }
    assert.ok([...store.load(SINCE)].every(row => row.sum === undefined && row.bins.length > 0), 'asked for no sums, every minute comes with its rows');
    const withSums = new FootprintRecorder(db, now);
    open.push(withSums);
    raw.exec('DELETE FROM footprint_sums');
    const fromRows = new FootprintRecorder(db, now);
    open.push(fromRows);
    assertSameRecorder(withSums, fromRows);
  } finally {
    for (const item of open) item.close();
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a minute written again, by this build or by one from before, loses its kept sums until they are kept again', () => {
  const { dir, db } = scratch(), rnd = random(2);
  const [a, b] = minutes(NOW - 2 * DAY, NOW - 2 * DAY + 10 * MIN, rnd);
  const store = new SqliteFootprintStore(db), raw = new DatabaseSync(db);
  try {
    store.save([a!, b!], SINCE);
    writeRow(raw, { inst: a!.inst, t: a!.t, step: 1, rows: '[[1,2,3]]', stats: null });
    assert.equal(keptOf(raw, a!.inst, a!.t), undefined, 'written again by a build from before: its sums go');
    assert.ok(keptOf(raw, b!.inst, b!.t), 'and only its own');
    raw.prepare('UPDATE footprint_minutes SET stats = NULL WHERE inst = ? AND t = ?').run(b!.inst, b!.t);
    assert.equal(keptOf(raw, b!.inst, b!.t), undefined, 'changed in place: its sums go');
    const loaded = [...store.load(SINCE, Infinity)];
    // Both read from their rows, a last: written again, its row has a new row id.
    assert.deepEqual(loaded.map(row => [row.inst, row.bins, row.sum]), [[b!.inst, b!.bins, undefined], [a!.inst, [[1, 2, 3]], undefined]]);
    store.save([b!], SINCE);
    assert.deepEqual(decodeSum(keptOf(raw, b!.inst, b!.t)!.sum), storedSum(b!), 'saved again, kept again');
  } finally {
    store.close(); raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sums kept while a trigger was missing are not trusted: the store drops them all and puts the triggers back', () => {
  const { dir, db } = scratch(), rnd = random(3);
  const [row] = minutes(NOW - DAY, NOW - DAY + 10 * MIN, rnd);
  const raw = new DatabaseSync(db);
  let again: SqliteFootprintStore | null = null;
  try {
    const first = new SqliteFootprintStore(db);
    first.save([row!], SINCE);
    first.close();
    raw.exec('DROP TRIGGER footprint_sums_stale_insert');
    writeRow(raw, { inst: row!.inst, t: row!.t, step: row!.step, rows: '[[7,1,1]]', stats: null });
    assert.ok(keptOf(raw, row!.inst, row!.t), 'with no trigger the old sums stay, and are wrong');
    again = new SqliteFootprintStore(db);
    assert.equal((raw.prepare('SELECT count(*) AS n FROM footprint_sums').get() as { n: number }).n, 0);
    const triggers = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string }[]).map(t => t.name);
    assert.deepEqual(triggers, ['footprint_sums_stale_insert', 'footprint_sums_stale_update']);
    const [loaded] = [...again.load(SINCE, Infinity)];
    assert.deepEqual([loaded!.bins, loaded!.sum], [[[7, 1, 1]], undefined]);
  } finally {
    again?.close(); raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('filling the sums keeps those of every minute of the week that has none, a little at a time, and leaves the rest as they were', () => {
  const { dir, db } = scratch(), rnd = random(4);
  const rows = minutes(NOW - 8 * DAY, NOW, rnd);
  const store = new SqliteFootprintStore(db), raw = new DatabaseSync(db);
  const now = () => NOW;
  const open: { close(): void }[] = [store];
  try {
    // This build wrote the newest minute (its first save prunes the store, so it goes first); a build from before wrote the rest (rows alone,
    // some past the week) and a row that cannot be read.
    const fresh = rows[rows.length - 1]!;
    store.save([fresh], SINCE);
    const freshSum = keptOf(raw, fresh.inst, fresh.t)!.sum;
    raw.exec('BEGIN');
    for (const row of rows) if (row !== fresh) writeRow(raw, asStored(row));
    writeRow(raw, { inst: 'x:BTC', t: NOW - DAY, step: 1, rows: '[[1,2', stats: null });
    raw.exec('COMMIT');
    assert.ok(rows.some(row => row.t < SINCE));
    let turns = 0;
    while (store.fillSums(SINCE, 0)) turns++;
    assert.ok(turns > 10, 'a chunk of rows a turn');
    const week = rows.filter(row => row.t >= SINCE);
    for (const row of rows) {
      const kept = keptOf(raw, row.inst, row.t);
      if (row.t < SINCE) { assert.equal(kept, undefined, 'past the week: none'); continue; }
      assert.deepEqual(decodeSum(kept!.sum), storedSum(row));
      assert.equal(kept!.stats, row.stats ? statsText(row.stats) : null);
    }
    assert.deepEqual(keptOf(raw, fresh.inst, fresh.t)!.sum, freshSum, 'the one the save kept is left as it was');
    assert.equal(keptOf(raw, 'x:BTC', NOW - DAY), undefined, 'a row that cannot be read is left without');
    assert.equal(store.filled, week.length - 1);
    assert.equal(store.fillSums(SINCE, 10), false, 'nothing left');
    raw.prepare('DELETE FROM footprint_minutes WHERE inst = ?').run('x:BTC');
    const withSums = new FootprintRecorder(db, now);
    open.push(withSums);
    raw.exec('DELETE FROM footprint_sums');
    const fromRows = new FootprintRecorder(db, now);
    open.push(fromRows);
    assertSameRecorder(withSums, fromRows);
  } finally {
    for (const item of open) item.close();
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
