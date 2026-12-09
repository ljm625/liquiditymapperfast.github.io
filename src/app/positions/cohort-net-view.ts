import { COHORT_IDS, type CohortId, type CohortOpen } from '../../shared/cohort-open.ts';
import { el } from '../dom.ts';
import { clock, timeZone, usd, zoneName } from '../format.ts';
import { traderName, type HlRow } from '../hl-sides.ts';
import { t } from '../i18n.ts';
import { cohortAllShare, cohortKey, type CohortChart } from './cohort-net.ts';

const SVG = 'http://www.w3.org/2000/svg';
const LINE: Record<CohortId, string> = { 8: 'var(--bid)', 9: 'var(--gf-smart)', 7: 'var(--gf-large)', 6: 'var(--muted)', 15: 'var(--ask)' };
const percent = (n: number): string => `${Math.round(n * 100)}%`;
export const cohortValue = (value: number, usual: boolean): string => {
  const prefix = value === 0 ? '' : value > 0 ? '+' : '−';
  return usual ? `${prefix}${Math.abs(value).toFixed(1)}×` : `${prefix}$${usd(Math.abs(value))}`;
};

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

export function netFlowView(chart: CohortChart | null, snapshot: CohortOpen | null, all: HlRow | null): HTMLElement {
  const title = t('Cohort net flow (BTC)');
  const view = el('section', { class: 'gf-cohort' });
  view.append(el('h3', { textContent: title }));
  if (chart) {
    view.append(el('p', { class: 'gf-cohort-note', textContent: chart.usual
      ? t('Last 24 hours, in multiples of each group’s usual 30-minute move.')
      : t('Last 24 hours in USD while the usual-move baseline is unavailable.') }));
    view.append(netChart(chart, title));
  } else view.append(el('p', { class: 'gf-cohort-note', textContent: t('No recent group flow snapshots available.') }));

  view.append(cohortOpenView(snapshot, all));
  return view;
}

/** The snapshot cards are also read from the history pane's header. */
export function cohortOpenView(snapshot: CohortOpen | null, all: HlRow | null, heading = true): HTMLElement {
  const view = el('div', { class: 'gf-cohort-open' });
  const time = snapshot?.fetchedAt;
  if (heading) view.append(el('h4', { textContent: t('Opened in the last 24 hours') }));
  if (snapshot && time !== undefined) {
    view.append(el('p', { class: 'gf-cohort-note', textContent: `${clock(time, true)} ${zoneName(timeZone(), time)}` }));
    const cards = el('div', { class: 'gf-cohort-cards' });
    for (const [i, id] of COHORT_IDS.entries()) {
      const [long, short] = snapshot.sides[i]!, total = long + short;
      const share = total > 0 ? long / total : null;
      const own = snapshot.allSides?.[i], full = own && own[0] + own[1] > 0 ? own[0] / (own[0] + own[1]) : cohortAllShare(id, all);
      const words = share === null ? '—' : t('{share} long', { share: percent(share) });
      const bar = el('div', { class: 'gf-cohort-bar' });
      if (share !== null) {
        const portion = el('span', {}); portion.style.width = percent(share);
        bar.append(portion);
      } else bar.classList.add('empty');
      cards.append(el('div', { class: 'gf-cohort-card' },
        el('b', { textContent: traderName(cohortKey(id)) }), bar,
        el('div', { textContent: full === null ? words : `${words} · ${t('All positions: {share}', { share: percent(full) })}` }),
        el('small', { textContent: t('${long} long · ${short} short', { long: usd(long), short: usd(short) }) })));
    }
    view.append(cards);
  } else view.append(el('p', { class: 'gf-cohort-note', textContent: t('No recent opened-position snapshot available.') }));
  return view;
}

function netChart(chart: CohortChart, title: string): HTMLElement {
  const { lines, from, to, usual, low: min, high: max } = chart;
  const pad = (max - min || 1) * 0.09;
  const x = (time: number): number => 12 + (time - from) / (to - from) * 466;
  const y = (value: number): number => 14 + (max + pad - value) / (max - min + 2 * pad) * 128;
  const plot = svg('svg', { viewBox: '0 0 550 168', role: 'img', 'aria-label': title, class: 'gf-cohort-plot' });
  for (let i = 0; i <= 4; i++) {
    const time = from + (to - from) * i / 4, at = x(time);
    plot.append(svg('line', { x1: at, x2: at, y1: 14, y2: 142, class: 'gf-cohort-grid' }));
    const label = svg('text', { x: at, y: 157, 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle' });
    label.textContent = clock(time); plot.append(label);
  }
  plot.append(svg('line', { x1: 12, x2: 478, y1: y(0), y2: y(0), class: 'gf-cohort-zero' }));
  for (const value of new Set([min, 0, max])) {
    const label = svg('text', { x: 486, y: y(value), 'dominant-baseline': 'middle' });
    label.textContent = cohortValue(value, usual); plot.append(label);
  }
  const legend = el('div', { class: 'gf-cohort-legend' });
  for (const { id, points } of lines) {
    const last = points.at(-1);
    if (!last) continue;
    const path = points.map(p => `${p.start ? 'M' : 'L'}${x(p.t).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ');
    plot.append(svg('path', { d: path, stroke: LINE[id], 'stroke-width': 1.8, fill: 'none', 'vector-effect': 'non-scaling-stroke' }));
    const key = el('span', { class: 'gf-cohort-key', textContent: `${traderName(cohortKey(id))} ${cohortValue(last.value, usual)}` });
    key.style.borderColor = LINE[id]; legend.append(key);
  }
  return el('div', {}, plot, legend);
}
