/**
 * One HyperTracker heatmap GET per UTC half hour. The heatmap is the full market list even with a coin filter, so keep only BTC's five
 * requested cohorts. The durable shared ledger books the attempt before the request, including across restarts. HTTP errors keep the
 * last successful reading and quota or authorization errors cool down for a day. Page reads never start a provider request.
 */
import { HYPERTRACKER_BASE_URL } from '../../adapters/hypertracker.mts';
import { readBoundedJsonResponse } from '../../core/bounded-json-response.mts';
import type { QuotaLedger } from '../../core/quota.mts';
import { COHORT_IDS, COHORT_PERIOD_MS, nonnegative, type CohortOpen } from '../../shared/cohort-open.ts';

const QUOTA_LABEL = 'hypertracker:cohort-open-24h';
const PAUSE_LABEL = 'hypertracker:cohort-open-paused';
const DAY = 86_400_000;
const URL = HYPERTRACKER_BASE_URL + '/api/external/positions/heatmap?openedWithin=24h';

export function readOpenedHeatmap(raw: unknown, fetchedAt: number): CohortOpen | null {
  if (!raw || typeof raw !== 'object' || !('heatmap' in raw) || !Array.isArray(raw.heatmap) || raw.heatmap.length > 2_000) return null;
  const btc: unknown = raw.heatmap.find((row: unknown) => !!row && typeof row === 'object' && 'coin' in row && row.coin === 'BTC');
  if (!btc || typeof btc !== 'object' || !('segments' in btc) || !Array.isArray(btc.segments) || btc.segments.length > 16) return null;
  const byId = new Map<number, CohortOpen['sides'][number]>();
  const segments: unknown[] = btc.segments;
  for (const row of segments) {
    if (!row || typeof row !== 'object' || !('segmentId' in row) || !('totalLongValue' in row) || !('totalShortValue' in row)
      || !nonnegative(row.segmentId) || !Number.isInteger(row.segmentId) || row.segmentId < 1 || row.segmentId > 16 || byId.has(row.segmentId)
      || !nonnegative(row.totalLongValue) || !nonnegative(row.totalShortValue) || !Number.isFinite(row.totalLongValue + row.totalShortValue)) return null;
    byId.set(row.segmentId, [row.totalLongValue, row.totalShortValue]);
  }
  // HyperTracker omits cohort rows with no open positions in the requested window.
  return { fetchedAt, sides: COHORT_IDS.map(id => byId.get(id) ?? [0, 0]) };
}

export class CohortOpenSampler {
  #timer: ReturnType<typeof setTimeout> | null = null;
  #abort = new AbortController();
  #held: CohortOpen | null = null;
  #pausedUntil = 0;

  constructor(private readonly token: string, private readonly quota: QuotaLedger,
    private readonly cost: number, private readonly fetcher = globalThis.fetch) {}

  get latest(): CohortOpen | null { return this.#held; }

  start(): void { if (!this.#timer && !this.#abort.signal.aborted) this.#schedule(0); }
  close(): void { this.#abort.abort(); if (this.#timer) clearTimeout(this.#timer); this.#timer = null; }

  #schedule(delay: number): void {
    this.#timer = setTimeout(() => {
      void this.sample().catch(() => {}).finally(() => {
        if (!this.#abort.signal.aborted) this.#schedule(COHORT_PERIOD_MS - Date.now() % COHORT_PERIOD_MS);
      });
    }, delay);
    this.#timer.unref();
  }

  async sample(now = Date.now()): Promise<void> {
    if (this.#abort.signal.aborted || now < this.#pausedUntil) return;
    const slot = now - now % COHORT_PERIOD_MS, requests = this.quota.snapshot(now).requests;
    if (requests.some(r => (r.label === QUOTA_LABEL && r.at >= slot) || (r.label === PAUSE_LABEL && now < r.at + DAY))) return;
    if (!this.quota.spend(this.cost, QUOTA_LABEL, now, { provider: 'hypertracker', automatic: true })) return;
    const response = await this.fetcher(URL, {
      headers: { accept: 'application/json', authorization: 'Bearer ' + this.token },
      redirect: 'error', signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(12_000)]),
    });
    if (!response.ok) {
      if (response.status === 429 || response.status === 401 || response.status === 403) {
        this.#pausedUntil = now + DAY;
        this.quota.spend(0, PAUSE_LABEL, now);
      }
      await response.body?.cancel();
      return;
    }
    const raw = await readBoundedJsonResponse(response, { maxBytes: 4 * 1024 * 1024, label: 'HyperTracker cohorts' });
    const next = readOpenedHeatmap(raw, now);
    if (next && !this.#abort.signal.aborted && (!this.#held || next.fetchedAt >= this.#held.fetchedAt)) this.#held = next;
  }
}
