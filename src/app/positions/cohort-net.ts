/**
 * The past 24 hours of observed group buying, cumulated over snapshot pairs. A group's usual half hour is the median absolute 30-minute
 * pace across the preceding seven days. If any line lacks a baseline, all use USD. Missing or overlapping pairs do not invent trades.
 */
import { COHORT_CURVE_IDS, COHORT_PERIOD_MS, type CohortId, type CohortNetRow } from '../../shared/cohort-open.ts';
import { netBuying, type FlowRow } from '../group-flows.ts';
import { PNL_BANDS, SIZE_BANDS, type HlRow } from '../hl-sides.ts';

export const COHORT_DAY_MS = 86_400_000;
export const COHORT_BASELINE_MS = 7 * COHORT_DAY_MS;
const MIN_USUAL_PAIRS = 24;

export const cohortKey = (id: CohortId): string => `${id <= 7 ? 'size' : 'pnl'}${id}`;
function groupCell(id: CohortId, row: Pick<FlowRow | HlRow, 'size' | 'pnl'>) {
  return id <= 7 ? row.size?.[SIZE_BANDS.findIndex(b => b.id === id)] : row.pnl[PNL_BANDS.findIndex(b => b.id === id)];
}

export interface CohortPoint { t: number; value: number; start: boolean }
export interface CohortCurve { id: CohortId; points: readonly CohortPoint[] }
export interface CohortChart { from: number; to: number; usual: boolean; lines: readonly CohortCurve[] }

function typicalMove(values: number[]): number | null {
  if (values.length < MIN_USUAL_PAIRS) return null;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2), upper = values[middle]!;
  const median = values.length % 2 ? upper : (values[middle - 1]! + upper) / 2;
  return median > 0 ? median : null;
}

export function cohortChart(rows: readonly FlowRow[], now: number): CohortChart | null {
  return chartFromNet(rows.map(row => ({
    fromAsOf: row.fromAsOf, asOf: row.asOf, fetchedAt: row.fetchedAt,
    net: COHORT_CURVE_IDS.map(id => { const cell = groupCell(id, row); return cell ? netBuying(cell) : null; }),
  })), now);
}

export function chartFromNet(rows: readonly CohortNetRow[], now: number): CohortChart | null {
  const known = rows.filter(r => r.asOf <= now && r.fetchedAt <= now);
  const to = known.at(-1)?.asOf;
  if (to === undefined || now - to > 6 * COHORT_PERIOD_MS) return null;
  const from = to - COHORT_DAY_MS;
  const history = known.filter(r => r.fromAsOf >= from - COHORT_BASELINE_MS && r.asOf <= from &&
    r.asOf - r.fromAsOf >= 0.66 * COHORT_PERIOD_MS && r.asOf - r.fromAsOf <= 1.5 * COHORT_PERIOD_MS);
  const baseline = COHORT_CURVE_IDS.map((_, i) => typicalMove(history.flatMap(r => {
    const value = r.net[i];
    return value == null ? [] : [Math.abs(value) * COHORT_PERIOD_MS / (r.asOf - r.fromAsOf)];
  })));
  const usual = baseline.every(v => v !== null);
  const window = known.filter(r => r.fromAsOf >= from);
  const lines = COHORT_CURVE_IDS.map((id, i): CohortCurve => {
    const unit = usual ? baseline[i]! : 1, points: CohortPoint[] = [];
    let value = 0, end = from;
    for (const row of window) {
      if (row.fromAsOf < end) continue;
      const delta = row.net[i];
      if (delta == null) continue;
      if (!points.length || row.fromAsOf !== end) points.push({ t: row.fromAsOf, value, start: true });
      value += delta / unit;
      points.push({ t: row.asOf, value, start: false });
      end = row.asOf;
    }
    return { id, points };
  });
  return lines.some(line => line.points.length > 0) ? { from, to, usual, lines } : null;
}

export function cohortAllShare(id: CohortId, row: HlRow | null): number | null {
  const cell = row && groupCell(id, row);
  return cell && cell[2] + cell[3] > 0 ? cell[2] / (cell[2] + cell[3]) : null;
}

