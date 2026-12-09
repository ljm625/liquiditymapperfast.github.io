/** Read the recorder's bounded aggregate history from the page's own origin. A successful read never spends provider quota. */
import { COHORT_LOCAL_PATH, readCohortLocal, type CohortLocal } from '../../shared/cohort-open.ts';
import { withRequestTimeout } from '../../shared/request-timeout.ts';
import { trackedFetch } from '../quiet.ts';

export type CohortProblem = 'route' | 'host' | 'disabled';
export function readLocalCohorts(signal: AbortSignal): Promise<CohortLocal | CohortProblem> {
  return withRequestTimeout(async pending => {
    const answer = await trackedFetch(COHORT_LOCAL_PATH, { cache: 'no-store', redirect: 'error', signal: pending });
    if (!(answer.headers.get('content-type') ?? '').includes('application/json') || answer.status >= 500) return 'route';
    if (answer.status === 403) return 'host';
    const body: unknown = await answer.json();
    if (answer.status === 404 && body === null) return 'disabled';
    return (answer.ok ? readCohortLocal(body) : null) ?? 'route';
  }, signal);
}
