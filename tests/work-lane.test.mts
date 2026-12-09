import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { WorkLane, type Turn } from '../src/server/v2/work-lane.mts';
import type { SlowLog } from '../src/server/v2/slow-log.mts';

// The lane's timers do not hold the process open (in the server its listening socket does), so this file holds it open while its tests
// wait on them.
const alive = setInterval(() => {}, 1_000);
after(() => clearInterval(alive));
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
/** Holds the thread for `ms`, as a turn of real work does. */
function spin(ms: number): void { const end = performance.now() + ms; while (performance.now() < end) { /* work */ } }
async function until(check: () => boolean, what: string, ms = 5_000): Promise<void> {
  const end = performance.now() + ms;
  while (!check()) { if (performance.now() > end) assert.fail(`timed out waiting for ${what}`); await sleep(5); }
}
/** A log that keeps every slice it is told of, whatever its length, and every note. */
function recordingLog(): SlowLog & { slices: { what: string; ms: number }[]; notes: { what: string; extra: Record<string, unknown> }[] } {
  const slices: { what: string; ms: number }[] = [], notes: { what: string; extra: Record<string, unknown> }[] = [];
  return { on: true, slices, notes, slice(what, t0) { slices.push({ what, ms: performance.now() - t0 }); }, note(what, extra = {}) { notes.push({ what, extra }); }, close() {} };
}

test('jobs run one after another, each to its end before the next begins, and a job that throws does not stop the ones after it', async () => {
  const log = recordingLog();
  const lane = new WorkLane({ quietMs: 0, parkMs: 0, log });
  const events: string[] = [];
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    await lane.run([
      ['a', async turn => { events.push('a1'); await turn(); events.push('a2'); await turn(); events.push('a3'); }],
      ['bad', () => { events.push('bad'); throw new Error('planted'); }],
      ['b', async turn => { events.push('b1'); await turn(5); events.push('b2'); }],
      ['c', () => { events.push('c'); }],
    ]);
  } finally { console.error = original; }
  assert.deepEqual(events, ['a1', 'a2', 'a3', 'bad', 'b1', 'b2', 'c']);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]![0]), /server job bad/);
  // Each job's end is noted with its turns, a failed one marked.
  assert.deepEqual(log.notes.map(n => [n.what, n.extra.turns, n.extra.failed ?? false]), [['job a done', 3, false], ['job bad done', 1, true], ['job b done', 2, false], ['job c done', 1, false]]);
  assert.ok(Number(log.notes[2]!.extra.ms) >= 5, 'a job\'s time counts its rests');
  lane.close();
});

test('a turn waits while requests keep the server busy and is given once they have been quiet for quietMs', async () => {
  const quietMs = 60;
  const lane = new WorkLane({ quietMs, parkMs: 60_000, log: recordingLog() });
  let lastBusy = performance.now();
  lane.busy();
  const busy = setInterval(() => { lastBusy = performance.now(); lane.busy(); }, 10);
  const stop = setTimeout(() => clearInterval(busy), 200);
  let began = -1;
  const ran = lane.run([['a', () => { began = performance.now(); }]]);
  await ran;
  clearInterval(busy); clearTimeout(stop);
  assert.ok(began >= 0, 'the job ran');
  // Never while busy: the lane looks at the clock itself before it gives a turn.
  assert.ok(began - lastBusy >= quietMs, `given ${(began - lastBusy).toFixed(1)} ms after the last request's work`);
  assert.ok(began - lastBusy < quietMs + 500, `given ${(began - lastBusy).toFixed(1)} ms after the last request's work, far later than quietMs`);
  lane.close();
});

test('a job waiting under requests that never stop still gets its turn after parkMs', async () => {
  const parkMs = 200;
  const lane = new WorkLane({ quietMs: 80, parkMs, log: recordingLog() });
  lane.busy();
  const busy = setInterval(() => lane.busy(), 10);
  try {
    const asked = performance.now();
    const turns: number[] = [];
    await lane.run([['a', async turn => {
      turns.push(performance.now());
      const again = performance.now();
      await turn();
      turns.push(performance.now() - again);
    }]]);
    assert.equal(turns.length, 2);
    assert.ok(turns[0]! - asked >= parkMs, `the first turn came ${(turns[0]! - asked).toFixed(1)} ms after it was asked for`);
    assert.ok(turns[0]! - asked < parkMs + 500);
    assert.ok(turns[1]! >= parkMs, `the next turn came ${turns[1]!.toFixed(1)} ms after it was asked for`);
  } finally { clearInterval(busy); lane.close(); }
});

