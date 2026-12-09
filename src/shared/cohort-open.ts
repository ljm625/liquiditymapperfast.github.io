/** BTC cohorts shown together, in the order of the positions summary. */
export const COHORT_IDS = [8, 9, 7, 6, 15] as const;
export const COHORT_CURVE_IDS = [8, 9, 7, 15] as const;
export type CohortId = typeof COHORT_IDS[number];
export const COHORT_PERIOD_MS = 30 * 60_000;
export const COHORT_OPEN_PATH = '/api/v2/cohort-open';
export const COHORT_LOCAL_PATH = '/api/v2/cohort-net';
export const COHORT_HISTORY_MS = 9 * 86_400_000;
const MAX_ROWS = 9 * 48 + 24;
type SideTotals = readonly (readonly [long: number, short: number])[];

export interface CohortOpen {
  fetchedAt: number;
  /** Open BTC positions started within 24 hours, in USD, ordered as COHORT_IDS. */
  sides: SideTotals;
  /** All open positions at the same snapshot, when the source includes them. */
  allSides?: SideTotals;
}
export interface CohortNetRow {
  fromAsOf: number;
  asOf: number;
  fetchedAt: number;
  /** Fixed-mark net changes in USD, ordered as COHORT_CURVE_IDS. */
  net: readonly (number | null)[];
}
export interface CohortLocal { snapshot: CohortOpen | null; rows: readonly CohortNetRow[]; failed: boolean }

export const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const time = (v: unknown): v is number => nonnegative(v) && Number.isSafeInteger(v) && v <= 253_402_300_799_999;

function readSides(raw: unknown): SideTotals | null {
  if (!Array.isArray(raw) || raw.length !== COHORT_IDS.length) return null;
  const sides: SideTotals[number][] = [];
  for (const side of raw) {
    if (!Array.isArray(side) || side.length !== 2 || !nonnegative(side[0]) || !nonnegative(side[1]) || !Number.isFinite(side[0] + side[1])) return null;
    sides.push([side[0], side[1]]);
  }
  return sides;
}

export function readCohortOpen(raw: unknown): CohortOpen | null {
  if (!raw || typeof raw !== 'object' || !('fetchedAt' in raw) || !('sides' in raw) || !time(raw.fetchedAt)) return null;
  const sides = readSides(raw.sides), all = 'allSides' in raw ? readSides(raw.allSides) : undefined;
  return sides && all !== null ? { fetchedAt: raw.fetchedAt, sides, ...(all ? { allSides: all } : {}) } : null;
}

export function readCohortRows(raw: unknown): CohortNetRow[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ROWS) return null;
  const rows: CohortNetRow[] = [];
  for (const row of raw as unknown[]) {
    if (!row || typeof row !== 'object' || !('fromAsOf' in row) || !('asOf' in row) || !('fetchedAt' in row) || !('net' in row)
      || !time(row.fromAsOf) || !time(row.asOf) || !time(row.fetchedAt)
      || row.fromAsOf >= row.asOf || row.asOf > row.fetchedAt || row.asOf - row.fromAsOf > 3 * COHORT_PERIOD_MS
      || row.fromAsOf < (rows.at(-1)?.asOf ?? 0) || !Array.isArray(row.net) || row.net.length !== COHORT_CURVE_IDS.length) return null;
    const net: (number | null)[] = [];
    for (const value of row.net as unknown[]) {
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) return null;
      net.push(value);
    }
    rows.push({ fromAsOf: row.fromAsOf, asOf: row.asOf, fetchedAt: row.fetchedAt, net });
  }
  return rows;
}

export function readCohortLocal(raw: unknown): CohortLocal | null {
  if (!raw || typeof raw !== 'object' || !('snapshot' in raw) || !('rows' in raw) || !('failed' in raw) || typeof raw.failed !== 'boolean') return null;
  const snapshot = raw.snapshot === null ? null : readCohortOpen(raw.snapshot), rows = readCohortRows(raw.rows);
  return rows && (snapshot || raw.snapshot === null) ? { snapshot, rows, failed: raw.failed } : null;
}
