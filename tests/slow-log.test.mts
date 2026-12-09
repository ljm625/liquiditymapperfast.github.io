import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { commit, openSlowLog } from '../src/server/v2/slow-log.mts';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
function spin(ms: number): void { const end = performance.now() + ms; while (performance.now() < end) { /* work */ } }
const tempFile = (name: string): string => path.join(os.tmpdir(), `hlm-slow-log-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}-${name}.jsonl`);
type Line = Record<string, unknown> & { what: string; at: number; t: number };
const linesOf = (file: string): Line[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter(Boolean).map(line => JSON.parse(line) as Line);
/** The file's lines once `check` holds of them: the log writes off the loop, a batch at a time. */
async function linesWhen(file: string, check: (lines: Line[]) => boolean, what: string): Promise<Line[]> {
  const end = performance.now() + 5_000;
  for (;;) {
    const lines = linesOf(file);
    if (check(lines)) return lines;
    if (performance.now() > end) assert.fail(`timed out waiting for ${what}: ${JSON.stringify(lines)}`);
    await sleep(10);
  }
}

test('without a file the log writes nothing and costs nothing', () => {
  const log = openSlowLog(undefined);
  assert.equal(log.on, false);
  log.slice('x', performance.now() - 1_000);
  log.note('y');
  log.close();
  assert.equal(openSlowLog('').on, false);
});

test('slices of the threshold or more are written with their name, length and details, shorter ones are not; notes always are', async () => {
  const file = tempFile('slices');
  try {
    const log = openSlowLog(file, { sliceMs: 30, gcMs: 1e9, beatMs: 1e9 });
    assert.equal(log.on, true);
    log.slice('quick', performance.now());
    const t0 = performance.now();
    spin(40);
    log.slice('columns query', t0, { inst: 'binance:BTCUSDT', bins: 12 });
    log.note('ready', { parts: 2 });
    const lines = await linesWhen(file, ls => ls.some(l => l.what === 'ready'), 'the note');
    assert.deepEqual(lines.map(l => l.what), ['start', 'columns query', 'ready']);
    const [start, slice, note] = lines as [Line, Line, Line];
    assert.equal(start.pid, process.pid);
    assert.equal(start.node, process.version);
    assert.ok(Number(start.heapLimitMB) > 0);
    assert.equal(start.sliceMs, 30);
    assert.ok(Number(slice.ms) >= 40, `timed at ${String(slice.ms)} ms`);
    assert.equal(slice.inst, 'binance:BTCUSDT');
    assert.equal(slice.bins, 12);
    // Every line is on one clock (performance.now) and the wall clock beside it.
    assert.ok(Math.abs(slice.t - t0) < 1);
    assert.ok(Math.abs(slice.at - (performance.timeOrigin + t0)) < 2);
    assert.ok(note.t >= slice.t);
    assert.equal(note.parts, 2);
    log.close();
    log.note('after close');
    await sleep(50);
    assert.ok(!linesOf(file).some(l => l.what === 'after close'), 'nothing is written once closed');
  } finally { fs.rmSync(file, { force: true }); }
});

test('the beat line carries the heap and the worst delay of the loop since the beat before', async () => {
  const file = tempFile('beat');
  try {
    const log = openSlowLog(file, { gcMs: 1e9, beatMs: 60 });
    // A stall a beat line must see, wherever it falls against the lines (one that ends just before a line is in the next).
    setTimeout(() => spin(80), 40);
    const lines = await linesWhen(file, ls => ls.filter(l => l.what === 'beat').length >= 4, 'four beats');
    log.close();
    const beats = lines.filter(l => l.what === 'beat');
    for (const beat of beats) {
      for (const key of ['heapMB', 'heapTotalMB', 'externalMB', 'arrayBuffersMB', 'rssMB', 'ticks']) assert.ok(Number(beat[key]) >= 0, key);
    }
    assert.ok(beats.some(b => Number(b.lagMaxMs) >= 60), `the stall shows in a beat: ${beats.map(b => String(b.lagMaxMs)).join(', ')}`);
  } finally { fs.rmSync(file, { force: true }); }
});

test('collections from gcMs up are written with their kind and the heap after them', async () => {
  const file = tempFile('gc');
  try {
    const log = openSlowLog(file, { gcMs: 0, beatMs: 1e9 });
    let kept = 0;
    for (let round = 0; round < 20; round++) kept += Array.from({ length: 200_000 }, (_, i) => ({ i })).length;
    assert.equal(kept, 4_000_000);
    const lines = await linesWhen(file, ls => ls.some(l => l.what === 'gc'), 'a collection');
    log.close();
    const gc = lines.find(l => l.what === 'gc')!;
    assert.ok(['minor', 'major', 'incremental', 'weak'].includes(String(gc.kind)), `kind ${String(gc.kind)}`);
    assert.ok(Number(gc.ms) >= 0);
    assert.ok(Number(gc.heapMB) > 0);
  } finally { fs.rmSync(file, { force: true }); }
});

test('lines past the queue are dropped and counted on the next line written, and what waits at close is written then', async () => {
  const file = tempFile('queue');
  try {
    const log = openSlowLog(file, { gcMs: 1e9, beatMs: 1e9, queue: 3 });
    // The start line is being written; three notes wait behind it and seven more find the queue full.
    for (let i = 1; i <= 10; i++) log.note(`note ${i}`);
    await linesWhen(file, ls => ls.length === 4, 'the start line and three notes');
    log.note('later');
    const lines = await linesWhen(file, ls => ls.some(l => l.what === 'later'), 'the later note');
    assert.deepEqual(lines.map(l => l.what), ['start', 'note 1', 'note 2', 'note 3', 'later']);
    assert.equal(lines[4]!.droppedBefore, 7);
    // At close, the lines still waiting are written before it returns (one batch may still be on its way).
    for (let i = 1; i <= 3; i++) log.note(`last ${i}`);
    log.close();
    const closed = await linesWhen(file, ls => ls.filter(l => String(l.what).startsWith('last')).length === 3, 'the last notes');
    assert.equal(closed.length, 8);
  } finally { fs.rmSync(file, { force: true }); }
});

test('a file stops growing at maxBytes, counted from what it held when opened, with a last line saying so', async () => {
  const file = tempFile('cap');
  try {
    fs.writeFileSync(file, `${'x'.repeat(99)}\n`);
    const log = openSlowLog(file, { gcMs: 1e9, beatMs: 1e9, maxBytes: 800 });
    for (let i = 0; i < 50; i++) log.note(`note ${i}`, { pad: 'y'.repeat(20) });
    const end = performance.now() + 5_000;
    while (!fs.readFileSync(file, 'utf8').includes('"capped"')) { if (performance.now() > end) assert.fail('never capped'); await sleep(10); }
    log.note('after the cap');
    log.close();
    await sleep(50);
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n').filter(Boolean).slice(1).map(line => JSON.parse(line) as Line);
    assert.equal(lines[0]!.what, 'start');
    assert.equal(lines.at(-1)!.what, 'capped');
    assert.equal(lines.at(-1)!.maxBytes, 800);
    assert.ok(lines.length > 3 && lines.length < 50, `${lines.length} lines`);
    // Every line but the last fits under the cap; the last is short.
    assert.ok(text.length - (JSON.stringify(lines.at(-1)).length + 1) <= 800, `${text.length} bytes`);
    assert.ok(!text.includes('after the cap'));
  } finally { fs.rmSync(file, { force: true }); }
});

test('commit() commits the transaction it is given', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (x INTEGER); BEGIN; INSERT INTO t VALUES (1);');
  commit(db, 'test');
  assert.throws(() => db.exec('COMMIT'), /no transaction is active/);
  assert.deepEqual(db.prepare('SELECT x FROM t').all().map(row => (row as { x: number }).x), [1]);
  db.close();
});
