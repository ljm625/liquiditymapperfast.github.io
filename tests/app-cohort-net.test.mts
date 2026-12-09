import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COHORT_DAY_MS, chartFromWindow, cohortAllShare, cohortChart, knownCohorts, netWindow, pointAt } from '../src/app/positions/cohort-net.ts';
import { readLocalCohorts } from '../src/app/positions/cohort-source.ts';
import { COHORT_PERIOD_MS, readCohortLocal, readCohortOpen } from '../src/shared/cohort-open.ts';
import { DATA_REQUEST_TIMEOUT_MS } from '../src/shared/request-timeout.ts';
import type { FlowCell, FlowRow } from '../src/app/group-flows.ts';
import { QuotaLedger } from '../src/core/quota.mts';
import { CohortOpenSampler } from '../src/server/v2/cohort-open.mts';
import { netPositionChanges, readPositionSnapshot, snapshotDownload } from '../src/server/v2/cohort-positions.mts';

const HALF = COHORT_PERIOD_MS;
const DAY = COHORT_DAY_MS;
const now = Date.parse('2026-12-09T23:30:00Z');
const begin = now - DAY;
const bands = (cell: FlowCell): FlowCell[] => Array.from({ length: 8 }, () => cell);
function flow(fromAsOf: number, net: number): FlowRow {
  const asOf = fromAsOf + HALF;
  const cell: FlowCell = net >= 0 ? [net, 0, 0, 0] : [0, 0, -net, 0];
  return { fromAsOf, asOf, createdAt: asOf, fetchedAt: asOf, fromMark: 95000, mark: 96000, all: cell, pnl: bands(cell), size: bands(cell) };
}

test('the cohort request accepts a reply after 30 seconds and still honours the deadline and caller cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let pending: { signal: AbortSignal; answer: (response: Response) => void } | undefined;
  t.mock.method(globalThis, 'fetch', (_path: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init?.signal;
    assert.ok(signal);
    pending = { signal, answer: resolve };
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));

  const reply = { snapshot: null, rows: [], failed: false };
  const slow = readLocalCohorts(new AbortController().signal);
  t.mock.timers.tick(31_000);
  assert.ok(pending);
  assert.equal(pending.signal.aborted, false);
  pending.answer(Response.json(reply));
  assert.deepEqual(await slow, reply);

  const stalled = readLocalCohorts(new AbortController().signal);
  const timeout = assert.rejects(stalled, { name: 'TimeoutError' });
  t.mock.timers.tick(DATA_REQUEST_TIMEOUT_MS);
  await timeout;

  const caller = new AbortController();
  const closed = assert.rejects(readLocalCohorts(caller.signal), { name: 'AbortError' });
  caller.abort();
  await closed;
});

test('cohort curves use a previous-period median and break across a missing snapshot pair', () => {
  const historical = Array.from({ length: 24 }, (_, i) => flow(begin - (24 - i) * HALF, 10));
  const future = { ...flow(now - 3 * HALF, 20_000), fetchedAt: now + 1 };
  const recent = [flow(now - 4 * HALF, 20), future, flow(now - 2 * HALF, -10), flow(now - HALF, 20)];
  const chart = cohortChart([...historical, ...recent], now)!;
  assert.equal(chart.usual, true);
  assert.deepEqual(chart.lines.map(l => l.id), [8, 9, 7, 15]);
  assert.deepEqual(chart.lines[0]!.points, [
    { t: now - 4 * HALF, value: 0, start: true },
    { t: now - 3 * HALF, value: 2, start: false },
    { t: now - 2 * HALF, value: 2, start: true },
    { t: now - HALF, value: 1, start: false },
    { t: now, value: 3, start: false },
  ]);
  const dollars = cohortChart(recent, now)!;
  assert.equal(dollars.usual, false);
  assert.equal(dollars.lines[0]!.points.at(-1)?.value, 30);
  assert.equal(cohortChart([...historical, ...recent], now + 7 * HALF), null);
  const cell = [300, 400, 90, 10] as const;
  const full = Array.from({ length: 8 }, () => cell);
  assert.equal(cohortAllShare(7, { asOf: now, createdAt: now, fetchedAt: now, mark: 96000, all: cell, pnl: full, size: full }), 0.9);
});

test('historical views use complete received intervals, reset at their first interval and leave gaps blank', () => {
  const yesterday = now - DAY;
  const row = (from: number, fetchedAt = from + HALF) => ({ fromAsOf: from, asOf: from + HALF, fetchedAt, net: [10, 20, -30, 40] });
  const rows = [row(yesterday - HALF), row(yesterday), row(yesterday + HALF, now + HALF), row(yesterday + 3 * HALF)];
  const known = knownCohorts(rows, now);
  assert.equal(known.until, now + HALF);
  const chart = chartFromWindow(known.rows, ...netWindow(known.rows, yesterday - 1, now, now))!;
  assert.equal(chart.from, yesterday);
  assert.equal(chart.to, yesterday + 4 * HALF);
  assert.deepEqual(chart.lines[0]!.points.map(x => [x.t, x.value, x.start]), [
    [yesterday, 0, true],
    [yesterday + HALF, 10, false],
    [yesterday + 3 * HALF, 10, true],
    [yesterday + 4 * HALF, 20, false],
  ]);
  assert.equal(pointAt(chart.lines[0]!.points, yesterday + 2 * HALF), null);
  assert.equal(pointAt(chart.lines[0]!.points, yesterday + HALF)?.value, 10);
  assert.equal(chartFromWindow(rows, ...netWindow(rows, yesterday + 1, yesterday + HALF, now)), null);
  assert.equal(knownCohorts(rows, now + HALF).rows, rows);
});

