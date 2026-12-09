import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveClient, type ArchiveWorker } from '../src/app/archive/archive-client.ts';
import type { ArchiveIn, ArchiveOut } from '../src/app/archive/archive-protocol.ts';
import type { ColumnsFrame } from '../src/app/wire.ts';

const MIN = 60_000, T0 = Date.UTC(2026, 10, 5);
const info = { v: 1 as const, levels: [8, 16], packSpan: 32_768, through: T0, first: T0 - 30 * 86_400_000 };

/** The long history's worker, answering when told to. */
class Fake implements ArchiveWorker {
  said: ArchiveIn[] = [];
  moved: number[] = [];
  onmessage: ((event: MessageEvent<ArchiveOut>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: ArchiveIn, transfer: Transferable[] = []): void { this.said.push(message); this.moved.push(transfer.length); }
  say(message: ArchiveOut): void { this.onmessage!({ data: message } as MessageEvent<ArchiveOut>); }
}
const frame = (stepMs: number): ColumnsFrame => ({ from: T0 - 86_400_000, to: T0, stepMs, instruments: [{ id: 'a:ETH', step: 1, times: [T0 - 86_400_000], counts: [1], samples: [12], bins: Int32Array.of(1), bid: Float32Array.of(1), ask: Float32Array.of(2) }] });

test('the long history is read in a worker, started once the service has tiles; what it does not keep stays with the engine', async () => {
  const worker = new Fake();
  let spawned = 0;
  const client = new ArchiveClient('https://history.example/v1/eth', () => { spawned++; return worker; });
  const own = frame(8 * MIN);
  client.view(8 * MIN, [{ from: 1, to: 2 }]);
  assert.equal(await client.extend(own, own.from, own.to, 8 * MIN), own, 'nothing known of it yet');
  client.setInfo(null);
  assert.deepEqual([spawned, client.first(), client.minStepMs()], [0, null, null]);
  client.setInfo(info);
  assert.deepEqual([spawned, client.first(), client.minStepMs()], [1, info.first, 8 * MIN]);
  assert.deepEqual(worker.said.map(m => m.type), ['init', 'view'], 'with the view said before it was there');
  client.view(8 * MIN, [{ from: 1, to: 2 }]);
  assert.equal(worker.said.length, 2, 'the same view is not sent again');
  const minute = frame(MIN);
  assert.equal(await client.extend(minute, minute.from, minute.to, MIN), minute, 'a step it does not keep');
  const first = client.extend(own, own.from, own.to, 8 * MIN), second = client.extend(frame(16 * MIN), own.from, own.to, 16 * MIN, { 'a:ETH': 1 });
  assert.deepEqual(worker.moved.slice(2), [3, 3], 'the arrays are handed over, not copied');
  const back = frame(8 * MIN);
  worker.say({ type: 'extended', id: 1, frame: back });
  worker.say({ type: 'failed', id: 2, error: 'no' });
  assert.equal(await first, back);
  await assert.rejects(second, /no/);
  const changes: unknown[] = [];
  client.onChange = change => changes.push(change);
  worker.say({ type: 'change', change: { level: 8, from: 1, to: 2 } });
  assert.deepEqual(changes, [{ level: 8, from: 1, to: 2 }]);
});

test('a worker that dies fails what it was asked and leaves the engine alone; without one the page does the work', async () => {
  const worker = new Fake(), client = new ArchiveClient('https://history.example/v1/eth', () => worker);
  client.setInfo(info);
  const own = frame(8 * MIN), asked = client.extend(own, own.from, own.to, 8 * MIN);
  const warn = console.warn;
  console.warn = () => {};
  try { worker.onerror!({ message: 'gone' } as ErrorEvent); } finally { console.warn = warn; }
  await assert.rejects(asked, /gone/);
  const next = frame(8 * MIN);
  assert.equal(await client.extend(next, next.from, next.to, 8 * MIN), next);
  assert.deepEqual([client.first(), client.minStepMs()], [null, null]);

  const here = new ArchiveClient('', () => null);
  here.setInfo(info);
  assert.equal(await here.extend(next, next.from, next.to, 8 * MIN), next, 'no address, nothing to read');
  const alone = new ArchiveClient('http://127.0.0.1:1/v1/eth', () => null);
  alone.setInfo(info);
  const answer = await alone.extend(next, next.from, next.to, 8 * MIN);
  assert.equal(answer.partial, true, 'its files are on their way');
});
