import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_BUDGET_MS, MAX_WAIT, PaneFrames, type PaneJob } from '../src/app/panes/pane-frames.ts';

/**
 * Turns on a fake clock: `frame(used)` runs what was scheduled as a frame that began `used` ms before the turn (the page's other animations
 * before it), each job taking its `cost` of the clock; errors are collected, not thrown.
 */
function turns(budget = FRAME_BUDGET_MS) {
  let clock = 1000, scheduled: ((time?: number) => void) | null = null, count = 0;
  const log: string[] = [], errors: unknown[] = [];
  const frames = new PaneFrames(budget, () => clock, run => { scheduled = run; return ++count; }, error => { errors.push(error); });
  const job = (name: string, cost: number | (() => number), first = (): boolean => false, lead = false): PaneJob =>
    ({ run: () => { log.push(name); clock += typeof cost === 'number' ? cost : cost(); }, first, lead });
  const frame = (used = 0): string[] => { const run = scheduled; scheduled = null; log.length = 0; clock += 20; const time = clock; clock += used; run?.(time); return [...log]; };
  return { frames, job, frame, pending: () => scheduled !== null, errors };
}

test('the panes draw in turns: what does not fit the frame waits for the next, keeping its place (2026-12-04)', () => {
  const { frames, job, frame, pending } = turns(10);
  // The nine-pane page's costs (ms a drawing, 8787, 2026-12-04). Nothing is known of them yet: each is expected to cost nothing.
  const panes = ['oi', 'sizes', 'delta', 'depth', 'bars', 'ls', 'lt', 'funding'].map((n, i) => job(n, [4.5, 4, 3.4, 2.8, 2.6, 1.6, 1.4, 1.2][i]!));
  for (const p of panes) frames.request(p);
  // 4.5 + 4 + 3.4 = 11.9: the fourth waits (a pane starts only where it is expected to end within the budget).
  assert.deepEqual(frame(), ['oi', 'sizes', 'delta']);
  // The map draws again meanwhile and asks every pane again: those still waiting keep their place ahead of those drawn.
  for (const p of panes) frames.request(p);
  assert.deepEqual(frame(), ['depth', 'bars', 'ls', 'lt', 'funding'], 'oi is known to cost 4.5 now: 9.6 + 4.5 does not fit');
  assert.deepEqual(frame(), ['oi', 'sizes']);
  assert.deepEqual(frame(), ['delta']);
  assert.deepEqual(frame(), []);
  assert.equal(pending(), false, 'nothing waiting, no frame asked for');
  assert.equal(frames.busy(), false);
});

test('the frame is counted from its start: what the page drew before the turn leaves less room, and a fresh frame always draws one', () => {
  const { frames, job, frame } = turns(10);
  const a = job('a', 3), b = job('b', 3), slow = job('slow', 30);
  frames.request(a); frames.request(b); frame();
  frames.request(a); frames.request(b);
  assert.deepEqual(frame(5), ['a'], 'five ms used before the turn: 5 + 3 fits, 8 + 3 does not');
  assert.deepEqual(frame(8), [], 'eight used: a frame that is not fresh draws nothing that does not fit');
  assert.deepEqual(frame(), ['b']);
  frames.request(slow); frame();
  frames.request(slow); frames.request(a);
  assert.deepEqual(frame(), ['slow'], 'known to take 30 ms, it still draws in a fresh frame of its own');
  assert.deepEqual(frame(), ['a']);
});

test('a map that draws every frame and leaves no room: the book still draws once it has waited MAX_WAIT frames', () => {
  const { frames, job, frame } = turns(10);
  let again = true;
  const book = job('book', 9);
  // A map that asks again as it draws (a pan) and takes 12 ms of every frame.
  const map: PaneJob = job('map', () => { if (again) frames.request(map); return 12; }, () => false, true);
  frames.request(book); frame(); // its cost is known: 9 ms
  frames.request(map); frames.request(book);
  const seen = Array.from({ length: MAX_WAIT + 1 }, () => frame());
  assert.deepEqual(seen.slice(0, MAX_WAIT), Array.from({ length: MAX_WAIT }, () => ['map']), 'the map first, alone, while the book is not overdue');
  assert.deepEqual(seen[MAX_WAIT], ['map', 'book'], 'past MAX_WAIT frames, the book draws whatever the frame holds');
  again = false;
});

test('a map that takes most of the frame puts the book off to the next, where it draws first', () => {
  const { frames, job, frame } = turns(10);
  const book = job('book', 9), map = job('map', 9, () => false, true);
  frames.request(book); frame();
  frames.request(book); frames.request(map);
  assert.deepEqual(frame(), ['map'], 'map first whatever asked first, and 9 + 9 does not fit');
  assert.deepEqual(frame(), ['book']);
});

test('the hand\'s pane draws first, and urgent ones draw whatever the budget', () => {
  const { frames, job, frame } = turns(10);
  let over = false;
  const a = job('a', 6), b = job('b', 6), pointed = job('pointed', 6, () => over), c = job('c', 6);
  frames.request(a); frames.request(b); frames.request(pointed); frames.request(c);
  over = true;
  assert.deepEqual(frame(), ['pointed', 'a'], 'the hand\'s pane, then the first that asked (its cost unknown), then the budget is used');
  frames.request(a, true); frames.request(pointed);
  // `b` and `c` waited longer, but `a` is urgent (the map was panned) and `pointed` is under the hand: both draw, then the budget stops `b`.
  assert.deepEqual(frame(), ['pointed', 'a']);
  assert.deepEqual(frame(), ['b', 'c'], 'the cost of c is not known yet: it is expected to fit');
  frames.request(a, true); frames.request(b, true); frames.request(c, true);
  assert.deepEqual(frame(), ['a', 'b', 'c'], 'every urgent pane draws in one frame (a pan: they move with the map)');
});

test('a drawing that asks again while it draws is drawn at the next frame; cancel forgets a request', () => {
  const { frames, job, frame, pending } = turns(10);
  const again: PaneJob = { run: () => { frames.request(again); }, first: () => false };
  const gone = job('gone', 1);
  frames.request(again); frames.request(gone);
  frames.cancel(gone);
  assert.equal(frames.waiting(gone), false);
  frame();
  assert.equal(frames.waiting(again), true, 'asked again from inside its drawing');
  assert.equal(pending(), true, 'and a frame is asked for it');
  assert.equal(frames.busy(), true);
});

test('one drawing that throws does not stop the others, and its error is still reported', () => {
  const { frames, job, frame, errors } = turns(10);
  const broken: PaneJob = { run: () => { throw new Error('broken pane'); }, first: () => false };
  const after = job('after', 1);
  frames.request(broken); frames.request(after);
  assert.deepEqual(frame(), ['after']);
  assert.deepEqual(errors.map(e => (e as Error).message), ['broken pane']);
});
