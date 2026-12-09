/**
 * Local BTC cohort history on the map's shared time axis. Each window starts at its first whole snapshot interval. Gaps break the line
 * and add nothing to its running value. A replay uses only intervals the recorder had fetched by its moment. The backend holds nine
 * days; opening this pane reads the cached aggregate, leaving provider sampling to the server.
 */
import { COHORT_CURVE_IDS, COHORT_LOCAL_PATH, type CohortId, type CohortLocal, type CohortNetRow, type CohortOpen } from '../../shared/cohort-open.ts';
import { el } from '../dom.ts';
import { clock } from '../format.ts';
import { helpButton } from '../help.ts';
import { hlTag, traderName } from '../hl-sides.ts';
import { t } from '../i18n.ts';
import { pageNow } from '../replay/clock.ts';
import type { Store } from '../store.ts';
import type { Palette } from '../theme.ts';
import { note, togglePanel, type Panel } from '../ui.ts';
import type { View } from '../view.ts';
import { chartFromWindow, cohortKey, knownCohorts, netWindow, pointAt, type CohortChart } from '../positions/cohort-net.ts';
import { cohortOpenView, cohortValue } from '../positions/cohort-net-view.ts';
import { readLocalCohorts, type CohortProblem } from '../positions/cohort-source.ts';
import { setText, TimePane } from './lower-panes.ts';

const REFRESH_MS = 60_000;
const NO_ROWS: readonly CohortNetRow[] = [];
type Summary = { snapshot: CohortOpen | null; message: string | null };
const colorOf = (id: CohortId, p: Palette): string =>
  id === 8 ? p.bid : id === 15 ? p.ask : id === 9 ? (p.dark ? '#76b6fe' : '#2467a8') : (p.dark ? '#d3a2ff' : '#723f9a');

