/** Local BTC indicator. An open panel reads only the same-origin, cached aggregates, once a minute. */
import { COHORT_LOCAL_PATH, readCohortLocal } from '../../shared/cohort-open.ts';
import { t } from '../i18n.ts';
import { trackedFetch } from '../quiet.ts';
import { note, togglePanel } from '../ui.ts';
import { chartFromNet } from './cohort-net.ts';
import { netFlowView } from './cohort-net-view.ts';

export function openLocalCohort(anchor: HTMLElement): void {
  const closed = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const panel = togglePanel(anchor, {
    title: t('Cohort net flow (BTC)'), width: 640, align: 'right', stays: true,
    onClose: () => { closed.abort(); clearTimeout(timer); },
  }, (_tools, body) => body.append(note(t('Loading…'))));
  if (!panel) return;
  let held = false;
  const routeUnavailable = (): void => {
    if (!held) panel.render((_tools, body) => body.append(note(t('Cannot reach {path} on Node. Check the reverse proxy and the running server version.', { path: COHORT_LOCAL_PATH }))));
  };

  const refresh = async (): Promise<void> => {
    try {
      const answer = await trackedFetch(COHORT_LOCAL_PATH, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.any([closed.signal, AbortSignal.timeout(8_000)]),
      });
      if (closed.signal.aborted) return;
      if (!(answer.headers.get('content-type') ?? '').includes('application/json') || answer.status >= 500) {
        routeUnavailable();
        return;
      }
      if (answer.status === 403) {
        panel.render((_tools, body) => body.append(note(t('Add this host to HYPERTRACKER_COHORT_WEB_HOSTS on the server and restart it.'))));
        return;
      }
      const body: unknown = await answer.json();
      if (closed.signal.aborted) return;
      if (answer.status === 404) {
        if (body === null) panel.render((_tools, target) => target.append(note(t('Enable HyperTracker collection on your local server and restart it.'))));
        else routeUnavailable();
        return;
      }
      const data = answer.ok ? readCohortLocal(body) : null;
      if (!data) throw new Error('local cohort data unavailable');
      if (closed.signal.aborted) return;
      held = true;
      panel.render((_tools, body) => {
        const chart = chartFromNet(data.rows, Date.now());
        if (data.failed) body.append(note(t('The latest HyperTracker snapshot could not be read. Check your key and API usage.')));
        else if (!chart) body.append(note(t('Waiting for two local BTC position snapshots to start the net flow chart.')));
        body.append(netFlowView(chart, data.snapshot, null, false));
      });
    } catch {
      if (!closed.signal.aborted) routeUnavailable();
    } finally {
      if (!closed.signal.aborted) timer = setTimeout(() => { void refresh(); }, 60_000);
    }
  };
  void refresh();
}