const address = (id: string): string => '0x' + id.repeat(40);
const head = 'address,coin,side,size,value,openTime,profile_perpPnlSegmentId,profile_sizeSegmentId';
const csv = (...rows: string[]): string => [head, ...rows].join('\r\n');
const body = (asOf: number, ...rows: string[]): Response => new Response(csv(...rows), { headers: { 'last-modified': new Date(asOf).toUTCString() } });
const file = 'https://test.s3.eu-west-1.amazonaws.com/btc.csv?X-Amz-Signature=fixture';
const redirect = (): Response => new Response(null, { status: 302, headers: { location: file } });
const position = (id: string, size: number, pnl: number, account: number, open = begin + HALF, mark = 100): string =>
  [address(id), 'BTC', size > 0 ? 'long' : 'short', size, Math.abs(size) * mark, open, pnl, account].join(',');

test('position samples count new and all sides, and price moves and regrouping alone produce no flow', async () => {
  const previous = await readPositionSnapshot(body(now - HALF, position('a', 2, 8, 7), position('b', -1, 9, 6, begin - DAY)), now - HALF);
  const repriced = await readPositionSnapshot(body(now, position('a', 2, 9, 6, begin + HALF, 200), position('b', -1, 9, 6, begin - DAY, 200)), now);
  const traded = await readPositionSnapshot(body(now, position('a', 3, 9, 6, begin + HALF, 200), position('c', -1, 15, 7, now, 200)), now);
  assert.ok(previous && repriced && traded);
  assert.deepEqual(netPositionChanges(previous, repriced), [0, 0, 0, 0]);
  assert.deepEqual(netPositionChanges(previous, traded), [200, 200, 0, -200], 'growth follows the prior group, a new position follows its first group');
  assert.deepEqual(repriced.recent, [[0, 0], [400, 0], [0, 0], [400, 0], [0, 0]]);
  assert.deepEqual(repriced.all, [[0, 0], [400, 200], [0, 0], [400, 200], [0, 0]]);
  assert.equal(await readPositionSnapshot(body(now, position('a', 2, 15, 7), position('a', 2, 15, 7)), now), null);
  assert.equal(readCohortOpen({ fetchedAt: now, sides: [[8, 18]] }), null);
});

test('only HTTPS provider-issued S3 downloads are eligible', () => {
  assert.equal(snapshotDownload(file)?.href, file);
  for (const blocked of ['http://test.s3.eu-west-1.amazonaws.com/btc.csv?X-Amz-Signature=fixture',
    'https://test.s3.eu-west-1.amazonaws.com.evil.test/btc.csv?X-Amz-Signature=fixture',
    'https://localhost/btc.csv?X-Amz-Signature=fixture', 'https://user:test@test.s3.amazonaws.com/btc.csv?X-Amz-Signature=fixture',
    'https://test.s3.amazonaws.com/btc.csv']) assert.equal(snapshotDownload(blocked), null);
});

test('one API call per UTC half hour, including after restart, and no credential on the file request', async () => {
  const midnight = now - 47 * HALF;
  const ledger = new QuotaLedger({ limit: 100, now: midnight });
  let upstream = 0, downloads = 0, at = midnight;
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url) === file) {
      assert.equal(init?.headers, undefined);
      assert.equal(init?.redirect, 'error');
      downloads++;
      return body(at, position('a', upstream, 8, 7, at - HALF));
    }
    assert.equal(String(url), 'https://ht-api.coinmarketman.com/api/external/positions/open/coin/BTC');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-token');
    upstream++;
    return redirect();
  };
  const collector = new CohortOpenSampler('test-token', ledger, 1, fetcher);
  for (let n = 0; n < 48; n++) {
    at = midnight + n * HALF;
    await Promise.all([collector.sample(at), collector.sample(at + 1)]);
  }
  const resumed = new CohortOpenSampler('test-token', ledger, 1, fetcher);
  await resumed.sample(now + 1000);
  assert.equal(upstream, 48);
  assert.equal(downloads, 48);
  assert.equal(ledger.snapshot(now).used, 48);
  assert.equal(collector.latest?.fetchedAt, now);
  const local = collector.local(now);
  assert.equal(local.rows.length, 47);
  assert.deepEqual(readCohortLocal(local), local);
  assert.ok(!JSON.stringify(local).includes(address('a')));
  collector.close();
  resumed.close();
});

test('quota backoff keeps the previous reading and a higher token cost respects the account budget', async () => {
  const ledger = new QuotaLedger({ limit: 100, now: now - 2 * HALF });
  let upstream = 0;
  const fetcher: typeof fetch = async (url) => String(url) === file ? body(now - 2 * HALF, position('a', 1, 8, 7, begin))
    : ++upstream === 1 ? redirect() : new Response(null, { status: 429 });
  const collector = new CohortOpenSampler('test-token', ledger, 5, fetcher);
  await collector.sample(now - 2 * HALF);
  await collector.sample(now - HALF);
  await collector.sample(now);
  assert.equal(upstream, 2);
  assert.equal(collector.latest?.fetchedAt, now - 2 * HALF);
  assert.equal(ledger.snapshot(now).used, 10);
  const resumed = new CohortOpenSampler('test-token', ledger, 5, fetcher);
  await resumed.sample(now);
  assert.equal(upstream, 2);
  const limited = new CohortOpenSampler('test-token', new QuotaLedger({ limit: 8, now }), 5, fetcher);
  await limited.sample(now);
  assert.equal(upstream, 2);
  collector.close();
  resumed.close();
  limited.close();
});
