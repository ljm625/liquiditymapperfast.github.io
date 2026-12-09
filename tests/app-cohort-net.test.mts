import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COHORT_DAY_MS, cohortAllShare, cohortChart } from '../src/app/positions/cohort-net.ts';
import { COHORT_PERIOD_MS, readCohortOpen } from '../src/shared/cohort-open.ts';
import type { FlowCell, FlowRow } from '../src/app/group-flows.ts';
import { QuotaLedger } from '../src/core/quota.mts';
import { CohortOpenSampler, readOpenedHeatmap } from '../src/server/v2/cohort-open.mts';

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

const raw = {
  heatmap: [{ coin: 'ETH', segments: [{ segmentId: 8, totalLongValue: 1, totalShortValue: 2 }] },
    { coin: 'BTC', segments: [{ segmentId: 9, totalLongValue: 9, totalShortValue: 19 }, { segmentId: 8, totalLongValue: 8, totalShortValue: 18 }] }],
};

test('the open-position adapter keeps only BTC cohorts and validates both wire shapes', () => {
  const snapshot = readOpenedHeatmap(raw, now);
  assert.deepEqual(snapshot, { fetchedAt: now, sides: [[8, 18], [9, 19], [0, 0], [0, 0], [0, 0]] });
  assert.deepEqual(readCohortOpen(snapshot), snapshot);
  assert.equal(readOpenedHeatmap({ heatmap: [{ coin: 'BTC', segments: [{ segmentId: 8, totalLongValue: 'bad', totalShortValue: 2 }] }] }, now), null);
  assert.equal(readOpenedHeatmap({ heatmap: [{ coin: 'BTC', segments: [raw.heatmap[0]!.segments[0], raw.heatmap[0]!.segments[0]] }] }, now), null);
  assert.equal(readCohortOpen({ ...snapshot, sides: [[8, 18]] }), null);
});

test('a shared ledger limits the collector to one request per UTC half hour, including after restart', async () => {
  const midnight = now - 47 * HALF;
  const ledger = new QuotaLedger({ limit: 100, now: midnight });
  let upstream = 0;
  const fetcher: typeof fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/ht-api\.coinmarketman\.com\/api\/external\/positions\/heatmap\?openedWithin=24h$/);
    assert.equal(init?.redirect, 'error');
    upstream++;
    return Response.json(raw);
  };
  const collector = new CohortOpenSampler('test-token', ledger, 1, fetcher);
  for (let n = 0; n < 48; n++) {
    const at = midnight + n * HALF;
    await Promise.all([collector.sample(at), collector.sample(at + 1)]);
  }
  const resumed = new CohortOpenSampler('test-token', ledger, 1, fetcher);
  await resumed.sample(now + 1000);
  assert.equal(upstream, 48);
  assert.equal(ledger.snapshot(now).used, 48);
  assert.equal(collector.latest?.fetchedAt, now);
  collector.close();
  resumed.close();
});

test('quota backoff keeps the previous reading and a higher token cost respects the account budget', async () => {
  const ledger = new QuotaLedger({ limit: 100, now: now - 2 * HALF });
  let upstream = 0;
  const fetcher: typeof fetch = async () => ++upstream === 1 ? Response.json(raw) : new Response(null, { status: 429 });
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