test('a turn asked for with restMs comes no sooner, even when the server is quiet; without it turns follow at once', async () => {
  const lane = new WorkLane({ quietMs: 50, parkMs: 1_000, log: recordingLog() });
  const gaps: number[] = [];
  let quick = -1;
  await lane.run([['a', async turn => {
    let t = performance.now();
    await turn(120); gaps.push(performance.now() - t);
    t = performance.now();
    await turn(30); gaps.push(performance.now() - t);
    t = performance.now();
    for (let i = 0; i < 50; i++) await turn();
    quick = performance.now() - t;
  }]]);
  assert.ok(gaps[0]! >= 120, `rested ${gaps[0]!.toFixed(1)} ms`);
  assert.ok(gaps[1]! >= 30, `rested ${gaps[1]!.toFixed(1)} ms`);
  // Quiet, fifty turns are fifty passes of the loop, not fifty timers.
  assert.ok(quick < 1_000, `fifty quiet turns took ${quick.toFixed(1)} ms`);
  lane.close();
});

test('never two turns in one pass of the event loop: what was queued before a turn was asked for runs before it is given', async () => {
  const lane = new WorkLane({ quietMs: 0, parkMs: 0, log: recordingLog() });
  const order: string[] = [];
  await lane.run([['a', async turn => {
    for (let i = 0; i < 5; i++) {
      setImmediate(() => order.push(`other ${i}`));
      await turn();
      order.push(`turn ${i}`);
    }
  }]]);
  assert.deepEqual(order, [0, 1, 2, 3, 4].flatMap(i => [`other ${i}`, `turn ${i}`]));
  lane.close();
});

test('close() gives no more turns: a job waiting for one stops there and the jobs after it never run', async () => {
  const log = recordingLog();
  const lane = new WorkLane({ quietMs: 0, parkMs: 0, log });
  const events: string[] = [];
  let finished = false;
  void lane.run([
    ['a', async turn => { events.push('a1'); await turn(60_000); events.push('a2'); }],
    ['b', () => { events.push('b'); }],
  ]).then(() => { finished = true; });
  await until(() => events.length === 1, 'the first turn');
  lane.close();
  await sleep(100);
  assert.deepEqual(events, ['a1']);
  assert.equal(finished, false);

  // Closed before any job asked: nothing runs at all.
  const closed = new WorkLane({ quietMs: 0, parkMs: 0, log: recordingLog() });
  closed.close();
  let ran = false;
  void closed.run([['a', () => { ran = true; }]]);
  await sleep(50);
  assert.equal(ran, false);

  // Closed while busy requests hold the first turn back: its timer is let go with it.
  const held = new WorkLane({ quietMs: 50, parkMs: 60_000, log: recordingLog() });
  held.busy();
  const busy = setInterval(() => held.busy(), 10);
  let heldRan = false;
  void held.run([['a', () => { heldRan = true; }]]);
  await sleep(80);
  held.close();
  clearInterval(busy);
  await sleep(120);
  assert.equal(heldRan, false);
});

test('each turn is timed under its job\'s name, from when it was given to when the job asked for the next or ended', async () => {
  const log = recordingLog();
  const lane = new WorkLane({ quietMs: 0, parkMs: 0, log });
  await lane.run([
    ['fill', async (turn: Turn) => { spin(25); await turn(); spin(5); await turn(); }],
    ['warm', () => { spin(15); }],
  ]);
  assert.deepEqual(log.slices.map(s => s.what), ['job fill', 'job fill', 'job fill', 'job warm']);
  assert.ok(log.slices[0]!.ms >= 25, `the first turn was timed at ${log.slices[0]!.ms.toFixed(1)} ms`);
  assert.ok(log.slices[1]!.ms >= 5);
  assert.ok(log.slices[3]!.ms >= 15);
  // The rest between turns is not counted in a turn.
  const restedLog = recordingLog();
  const rested = new WorkLane({ quietMs: 0, parkMs: 0, log: restedLog });
  await rested.run([['rest', async turn => { await turn(100); }]]);
  assert.deepEqual(restedLog.slices.map(s => s.what), ['job rest', 'job rest']);
  assert.ok(restedLog.slices.every(s => s.ms < 80), `turns timed at ${restedLog.slices.map(s => s.ms.toFixed(1)).join(', ')} ms`);
  rested.close(); lane.close();
});
