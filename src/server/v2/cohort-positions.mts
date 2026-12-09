/**
 * HyperTracker publishes its latest coin snapshot as a pre-signed S3 CSV. Rows are read incrementally with fixed structural bounds. Only
 * BTC wallet sizes, the two cohort IDs, the mark and the open time survive parsing. A bad or incomplete file cannot become a flow interval.
 */
import { COHORT_IDS, COHORT_CURVE_IDS, type CohortId } from '../../shared/cohort-open.ts';

const MAX_BYTES = 48 * 1024 ** 2, MAX_LINE = 4096, MAX_ROWS = 160_000;
const DAY = 86_400_000;
const COLUMNS = ['address', 'coin', 'side', 'size', 'value', 'openTime', 'profile_perpPnlSegmentId', 'profile_sizeSegmentId'] as const;
const ADDRESS = /^0x[\da-f]{40}$/i;
type Sides = [number, number];
type Position = { size: number; pnl: number; account: number };
export interface PositionSnapshot {
  asOf: number;
  mark: number;
  positions: ReadonlyMap<string, Position>;
  recent: readonly Sides[];
  all: readonly Sides[];
}

/** HTTPS S3 endpoints only. The provider request supplies this URL, never the browser or server configuration. */
export function snapshotDownload(value: string | null): URL | null {
  try {
    if (!value || value.length > 8192) return null;
    const url = new URL(value);
    const s3 = /^(?:[a-z0-9-]+\.)*s3(?:[.-](?:dualstack\.)?[a-z]{2}(?:-[a-z0-9]+)+-\d+)?\.amazonaws\.com$/;
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash && s3.test(url.hostname)
      && url.searchParams.has('X-Amz-Signature') ? url : null;
  } catch { return null; }
}

function epoch(value: string): number {
  if (!/^\d+$/.test(value)) return Date.parse(value);
  const n = Number(value);
  return n < 1e12 ? n * 1000 : n;
}

function fields(line: string): string[] | null {
  const cells: string[] = [];
  let start = 0;
  while (start <= line.length) {
    let end: number;
    if (line[start] === '"') {
      end = start + 1;
      for (;;) {
        end = line.indexOf('"', end);
        if (end < 0) return null;
        if (line[end + 1] !== '"') break;
        end += 2;
      }
      if (end + 1 < line.length && line[end + 1] !== ',') return null;
      cells.push(line.slice(start + 1, end).replaceAll('""', '"'));
      end++;
    } else {
      const comma = line.indexOf(',', start);
      end = comma < 0 ? line.length : comma;
      const cell = line.slice(start, end);
      if (cell.includes('"')) return null;
      cells.push(cell);
    }
    start = end + 1;
  }
  return cells;
}

export async function readPositionSnapshot(response: Response, asOf: number): Promise<PositionSnapshot | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const positions = new Map<string, Position>();
  const recent = COHORT_IDS.map((): Sides => [0, 0]), all = COHORT_IDS.map((): Sides => [0, 0]);
  let bytes = 0, pending = '', count = 0, width = 0, at: number[] = [], largest = 0, mark = 0;
  const take = (line: string): boolean => {
    if (!line) return true;
    if (line.length > MAX_LINE) return false;
    const row = fields(line);
    if (!row) return false;
    if (!width) {
      width = row.length;
      at = COLUMNS.map(name => row.indexOf(name));
      return at.every(i => i >= 0) && new Set(row).size === width;
    }
    if (++count > MAX_ROWS || row.length !== width) return false;
    const address = row[at[0]!]!.toLowerCase();
    if (row[at[1]!] !== 'BTC') return true;
    const side = row[at[2]!]!.toLowerCase(), size = Math.abs(Number(row[at[3]!])), value = Math.abs(Number(row[at[4]!]));
    const openedAt = epoch(row[at[5]!]!), pnl = Number(row[at[6]!]), account = Number(row[at[7]!]);
    if (!ADDRESS.test(address) || positions.has(address) || (side !== 'long' && side !== 'short')
      || !(size > 0 && size <= 21e6) || !(value > 0 && value <= 1e15) || !Number.isSafeInteger(openedAt) || openedAt < 0 || openedAt > asOf
      || !Number.isInteger(pnl) || !(pnl === 0 || (pnl >= 8 && pnl <= 15)) || !Number.isInteger(account)
      || !(account === 0 || account === 16 || (account >= 1 && account <= 7))) return false;
    const index = side === 'long' ? 0 : 1;
    positions.set(address, { size: index === 0 ? size : -size, pnl, account });
    if (size > largest) { largest = size; mark = value / size; }
    COHORT_IDS.forEach((id, i) => {
      if (id !== pnl && id !== account) return;
      all[i]![index] += value;
      if (openedAt >= asOf - DAY) recent[i]![index] += value;
    });
    return true;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) return null;
      const lines = (pending + decoder.decode(value, { stream: true })).split('\n');
      pending = lines.pop()!;
      if (pending.length > MAX_LINE || !lines.every(line => take(line.trimEnd()))) return null;
    }
    if (!take((pending + decoder.decode()).trimEnd())) return null;
    return positions.size && Number.isFinite(mark) && mark > 0 && mark < 1e9 ? { asOf, mark, positions, recent, all } : null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function netPositionChanges(before: PositionSnapshot, after: PositionSnapshot): readonly number[] {
  const net = COHORT_CURVE_IDS.map(() => 0);
  const add = (position: Position, delta: number): void => {
    for (let i = 0; i < COHORT_CURVE_IDS.length; i++) {
      const id: CohortId = COHORT_CURVE_IDS[i]!;
      if (id === position.pnl || id === position.account) net[i]! += delta;
    }
  };
  for (const [address, prior] of before.positions) add(prior, (after.positions.get(address)?.size ?? 0) - prior.size);
  for (const [address, next] of after.positions) if (!before.positions.has(address)) add(next, next.size);
  return net.map(value => value * after.mark);
}
