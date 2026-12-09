/** BTC cohorts shown together in the net-flow indicator, in the order of its positions summary. */
export const COHORT_IDS = [8, 9, 7, 6, 15] as const;
export type CohortId = typeof COHORT_IDS[number];
export const COHORT_PERIOD_MS = 30 * 60_000;
export const COHORT_OPEN_PATH = '/api/v2/cohort-open';
export interface CohortOpen {
  fetchedAt: number;
  /** Open BTC positions started within 24 hours, in USD, ordered as COHORT_IDS. */
  sides: readonly (readonly [long: number, short: number])[];
}

export const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
export function readCohortOpen(raw: unknown): CohortOpen | null {
  if (!raw || typeof raw !== 'object' || !('fetchedAt' in raw) || !('sides' in raw)
    || !nonnegative(raw.fetchedAt) || !Number.isSafeInteger(raw.fetchedAt) || raw.fetchedAt > 253_402_300_799_999
    || !Array.isArray(raw.sides) || raw.sides.length !== COHORT_IDS.length) return null;
  const sides: CohortOpen['sides'][number][] = [];
  for (const side of raw.sides) {
    if (!Array.isArray(side) || side.length !== 2 || !nonnegative(side[0]) || !nonnegative(side[1]) || !Number.isFinite(side[0] + side[1])) return null;
    sides.push([side[0], side[1]]);
  }
  return { fetchedAt: raw.fetchedAt, sides };
}
