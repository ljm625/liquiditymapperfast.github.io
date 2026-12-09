/**
 * Once per UTC half-hour, a local owner's HyperTracker key reads one BTC position snapshot. The durable shared ledger books the one API
 * request before transport. Only the snapshot's aggregate sides and changes leave the sampler. It keeps one wallet snapshot in memory
 * and saves nine days of aggregate changes beside the recorder. A restart or a gap over three slots leaves a break in the line.
 */
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { HYPERTRACKER_BASE_URL } from '../../adapters/hypertracker.mts';
import type { QuotaLedger } from '../../core/quota.mts';
import { COHORT_HISTORY_MS, COHORT_PERIOD_MS, readCohortRows, type CohortLocal, type CohortNetRow, type CohortOpen } from '../../shared/cohort-open.ts';
import { netPositionChanges, readPositionSnapshot, snapshotDownload, type PositionSnapshot } from './cohort-positions.mts';

const QUOTA_LABEL = 'hypertracker:cohort-open-24h';
const PAUSE_LABEL = 'hypertracker:cohort-open-paused';
const DAY = 86_400_000;
const URL = HYPERTRACKER_BASE_URL + '/api/external/positions/open/coin/BTC';

export class CohortOpenSampler {
  #timer: ReturnType<typeof setTimeout> | null = null;
  #abort = new AbortController();
  #held: CohortOpen | null = null;
  #positions: PositionSnapshot | null = null;
  #rows: CohortNetRow[] = [];
  #pausedUntil = 0;
  #failed = false;

  constructor(private readonly token: string, private readonly quota: QuotaLedger,
    private readonly cost: number, private readonly fetcher = globalThis.fetch, private readonly rowsFile?: string) {
    if (!rowsFile) return;
    try {
      if (statSync(rowsFile).size <= 512 * 1024) {
        const rows = readCohortRows(JSON.parse(readFileSync(rowsFile, 'utf8')));
        if (rows) this.#rows = rows;
      }
    } catch { /* A fresh installation has no aggregate history. */ }
  }

  get latest(): CohortOpen | null { return this.#held; }
  local(now = Date.now()): CohortLocal {
    return {
      snapshot: this.#held && now - this.#held.fetchedAt <= 3 * COHORT_PERIOD_MS ? this.#held : null,
      rows: this.#rows.filter(row => row.asOf >= now - COHORT_HISTORY_MS && row.fetchedAt <= now),
      failed: this.#failed,
    };
  }

  start(): void { if (!this.#timer && !this.#abort.signal.aborted) this.#schedule(0); }
  close(): void { this.#abort.abort(); if (this.#timer) clearTimeout(this.#timer); this.#timer = null; }

  #schedule(delay: number): void {
    this.#timer = setTimeout(() => {
      void this.sample().catch(() => { this.#failed = true; }).finally(() => {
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
    const signal = AbortSignal.any([this.#abort.signal, AbortSignal.timeout(45_000)]);
    const response = await this.fetcher(URL, { headers: { authorization: 'Bearer ' + this.token }, redirect: 'manual', signal });
    const download = response.status === 302 ? snapshotDownload(response.headers.get('location')) : null;
    await response.body?.cancel();
    if (!download) {
      this.#failed = true;
      if (response.status === 429 || response.status === 401 || response.status === 403) {
        this.#pausedUntil = now + DAY;
        this.quota.spend(0, PAUSE_LABEL, now);
      }
      return;
    }
    // S3's signature authorizes the download. Do not forward the HyperTracker key or follow another redirect.
    const file = await this.fetcher(download, { redirect: 'error', signal });
    const asOf = Date.parse(file.headers.get('last-modified') ?? '');
    const before = this.#positions;
    if (!file.ok || !Number.isFinite(asOf) || asOf > now || asOf < now - 3 * COHORT_PERIOD_MS || (before && asOf <= before.asOf)) {
      this.#failed = !file.ok || !Number.isFinite(asOf) || asOf > now || asOf < now - 3 * COHORT_PERIOD_MS;
      await file.body?.cancel();
      return;
    }
    const next = await readPositionSnapshot(file, asOf);
    this.#failed = !next;
    if (!next || this.#abort.signal.aborted || (this.#positions && next.asOf <= this.#positions.asOf)) return;
    const previous = this.#positions;
    this.#positions = next;
    this.#held = { fetchedAt: now, sides: next.recent, allSides: next.all };
    if (previous && next.asOf - previous.asOf <= 3 * COHORT_PERIOD_MS && previous.asOf >= (this.#rows.at(-1)?.asOf ?? 0)) {
      this.#rows = this.#rows.filter(row => row.asOf >= now - COHORT_HISTORY_MS);
      this.#rows.push({ fromAsOf: previous.asOf, asOf: next.asOf, fetchedAt: now, net: netPositionChanges(previous, next) });
      if (this.rowsFile) {
        const temporary = this.rowsFile + '.' + process.pid + '.tmp';
        writeFileSync(temporary, JSON.stringify(this.#rows), { mode: 0o600 });
        renameSync(temporary, this.rowsFile);
      }
    }
  }
}