export class CohortPane extends TimePane {
  #data: CohortLocal | null = null;
  #problem: CohortProblem | null = null;
  #attempt: AbortController | null = null;
  #nextRead = 0;
  #known: { raw: readonly CohortNetRow[]; visible: ReturnType<typeof knownCohorts> } | null = null;
  #memo: { rows: readonly CohortNetRow[]; first: number; end: number; chart: CohortChart | null } | null = null;
  #readout = el('span', { class: 'readout cohort-readout' });
  #status = el('div', { class: 'cohort-status', role: 'status', hidden: true });
  #unit = el('span');
  #labels = COHORT_CURVE_IDS.map(id => ({ id, root: el('span'), key: el('span', { class: 'key' }), text: el('span'), ink: '' }));
  #openButton = el('button', { type: 'button', textContent: t('Details'), ariaLabel: t('Opened in the last 24 hours'), tip: t('Opened in the last 24 hours'), onclick: () => this.openSummary(this.#openButton) });
  #historyButton = el('button', { type: 'button', textContent: t('History'), tip: t('Show all recorded BTC cohort history.'), onclick: () => {
    const now = pageNow(), rows = this.#rowsAt(now), [, end] = netWindow(rows, 0, now, now);
    if (end > 0) this.onHistory(rows[0]!.fromAsOf, rows[end - 1]!.asOf);
  } });
  #summary: Panel | null = null;
  #shownSummary: Summary | null = null;
  #summaryTimer: ReturnType<typeof setInterval> | undefined;
  #drawn = false;
  onHistory: (from: number, to: number) => void = () => {};

  constructor(host: HTMLElement, store: Store, view: View, private readonly mapFirst: () => boolean) {
    super(host, store, view, 'cohort');
    const title = t('Cohort net flow (BTC)');
    for (const label of this.#labels) label.root.append(label.key, label.text);
    this.#readout.append(this.#unit, ...this.#labels.map(label => label.root));
    this.head.append(el('strong', { textContent: title }), helpButton('cohort'), this.#readout, this.#historyButton, this.#openButton);
    this.root.append(this.#status);
  }

  #ensure(now: number): void {
    if (this.#attempt || now < this.#nextRead) return;
    const attempt = this.#attempt = new AbortController();
    this.#nextRead = now + REFRESH_MS;
    void readLocalCohorts(AbortSignal.any([attempt.signal, AbortSignal.timeout(8_000)])).then(answer => {
      if (attempt.signal.aborted) return;
      if (typeof answer === 'string') {
        this.#problem = answer;
        if (answer !== 'route') this.#data = null;
      } else {
        this.#data = answer;
        this.#problem = null;
      }
    }, () => { if (!attempt.signal.aborted) this.#problem = 'route'; }).finally(() => {
      if (this.#attempt === attempt) this.#attempt = null;
      if (!attempt.signal.aborted) { this.#syncSummary(); this.invalidate(); }
    });
  }

  #snapshot(): CohortOpen | null {
    const snapshot = this.#data?.snapshot;
    return snapshot && snapshot.fetchedAt <= pageNow() ? snapshot : null;
  }

  #rowsAt(now: number): readonly CohortNetRow[] {
    const raw = this.#data?.rows ?? NO_ROWS, kept = this.#known;
    if (!kept || kept.raw !== raw || now < kept.visible.from || now >= kept.visible.until) this.#known = { raw, visible: knownCohorts(raw, now) };
    return this.#known!.visible.rows;
  }

  /** The Chart shortcut opens these cards even when the history pane is hidden. Both readers share one fetch. */
  openSummary(anchor: HTMLElement): void {
    const state = this.#summaryContent();
    const panel = togglePanel(anchor, { title: t('Trader groups · last 24 hours'), width: 640, align: 'right', stays: true,
      onClose: () => {
        clearInterval(this.#summaryTimer);
        this.#summary = null;
        this.#shownSummary = null;
        this.#stopReadIfIdle();
      } }, (_tools, body) => this.#buildSummary(body, state));
    if (!panel) return;
    this.#summary = panel;
    this.#shownSummary = state;
    this.#ensure(Date.now());
    this.#summaryTimer = setInterval(() => this.#ensure(Date.now()), REFRESH_MS);
  }

  #summaryContent(): Summary { return { snapshot: this.#snapshot(), message: this.#sourceMessage() }; }

  #buildSummary(body: HTMLElement, { snapshot, message }: Summary): void {
    if (message) body.append(note(message));
    if (snapshot || !message) body.append(cohortOpenView(snapshot, null));
  }

  #syncSummary(): void {
    if (!this.#summary) return;
    const state = this.#summaryContent();
    if (state.snapshot === this.#shownSummary?.snapshot && state.message === this.#shownSummary?.message) return;
    this.#shownSummary = state;
    this.#summary.render((_tools, body) => this.#buildSummary(body, state));
  }

  replayChanged(): void { this.#syncSummary(); this.invalidate(); }

  closePaneSummary(): void {
    if (this.#summary?.anchor === this.#openButton) this.#summary.close();
  }

  #stopReadIfIdle(): void {
    if (this.#drawn || this.#summary || !this.#attempt) return;
    this.#attempt.abort(); this.#attempt = null; this.#nextRead = 0;
  }

  protected override undrawn(): void {
    this.#drawn = false;
    this.closePaneSummary();
    this.#stopReadIfIdle();
  }

  protected override draw(): void {
    this.#drawn = true;
    if (!this.mapFirst()) this.#ensure(Date.now());
    const now = pageNow(), rows = this.#rowsAt(now), view = this.view;
    const [first, end] = netWindow(rows, view.t0, view.t1, now);
    if (!this.#memo || this.#memo.rows !== rows || this.#memo.first !== first || this.#memo.end !== end) {
      this.#memo = { rows, first, end, chart: chartFromWindow(rows, first, end) };
    }
    if (this.#historyButton.disabled !== !rows.length) this.#historyButton.disabled = !rows.length;
    const chart = this.#memo.chart;
    if (this.#readout.hidden !== (chart === null)) this.#readout.hidden = chart === null;
    if (this.#status.hidden !== (chart !== null)) this.#status.hidden = chart !== null;
    if (!chart) { this.#message(); return; }
    this.#read(chart);
    this.#paint(chart);
  }

  #read(chart: CohortChart): void {
    const hover = this.store.state.hover, at = hover?.t;
    setText(this.#unit, chart.usual ? t('Usual 30-minute move') : 'USD');
    this.#labels.forEach((label, i) => {
      const { id, root, key, text } = label;
      const cohort = cohortKey(id), name = hlTag(cohort);
      const points = chart.lines[i]!.points;
      const value = at === undefined ? points.at(-1) : pointAt(points, at);
      const ink = colorOf(id, this.palette), title = traderName(cohort);
      if (label.ink !== ink) { label.ink = ink; key.style.color = ink; }
      if (root.title !== title) root.title = title;
      setText(text, `${name} ${value ? cohortValue(value.value, chart.usual) : '—'}`);
    });
  }

  #sourceMessage(): string | null {
    const p = this.#problem;
    return p === 'host' ? t('Add this host to HYPERTRACKER_COHORT_WEB_HOSTS on the server and restart it.')
      : p === 'disabled' ? t('Enable HyperTracker collection on your local server and restart it.')
      : p === 'route' ? t('Cannot reach {path} on Node. Check the reverse proxy and the running server version.', { path: COHORT_LOCAL_PATH })
      : !this.#data ? t('Loading…')
      : this.#data.failed ? t('The latest HyperTracker snapshot could not be read. Check your key and API usage.')
      : null;
  }

  #message(): void {
    setText(this.#status, this.#sourceMessage() ?? (!this.#data?.rows.length
      ? t('Waiting for two local BTC position snapshots to start the net flow chart.') : t('No BTC cohort flows in this time window.')));
  }

  #paint(chart: CohortChart): void {
    const { ctx, palette: p, view, h, plotW: pw } = this;
    const title = this.#data?.failed ? t('The latest HyperTracker snapshot could not be read. Check your key and API usage.') : clock(chart.to, true);
    if (this.#readout.title !== title) this.#readout.title = title;
    if (h < 16) return;
    const { low, high } = chart;
    const pad = (high - low || 1) * 0.12;
    const y = (n: number): number => 8 + (high + pad - n) / (high - low + 2 * pad) * (h - 16);
    this.scaleAt = row => cohortValue(high + pad - (row - 8) / Math.max(1, h - 16) * (high - low + 2 * pad), chart.usual);

    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, pw, h); ctx.clip();
    ctx.strokeStyle = p.muted; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(pw, y(0)); ctx.stroke();
    for (const { id, points } of chart.lines) {
      ctx.setLineDash(id === 9 ? [6, 2] : id === 7 ? [2, 2] : []);
      ctx.strokeStyle = colorOf(id, p); ctx.lineWidth = 1.6; ctx.beginPath();
      for (const point of points) {
        const x = view.xOf(point.t, pw), yy = y(point.value);
        if (point.start) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
      }
      ctx.stroke();
      const at = this.store.state.hover?.t, mark = at === undefined ? points.at(-1) : pointAt(points, at);
      if (mark) {
        ctx.fillStyle = colorOf(id, p); ctx.beginPath(); ctx.arc(view.xOf(mark.t, pw), y(mark.value), 2.7, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
    ctx.fillStyle = p.muted; ctx.textAlign = 'left';
    let last = -Infinity;
    for (const n of new Set([high, 0, low])) {
      const yy = y(n);
      if (yy - last < 12) continue;
      ctx.fillText(cohortValue(n, chart.usual), pw + 4, yy, this.w - pw - 8); last = yy;
    }
  }
}
