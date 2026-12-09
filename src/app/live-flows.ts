/**
 * Live flows ("Market orders by group", CONTRACT-live-flows.md): what each HyperTracker group of wallets buys and sells at market on
 * Hyperliquid (BTC), minute by minute. Pure strict parsing, deduplicated minute/hour merging, per-candle bucketing with incremental tail
 * caching, table/card/Range formatting, and the zero-DOM `LiveFlows` reader class.
 *
 * BTC only, Plus only (same gate, secret links and refusals as group-flows.ts), asked only while the Positions pane's Market orders view
 * is shown and visible. One request at a time, newest day first, at most 8 day files held.
 */
import { PNL_BANDS, SIZE_BANDS, hlName } from './hl-sides.ts';
import { flowBandOrder, type FlowSplit } from './group-flows.ts';
import { isRefusal, type LiqAnswer, type LiqFetch } from './liq-history.ts';
import { clock, spanClock } from './format.ts';
import { t, tn } from './i18n.ts';
import type { InfoColor, InfoLine } from './infobox.ts';
import type { Palette } from './theme.ts';
import { tableInk, type TableCell } from './panes/pane-table.ts';
import { anomalies, type HighlightOptions } from './anomaly.ts';
import { BALANCED_RATIO } from './mirror.ts';
import type { PositionsGroup } from './positions/model.ts';
import type { RangeSelection } from './range/selection.ts';
import type { RangeLine } from './range/stats.ts';
import { durationText } from './range/oi-lines.ts';
import { amount, figure, inCoins, signedAmount, signedFigure, unitName } from './units.ts';

/** `[longOpened, longClosed, shortOpened, shortClosed, buyUnknown, sellUnknown]` in whole USD (or coins when converted per row). */
export type LiveCell = readonly [number, number, number, number, number, number];
export const ZERO_CELL: LiveCell = Object.freeze([0, 0, 0, 0, 0, 0] as const);

/** One minute row or one UTC-hour rollup row. */
export interface LiveFlowRow {
  t: number;
  coverMs: number;
  price: number;
  all: LiveCell;
  pnl: readonly LiveCell[];
  pnlOther: LiveCell;
  size: readonly LiveCell[];
  sizeOther: LiveCell;
  makers: LiveCell | null;
}

export interface LiveFlowTail { at: number; since: number | null; rows: LiveFlowRow[] }
export interface LiveFlowDay { day: string; dayStart: number; rows: LiveFlowRow[] }
export interface LiveFlowRollup { rows: LiveFlowRow[] }

export type LiveFlowPick =
  | { kind: 'preset'; group: PositionsGroup }
  | { kind: 'band'; split: FlowSplit; key: string; index: number }
  | { kind: 'other'; split: FlowSplit };

/** One chart candle of market orders for the picked group. */
export interface LiveFlowBar {
  t: number;
  coverMs: number;
  coverShare: number;
  partial: boolean;
  usd: LiveCell;
  coin: LiveCell;
  bought: number;
  sold: number;
  net: number;
  boughtCoin: number;
  soldCoin: number;
  netCoin: number;
}

/** One row of the Market orders table at a candle. */
export interface LiveFlowTableRow {
  name: string;
  pick: LiveFlowPick | null;
  bought: number;
  sold: number;
  net: number;
  boughtCoin: number;
  soldCoin: number;
  netCoin: number;
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Refresh clocks, failure backoff, bounded day cache and short-candle cap. */
export const LIVE_FLOW_TAIL_MS = 60_000;
export const LIVE_FLOW_TODAY_MS = 5 * 60_000;
export const LIVE_FLOW_ROLLUP_MS = 15 * 60_000;
export const LIVE_FLOW_FAILED_MS = 60_000;
export const LIVE_FLOW_RETRY_MIN_MS = 5_000;
export const LIVE_FLOW_RETRY_MAX_MS = 10 * 60_000;
export const LIVE_FLOW_DAYS_KEPT = 8;
export const LIVE_FLOW_SHORT_MAX_DAYS = 3;

const CELL_NAMES = ['longOpened', 'longClosed', 'shortOpened', 'shortClosed', 'buyUnknown', 'sellUnknown'] as const;
const PNL_IDS = PNL_BANDS.map(b => b.id);
const SIZE_IDS = SIZE_BANDS.map(b => b.id);
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface LiveFlowUrls { tail: string; day: (day: string) => string; rollup: string }

/** The service's live-flow files beside its levels file (`…/v1/btc/liquidations.json` → `…/v1/plus/btc/live-flows…`). */
export function liveFlowUrls(levelsUrl: string): LiveFlowUrls | null {
  const m = /^(.*)\/v1\/([a-z0-9]+)\/liquidations\.json$/.exec(levelsUrl);
  if (!m) return null;
  const base = `${m[1]}/v1/plus/${m[2]}`;
  return {
    tail: `${base}/live-flows.json`,
    day: day => `${base}/live-flows/${day}.json`,
    rollup: `${base}/live-flows-1h.json`,
  };
}

/** UTC `YYYY-MM-DD` for epoch ms. */
export function utcDayName(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/** Strict UTC `YYYY-MM-DD` → epoch ms at 00:00Z, or null on invalid calendar date. */
export function parseUtcDay(day: string): number | null {
  const m = DAY_RE.exec(day);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, da);
  return Number.isFinite(ms) && utcDayName(ms) === day ? ms : null;
}

/* --------------------------------------------------------------- parsing -- */

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sameList = (raw: unknown, want: readonly (string | number)[]): boolean =>
  Array.isArray(raw) && raw.length === want.length && raw.every((v, i) => v === want[i]);

function parseCell(raw: unknown): LiveCell | null {
  if (raw === 0) return ZERO_CELL;
  if (!Array.isArray(raw) || (raw.length !== 4 && raw.length !== 6)) return null;
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (!isNum(v) || v < 0) return null;
  }
  return raw.length === 4
    ? [raw[0] as number, raw[1] as number, raw[2] as number, raw[3] as number, 0, 0]
    : [raw[0] as number, raw[1] as number, raw[2] as number, raw[3] as number, raw[4] as number, raw[5] as number];
}

function parseCellArray(raw: unknown): LiveCell[] | null {
  if (!Array.isArray(raw) || raw.length !== 8) return null;
  const out: LiveCell[] = [];
  for (let i = 0; i < 8; i++) {
    const c = parseCell(raw[i]);
    if (!c) return null;
    out.push(c);
  }
  return out;
}

function parseRows(raw: unknown, stepMs: number, minT = -Infinity, maxT = Infinity): LiveFlowRow[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LiveFlowRow[] = [];
  let prevT = -Infinity;
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 9) return null;
    const tVal = entry[0], coverMs = entry[1], price = entry[2];
    if (!isNum(tVal) || tVal < 0 || tVal % stepMs !== 0 || !(tVal > prevT) || tVal < minT || tVal >= maxT) return null;
    if (!isNum(coverMs) || coverMs < 0 || coverMs > stepMs) return null;
    if (!isNum(price) || price < 0) return null;
    const all = parseCell(entry[3]);
    const pnl = parseCellArray(entry[4]);
    const pnlOther = parseCell(entry[5]);
    const size = parseCellArray(entry[6]);
    const sizeOther = parseCell(entry[7]);
    const makers = entry[8] === null ? null : parseCell(entry[8]);
    if (!all || !pnl || !pnlOther || !size || !sizeOther || (entry[8] !== null && !makers)) return null;
    prevT = tVal;
    out.push({ t: tVal, coverMs, price, all, pnl, pnlOther, size, sizeOther, makers });
  }
  return out;
}

function checkHeader(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const file = raw as Record<string, unknown>;
  if (file.v !== 1 || file.coin !== 'BTC') return null;
  if (!sameList(file.cell, CELL_NAMES) || !sameList(file.pnl, PNL_IDS) || !sameList(file.size, SIZE_IDS)) return null;
  return file;
}

/** Strict parser for `live-flows.json` (tail). Any bad field or row refuses the whole file. */
export function readLiveFlowTail(raw: unknown): LiveFlowTail | null {
  const file = checkHeader(raw);
  if (!file) return null;
  const at = file.at, since = file.since;
  if (!isNum(at) || at < 0) return null;
  const sinceVal = since === null ? null : isNum(since) && since >= 0 && since % MIN === 0 ? since : undefined;
  if (sinceVal === undefined) return null;
  const rows = parseRows(file.rows, MIN);
  if (!rows) return null;
  return { at, since: sinceVal, rows };
}

/** Strict parser for `live-flows/<YYYY-MM-DD>.json`. Any bad field or row refuses the whole file. */
export function readLiveFlowDay(raw: unknown, expectedDay?: string): LiveFlowDay | null {
  const file = checkHeader(raw);
  if (!file || typeof file.day !== 'string') return null;
  const dayStart = parseUtcDay(file.day);
  if (dayStart === null || (expectedDay !== undefined && file.day !== expectedDay)) return null;
  const rows = parseRows(file.rows, MIN, dayStart, dayStart + DAY);
  if (!rows) return null;
  return { day: file.day, dayStart, rows };
}

/** Strict parser for `live-flows-1h.json`. Any bad field or row refuses the whole file. */
export function readLiveFlowRollup(raw: unknown): LiveFlowRollup | null {
  const file = checkHeader(raw);
  if (!file || file.hours !== 1) return null;
  const rows = parseRows(file.rows, HOUR);
  if (!rows) return null;
  return { rows };
}

/* ------------------------------------------------------------ arithmetic -- */

/** Market buys: longOpened + shortClosed + buyUnknown. */
export const cellBought = (c: LiveCell): number => c[0] + c[3] + c[4];
/** Market sells: longClosed + shortOpened + sellUnknown. */
export const cellSold = (c: LiveCell): number => c[1] + c[2] + c[5];
/** Net market buying (positive = bought more, negative = sold more). */
export const cellNet = (c: LiveCell): number => cellBought(c) - cellSold(c);

/** Stable cache key for a group pick. */
export function liveFlowPickKey(pick: LiveFlowPick): string {
  if (pick.kind === 'preset') return `p:${pick.group}`;
  if (pick.kind === 'band') return `b:${pick.split}:${pick.key}:${pick.index}`;
  return `o:${pick.split}`;
}

/** Whether two group picks refer to the same group. */
export function sameLiveFlowPick(a: LiveFlowPick | null, b: LiveFlowPick | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return liveFlowPickKey(a) === liveFlowPickKey(b);
}

/** Extract the 6-tuple USD cell for `pick` from one row. `other` folds `makers` if non-null so the split rows always sum to Everyone. */
export function cellOfGroup(row: LiveFlowRow, pick: LiveFlowPick): LiveCell {
  if (pick.kind === 'preset') {
    if (pick.group === 'all') return row.all;
    const from = pick.group === 'profitable' ? 0 : 4;
    let u0 = 0, u1 = 0, u2 = 0, u3 = 0, u4 = 0, u5 = 0;
    for (let i = from; i < from + 4; i++) {
      const c = row.pnl[i]!;
      u0 += c[0]; u1 += c[1]; u2 += c[2]; u3 += c[3]; u4 += c[4]; u5 += c[5];
    }
    return [u0, u1, u2, u3, u4, u5];
  }
  if (pick.kind === 'band') return (pick.split === 'pnl' ? row.pnl : row.size)[pick.index]!;
  const other = pick.split === 'pnl' ? row.pnlOther : row.sizeOther;
  const m = row.makers;
  if (!m) return other;
  return [other[0] + m[0], other[1] + m[1], other[2] + m[2], other[3] + m[3], other[4] + m[4], other[5] + m[5]];
}

/**
 * Merge day-file minutes and tail minutes without double-counting: a minute from the tail replaces the same minute of a day file.
 * In a replay (`replayAt !== null`), only whole minutes that ended by `replayAt` are kept (and never an unfinished tail minute).
 */
export function mergeLiveMinutes(
  dayRows: readonly LiveFlowRow[],
  tailRows: readonly LiveFlowRow[],
  replayAt: number | null = null,
  tailAt: number | null = null,
): LiveFlowRow[] {
  const byT = new Map<number, LiveFlowRow>();
  for (const r of dayRows) {
    if (replayAt !== null && r.t + MIN > replayAt) continue;
    byT.set(r.t, r);
  }
  for (const r of tailRows) {
    if (replayAt !== null) {
      if (r.t + MIN > replayAt) continue;
      if (tailAt !== null && r.t + MIN > tailAt) continue;
    }
    byT.set(r.t, r);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

export interface LiveFlowDataView {
  readonly dayRows: readonly LiveFlowRow[];
  readonly tailRows: readonly LiveFlowRow[];
  readonly tailAt: number | null;
  readonly rollupRows: readonly LiveFlowRow[];
}

/**
 * Merge minutes and hourly rollup rows for candles of length `tfMs` without ever counting a minute twice:
 * - For `tfMs < HOUR`: day files + tail (tail replaces day file for the same minute).
 * - For `tfMs >= HOUR`: per UTC hour, use the held minutes when they cover at least as much of that hour as the rollup row (or when no
 *   rollup row exists), otherwise use the rollup row alone — never both.
 * - In a replay (`replayAt !== null`): only whole minutes and whole hours ending by `replayAt`.
 */
export function mergeLiveRowsForTf(data: LiveFlowDataView, tfMs: number, replayAt: number | null = null): LiveFlowRow[] {
  const mins = mergeLiveMinutes(data.dayRows, data.tailRows, replayAt, data.tailAt);
  if (tfMs < HOUR || !data.rollupRows.length) return mins;
  const minByHour = new Map<number, { rows: LiveFlowRow[]; coverMs: number }>();
  for (const r of mins) {
    const h = Math.floor(r.t / HOUR) * HOUR;
    let bucket = minByHour.get(h);
    if (!bucket) { bucket = { rows: [], coverMs: 0 }; minByHour.set(h, bucket); }
    bucket.rows.push(r);
    bucket.coverMs += r.coverMs;
  }
  const rollupByHour = new Map<number, LiveFlowRow>();
  for (const r of data.rollupRows) {
    if (replayAt !== null && r.t + HOUR > replayAt) continue;
    rollupByHour.set(r.t, r);
  }
  const hours = new Set<number>([...minByHour.keys(), ...rollupByHour.keys()]);
  const out: LiveFlowRow[] = [];
  for (const h of [...hours].sort((a, b) => a - b)) {
    const m = minByHour.get(h), hr = rollupByHour.get(h);
    if (m && (!hr || m.coverMs >= hr.coverMs)) out.push(...m.rows);
    else if (hr) out.push(hr);
  }
  return out;
}

/** Sum rows falling in candle `[start, start + tfMs)` for `pick`. Coins convert each row's USD over its own price before summing. */
export function buildLiveFlowBar(start: number, tfMs: number, rows: readonly LiveFlowRow[], pick: LiveFlowPick): LiveFlowBar | null {
  let coverMs = 0;
  let u0 = 0, u1 = 0, u2 = 0, u3 = 0, u4 = 0, u5 = 0;
  let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0;
  for (const r of rows) {
    coverMs += r.coverMs;
    const cell = cellOfGroup(r, pick);
    u0 += cell[0]; u1 += cell[1]; u2 += cell[2]; u3 += cell[3]; u4 += cell[4]; u5 += cell[5];
    if (r.price > 0) {
      const inv = 1 / r.price;
      c0 += cell[0] * inv; c1 += cell[1] * inv; c2 += cell[2] * inv;
      c3 += cell[3] * inv; c4 += cell[4] * inv; c5 += cell[5] * inv;
    }
  }
  if (!(coverMs > 0)) return null;
  const clampedCover = Math.min(tfMs, coverMs);
  const usd: LiveCell = [u0, u1, u2, u3, u4, u5];
  const coin: LiveCell = [c0, c1, c2, c3, c4, c5];
  const bought = cellBought(usd), sold = cellSold(usd);
  const boughtCoin = cellBought(coin), soldCoin = cellSold(coin);
  return {
    t: start,
    coverMs: clampedCover,
    coverShare: clampedCover / tfMs,
    partial: clampedCover < tfMs,
    usd,
    coin,
    bought,
    sold,
    net: bought - sold,
    boughtCoin,
    soldCoin,
    netCoin: boughtCoin - soldCoin,
  };
}

/** Group `rows` (already deduplicated for `tfMs`) into sorted candles in `[from, to)`. */
export function buildLiveFlowBars(rows: readonly LiveFlowRow[], tfMs: number, pick: LiveFlowPick, from = -Infinity, to = Infinity): LiveFlowBar[] {
  const buckets = new Map<number, LiveFlowRow[]>();
  for (const r of rows) {
    const start = Math.floor(r.t / tfMs) * tfMs;
    if (start < from || start >= to) continue;
    let list = buckets.get(start);
    if (!list) { list = []; buckets.set(start, list); }
    list.push(r);
  }
  const out: LiveFlowBar[] = [];
  for (const start of [...buckets.keys()].sort((a, b) => a - b)) {
    const bar = buildLiveFlowBar(start, tfMs, buckets.get(start)!, pick);
    if (bar) out.push(bar);
  }
  return out;
}

/** Rows of `data` contributing to the single candle `[candleT, candleT + tfMs)`. */
export function liveFlowRowsAtCandle(data: LiveFlowDataView, candleT: number, tfMs: number, replayAt: number | null = null): LiveFlowRow[] {
  const end = candleT + tfMs;
  return mergeLiveRowsForTf(data, tfMs, replayAt).filter(r => r.t >= candleT && r.t < end);
}

/**
 * Per-candle bar cache keyed by `(historyVersion, tailVersion, pick, tfMs, aligned candle bounds, replayAt)`.
 * On a single tail tick (`tailVersion === prev + 1` with unchanged history), closed candles before `tailChangedFrom` keep their exact
 * object references and only the affected open candle(s) are rebuilt.
 */
export interface LiveFlowCacheQuery {
  historyVersion: number;
  tailVersion: number;
  tailChangedFrom: number;
  pick: LiveFlowPick;
  tfMs: number;
  t0: number;
  t1: number;
  replayAt: number | null;
}

export class LiveFlowCandleCache {
  #held: {
    historyVersion: number;
    tailVersion: number;
    pickKey: string;
    tfMs: number;
    from: number;
    to: number;
    replayAt: number | null;
    bars: LiveFlowBar[];
  } | null = null;
  #lastRebuilt = 0;

  /** Number of candles rebuilt on the most recent `get` call (0 on a cache hit, 1 on a typical live tail tick). */
  get lastRebuilt(): number { return this.#lastRebuilt; }

  clear(): void { this.#held = null; this.#lastRebuilt = 0; }

  get(q: LiveFlowCacheQuery, data: LiveFlowDataView): readonly LiveFlowBar[] {
    const pk = liveFlowPickKey(q.pick);
    const from = Math.floor(q.t0 / q.tfMs) * q.tfMs;
    const to = Math.ceil(q.t1 / q.tfMs) * q.tfMs;
    const held = this.#held;
    const sameFrame = held !== null
      && held.historyVersion === q.historyVersion
      && held.pickKey === pk
      && held.tfMs === q.tfMs
      && held.from === from
      && held.to === to
      && held.replayAt === q.replayAt;

    if (sameFrame && held.tailVersion === q.tailVersion) {
      this.#lastRebuilt = 0;
      return held.bars;
    }

    if (sameFrame && q.replayAt === null && q.tailVersion === held.tailVersion + 1) {
      if (!Number.isFinite(q.tailChangedFrom)) {
        held.tailVersion = q.tailVersion;
        this.#lastRebuilt = 0;
        return held.bars;
      }
      const rebuildFrom = Math.max(from, Math.floor(q.tailChangedFrom / q.tfMs) * q.tfMs);
      if (rebuildFrom >= to) {
        held.tailVersion = q.tailVersion;
        this.#lastRebuilt = 0;
        return held.bars;
      }
      const kept = held.bars.filter(b => b.t < rebuildFrom);
      const rows = mergeLiveRowsForTf(data, q.tfMs, null);
      const fresh = buildLiveFlowBars(rows, q.tfMs, q.pick, rebuildFrom, to);
      const bars = kept.concat(fresh);
      this.#held = { ...held, tailVersion: q.tailVersion, bars };
      this.#lastRebuilt = fresh.length;
      return bars;
    }

    const rows = mergeLiveRowsForTf(data, q.tfMs, q.replayAt);
    const bars = buildLiveFlowBars(rows, q.tfMs, q.pick, from, to);
    this.#held = { historyVersion: q.historyVersion, tailVersion: q.tailVersion, pickKey: pk, tfMs: q.tfMs, from, to, replayAt: q.replayAt, bars };
    this.#lastRebuilt = bars.length;
    return bars;
  }
}

/* ----------------------------------------------------- words, table, card -- */

/** Group display name: `+PnL`, `−PnL`, `Everyone`, a HyperTracker band name, or `No group`. */
export function liveFlowGroupName(pick: LiveFlowPick): string {
  if (pick.kind === 'preset') {
    return pick.group === 'profitable' ? t('+PnL') : pick.group === 'losing' ? t('−PnL') : t('Everyone');
  }
  if (pick.kind === 'band') return hlName(pick.key);
  return t('No group');
}

/** Pane header title in Market orders view, naming the picked group when one is chosen. */
export function liveFlowTitle(pick: LiveFlowPick): string {
  if (pick.kind === 'preset') {
    return pick.group === 'profitable'
      ? t('+PnL traders\' market orders')
      : pick.group === 'losing'
        ? t('−PnL traders\' market orders')
        : t('Everyone\'s market orders');
  }
  if (pick.kind === 'band') return t('{group}: market orders', { group: hlName(pick.key) });
  return t('No group: market orders');
}

/**
 * The candles whose net stands out from the ones before them (the page's Highlights rule, on sizes whatever the side): the only ones drawn in
 * the sides' colours. A candle recorded in part is no baseline for another, and is itself judged on what it holds so far.
 */
export function unusualFlow(bars: readonly LiveFlowBar[], value: (b: LiveFlowBar) => number, opts: Pick<HighlightOptions, 'length' | 'mult'>): Set<number> {
  const { threshold } = anomalies(bars.map(b => b.partial ? NaN : Math.abs(value(b))), opts);
  return new Set(bars.filter((b, i) => Math.abs(value(b)) > threshold[i]!).map(b => b.t));
}

/** The pane's one sentence: what the group did on balance in the candle read. */
export function liveFlowHeadline(bar: LiveFlowBar, pick: LiveFlowPick, unusual: boolean, coins = inCoins()): string {
  const group = liveFlowGroupName(pick);
  const bought = coins ? bar.boughtCoin : bar.bought, sold = coins ? bar.soldCoin : bar.sold, net = Math.abs(bought - sold);
  const lean = flowLean(bar);
  const said = lean > 0 ? t('{group}: {amount} more bought than sold', { group, amount: amount(net) })
    : lean < 0 ? t('{group}: {amount} more sold than bought', { group, amount: amount(net) })
      : t('{group}: bought and sold about even', { group });
  return unusual && lean !== 0 ? `${said} · ${t('unusually large')}` : said;
}

/** Which side led a candle: 1 bought, -1 sold, 0 about even. */
export function flowLean(bar: Pick<LiveFlowBar, 'bought' | 'sold'>): -1 | 0 | 1 {
  const hi = Math.max(bar.bought, bar.sold), lo = Math.min(bar.bought, bar.sold);
  return hi === 0 || hi < lo * BALANCED_RATIO ? 0 : bar.bought > bar.sold ? 1 : -1;
}

/** Whole-percent share recorded for a partial candle (1..99, never 0% or 100% when partially covered). */
export function recordedPct(share: number): number {
  return Math.max(1, Math.min(99, Math.round(share * 100)));
}

/** Two-sided colour for an InfoLine value: buy colour positive, sell colour negative, plain text on a tie. */
export const liveFlowInfoColor = (value: number): InfoColor => value > 0 ? 'below' : value < 0 ? 'above' : 'text';

/**
 * The table rows for one candle: the 8 bands of `split` in the Groups panel's order plus "No group", capped to `cap` with the remainder
 * summed into the last row so the returned rows always add up to Everyone.
 */
export function liveFlowTableRows(candleRows: readonly LiveFlowRow[], split: FlowSplit, cap: number): LiveFlowTableRow[] {
  if (cap < 1) return [];
  const order = flowBandOrder(split);
  const picks: { name: string; pick: LiveFlowPick }[] = [
    ...order.map(b => ({ name: hlName(b.key), pick: { kind: 'band', split, key: b.key, index: b.index } as LiveFlowPick })),
    { name: t('No group'), pick: { kind: 'other', split } },
  ];
  const full: LiveFlowTableRow[] = picks.map(({ name, pick }) => {
    let bought = 0, sold = 0, boughtCoin = 0, soldCoin = 0;
    for (const r of candleRows) {
      const c = cellOfGroup(r, pick);
      const b = cellBought(c), s = cellSold(c);
      bought += b; sold += s;
      if (r.price > 0) { boughtCoin += b / r.price; soldCoin += s / r.price; }
    }
    return { name, pick, bought, sold, net: bought - sold, boughtCoin, soldCoin, netCoin: boughtCoin - soldCoin };
  });
  if (full.length <= cap) return full;
  const shown = full.slice(0, cap - 1), rest = full.slice(cap - 1);
  let bought = 0, sold = 0, boughtCoin = 0, soldCoin = 0;
  for (const r of rest) { bought += r.bought; sold += r.sold; boughtCoin += r.boughtCoin; soldCoin += r.soldCoin; }
  return [...shown, {
    name: tn(rest.length, '{n} other', '{n} others'),
    pick: null,
    bought,
    sold,
    net: bought - sold,
    boughtCoin,
    soldCoin,
    netCoin: boughtCoin - soldCoin,
  }];
}

/** Format `LiveFlowTableRow`s into `PaneTable` cells: Name, Bought (buy colour), Sold (sell colour), Net (sign colour, neutral on tie). */
export function liveFlowTableCells(rows: readonly LiveFlowTableRow[], p: Pick<Palette, 'bid' | 'ask' | 'text' | 'muted'>, coins = inCoins()): TableCell[][] {
  const buyInk = tableInk(p.bid, p), sellInk = tableInk(p.ask, p);
  return rows.map(r => {
    const b = coins ? r.boughtCoin : r.bought;
    const s = coins ? r.soldCoin : r.sold;
    const net = coins ? r.netCoin : r.net;
    return [
      { text: r.name },
      { text: figure(b), color: b > 0 ? buyInk : p.muted },
      { text: figure(s), color: s > 0 ? sellInk : p.muted },
      { text: signedFigure(net), color: net > 0 ? buyInk : net < 0 ? sellInk : undefined },
    ];
  });
}

/** Table foot for a candle: time, units, and the share recorded when not all. */
export function liveFlowTableFoot(bar: Pick<LiveFlowBar, 't' | 'partial' | 'coverShare'>, hovered: boolean): string {
  const when = hovered ? clock(bar.t, true) : `${t('newest')} ${clock(bar.t)}`;
  const unit = unitName();
  return bar.partial ? `${when} · ${unit} · ${t('{share}% recorded', { share: recordedPct(bar.coverShare) })}` : `${when} · ${unit}`;
}

function unknownText(bu: number, su: number): string {
  if (bu > 0 && su > 0) return t('{bought} bought · {sold} sold', { bought: amount(bu), sold: amount(su) });
  if (bu > 0) return t('{bought} bought', { bought: amount(bu) });
  return t('{sold} sold', { sold: amount(su) });
}

function cellValues(bar: LiveFlowBar, coins: boolean): { bought: number; sold: number; net: number; lo: number; lc: number; so: number; sc: number; bu: number; su: number } {
  const c = coins ? bar.coin : bar.usd;
  return {
    bought: coins ? bar.boughtCoin : bar.bought,
    sold: coins ? bar.soldCoin : bar.sold,
    net: coins ? bar.netCoin : bar.net,
    lo: c[0], lc: c[1], so: c[2], sc: c[3], bu: c[4], su: c[5],
  };
}

/**
 * Hover card lines for a candle when no table fits (or Table is off): group, time, Bought, Sold, Net, and the four estimated parts
 * (`≈ Opened longs / Closed shorts / Opened shorts / Closed longs`) plus `Not known` when non-zero.
 */
export function liveFlowCardLines(bar: LiveFlowBar, pick: LiveFlowPick, tfName: string, coins = inCoins()): InfoLine[] {
  const v = cellValues(bar, coins);
  const lines: InfoLine[] = [
    { text: liveFlowGroupName(pick), bold: true },
    { label: t('Candle'), text: tfName ? `${clock(bar.t, true)} · ${tfName}` : clock(bar.t, true) },
  ];
  if (bar.partial) lines.push({ label: t('Recorded'), text: t('{share}% of the candle', { share: recordedPct(bar.coverShare) }), color: 'muted' });
  lines.push(
    { label: t('Bought'), text: amount(v.bought), color: v.bought > 0 ? 'below' : 'text', rule: true },
    { label: t('Sold'), text: amount(v.sold), color: v.sold > 0 ? 'above' : 'text' },
    { label: t('Net'), text: signedAmount(v.net), color: liveFlowInfoColor(v.net), bold: true },
    { label: t('≈ Opened longs'), text: amount(v.lo), color: v.lo > 0 ? 'below' : 'muted', rule: true },
    { label: t('≈ Closed shorts'), text: amount(v.sc), color: v.sc > 0 ? 'below' : 'muted' },
    { label: t('≈ Opened shorts'), text: amount(v.so), color: v.so > 0 ? 'above' : 'muted' },
    { label: t('≈ Closed longs'), text: amount(v.lc), color: v.lc > 0 ? 'above' : 'muted' },
  );
  if (v.bu > 0 || v.su > 0) lines.push({ label: t('Not known'), text: unknownText(v.bu, v.su), color: 'muted' });
  return lines;
}

/**
 * Lines drawn under the table's rows for the group shown, plus progressively shorter fallbacks for short panes (`briefs`).
 * In tall panes every line appears; in short panes the concise brief still appears and the full card shows on hover.
 */
export function liveFlowTableSummary(bar: LiveFlowBar | null, pick: LiveFlowPick, coins = inCoins()): { lines: InfoLine[]; briefs: InfoLine[][] } {
  if (!bar) return { lines: [], briefs: [] };
  const v = cellValues(bar, coins);
  const name = liveFlowGroupName(pick);
  const netTone = liveFlowInfoColor(v.net);
  const head: InfoLine = { text: name, bold: true };
  const boughtLine: InfoLine = { label: t('Bought'), text: amount(v.bought), color: v.bought > 0 ? 'below' : 'text' };
  const soldLine: InfoLine = { label: t('Sold'), text: amount(v.sold), color: v.sold > 0 ? 'above' : 'text' };
  const netLine: InfoLine = { label: t('Net'), text: signedAmount(v.net), color: netTone, bold: true };
  const parts: InfoLine[] = [
    { label: t('≈ Opened longs'), text: amount(v.lo), color: v.lo > 0 ? 'below' : 'muted', rule: true },
    { label: t('≈ Closed shorts'), text: amount(v.sc), color: v.sc > 0 ? 'below' : 'muted' },
    { label: t('≈ Opened shorts'), text: amount(v.so), color: v.so > 0 ? 'above' : 'muted' },
    { label: t('≈ Closed longs'), text: amount(v.lc), color: v.lc > 0 ? 'above' : 'muted' },
  ];
  const unk: InfoLine[] = v.bu > 0 || v.su > 0 ? [{ label: t('Not known'), text: unknownText(v.bu, v.su), color: 'muted' }] : [];
  const lines: InfoLine[] = [head, boughtLine, soldLine, netLine, ...parts, ...unk];
  const compactNet: InfoLine = { label: name, text: signedAmount(v.net), color: netTone, bold: true };
  const compactSplit: InfoLine = { label: t('Bought / sold'), text: `${amount(v.bought)} / ${amount(v.sold)}` };
  const briefs: InfoLine[][] = [
    [compactNet, compactSplit, ...parts, ...unk],
    [compactNet, compactSplit],
    [compactNet],
  ];
  return { lines, briefs };
}

/* ----------------------------------------------------------- Range tool -- */

export interface LiveFlowRangeHeld {
  key: string;
  pick: LiveFlowPick;
  tfMs: number;
  tfName: string;
  bars: readonly LiveFlowBar[];
  since: number | null;
  replayAt: number | null;
  capped: boolean;
}

export interface LiveFlowStretch {
  t0: number;
  t1: number;
  bars: number;
  expectedBars: number;
  coverMs: number;
  expectedMs: number;
  coverShare: number;
  usd: LiveCell;
  coin: LiveCell;
  bought: number;
  sold: number;
  net: number;
  boughtCoin: number;
  soldCoin: number;
  netCoin: number;
}

/** Sum the drawn bars starting inside `sel` (cut at `replayAt` during a replay). */
export function liveFlowStretch(held: Pick<LiveFlowRangeHeld, 'bars' | 'tfMs' | 'replayAt'>, sel: Pick<RangeSelection, 't0' | 't1'>): LiveFlowStretch {
  const end = held.replayAt !== null ? Math.min(sel.t1, held.replayAt) : sel.t1;
  const tf = held.tfMs;
  const firstSlot = Math.ceil(sel.t0 / tf) * tf;
  const expectedBars = end > firstSlot ? Math.ceil((end - firstSlot) / tf) : 0;
  let bars = 0, coverMs = 0;
  let u0 = 0, u1 = 0, u2 = 0, u3 = 0, u4 = 0, u5 = 0;
  let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0;
  for (const b of held.bars) {
    if (b.t < sel.t0 || b.t >= end) continue;
    bars++;
    coverMs += b.coverMs;
    u0 += b.usd[0]; u1 += b.usd[1]; u2 += b.usd[2]; u3 += b.usd[3]; u4 += b.usd[4]; u5 += b.usd[5];
    c0 += b.coin[0]; c1 += b.coin[1]; c2 += b.coin[2]; c3 += b.coin[3]; c4 += b.coin[4]; c5 += b.coin[5];
  }
  const expectedMs = expectedBars > 0 ? expectedBars * tf : Math.max(0, end - sel.t0);
  const clampedCover = Math.min(expectedMs, coverMs);
  const usd: LiveCell = [u0, u1, u2, u3, u4, u5];
  const coin: LiveCell = [c0, c1, c2, c3, c4, c5];
  const bought = cellBought(usd), sold = cellSold(usd);
  const boughtCoin = cellBought(coin), soldCoin = cellSold(coin);
  return {
    t0: sel.t0,
    t1: end,
    bars,
    expectedBars: Math.max(bars, expectedBars),
    coverMs: clampedCover,
    expectedMs,
    coverShare: expectedMs > 0 ? clampedCover / expectedMs : 0,
    usd,
    coin,
    bought,
    sold,
    net: bought - sold,
    boughtCoin,
    soldCoin,
    netCoin: boughtCoin - soldCoin,
  };
}

/** Range tool lines for a selection made in the Positions pane while in Market orders view. */
export function liveFlowRangeLines(sel: RangeSelection, held: LiveFlowRangeHeld | null, shown: boolean, coins = inCoins()): RangeLine[] {
  const span = spanClock(sel.t0, sel.t1);
  if (!held) {
    return [
      { key: 'lf-title', kind: 'title', cells: [span] },
      { key: 'lf-none', kind: 'note', tone: 'muted', cells: [t('No market-order data is held for this selection yet.')] },
    ];
  }
  const s = liveFlowStretch(held, sel);
  const dur = durationText(Math.max(0, s.t1 - s.t0));
  const count = s.expectedBars > 0 ? ` · ${tn(s.expectedBars, '{n} candle of {tf}', '{n} candles of {tf}', { tf: held.tfName })}` : '';
  const lines: RangeLine[] = [{ key: 'lf-title', kind: 'title', cells: [`${span} · ${dur}${count}`] }];
  if (!shown) lines.push({ key: 'lf-hidden', kind: 'note', tone: 'muted', cells: [t('The pane is hidden: these are the candles it last held.')] });
  if (sel.p0 !== null && sel.p1 !== null) lines.push({ key: 'lf-prices', kind: 'note', tone: 'muted', cells: [t('Market orders use all prices.')] });
  lines.push({ key: 'lf-head', kind: 'heading', cells: [liveFlowTitle(held.pick)] });
  if (!(s.coverMs > 0)) {
    lines.push({ key: 'lf-empty', kind: 'note', tone: 'muted', cells: [t('Nothing recorded in this range.')] });
    return lines;
  }
  const c = coins ? s.coin : s.usd;
  const bought = coins ? s.boughtCoin : s.bought;
  const sold = coins ? s.soldCoin : s.sold;
  const net = coins ? s.netCoin : s.net;
  const total = bought + sold;
  if (total > 0) {
    lines.push({
      key: 'lf-split',
      kind: 'split',
      share: bought / total,
      cells: [t('Bought {value}', { value: amount(bought) }), t('Sold {value}', { value: amount(sold) })],
    });
  }
  lines.push(
    { key: 'lf-bought', kind: 'stat', ...(bought > 0 ? { tone: 'buy' as const } : {}), cells: [t('Bought'), amount(bought)] },
    { key: 'lf-sold', kind: 'stat', ...(sold > 0 ? { tone: 'sell' as const } : {}), cells: [t('Sold'), amount(sold)] },
    { key: 'lf-net', kind: 'stat', ...(net > 0 ? { tone: 'buy' as const } : net < 0 ? { tone: 'sell' as const } : {}), cells: [t('Net'), signedAmount(net)] },
    { key: 'lf-parts-h', kind: 'heading', cells: [t('Estimated opened and closed')] },
    { key: 'lf-lo', kind: 'stat', ...(c[0] > 0 ? { tone: 'buy' as const } : { tone: 'muted' as const }), cells: [t('≈ Opened longs'), amount(c[0])] },
    { key: 'lf-sc', kind: 'stat', ...(c[3] > 0 ? { tone: 'buy' as const } : { tone: 'muted' as const }), cells: [t('≈ Closed shorts'), amount(c[3])] },
    { key: 'lf-so', kind: 'stat', ...(c[2] > 0 ? { tone: 'sell' as const } : { tone: 'muted' as const }), cells: [t('≈ Opened shorts'), amount(c[2])] },
    { key: 'lf-lc', kind: 'stat', ...(c[1] > 0 ? { tone: 'sell' as const } : { tone: 'muted' as const }), cells: [t('≈ Closed longs'), amount(c[1])] },
  );
  if (c[4] > 0 || c[5] > 0) {
    lines.push({ key: 'lf-unk', kind: 'stat', tone: 'muted', cells: [t('Not known'), unknownText(c[4], c[5])] });
  }
  const coverLabel = s.coverMs >= s.expectedMs && s.expectedMs > 0 ? '100%' : `${recordedPct(s.coverShare)}%`;
  lines.push({ key: 'lf-cover', kind: 'stat', tone: 'muted', cells: [t('Recorded'), coverLabel] });
  if (held.capped) {
    lines.push({ key: 'lf-capped', kind: 'note', tone: 'muted', cells: [t('Only the newest {n} days are loaded for candles shorter than an hour.', { n: LIVE_FLOW_SHORT_MAX_DAYS })] });
  }
  return lines;
}

/* ---------------------------------------------------------------- reader -- */

export interface LiveFlowsEnsure {
  t0: number;
  t1: number;
  tfMs: number;
  /** Wall clock (ms), used for refresh schedules and backoff. */
  now: number;
  /** Page visibility (`document.visibilityState === 'visible'`). Nothing is asked when false. */
  visible: boolean;
  /** Replay moment (ms), or null when live. In replay the tail is never asked. */
  replayAt: number | null;
  /** Whether the Market orders view is currently shown (and pane visible). Nothing is asked when false. */
  active: boolean;
  /** Current coin ticker (`'BTC'`). Nothing is asked for other coins. */
  coin: string;
}

interface HeldDay {
  rows: LiveFlowRow[];
  at: number;
  nextAt: number;
  ok: boolean;
  none?: boolean;
  status?: 'not-ready' | 'failed';
}

interface HeldTail {
  at: number;
  since: number | null;
  rows: LiveFlowRow[];
  fetchedAt: number;
  nextAt: number;
  ok: boolean;
  status?: 'not-ready' | 'failed';
}

interface HeldRollup {
  rows: LiveFlowRow[];
  fetchedAt: number;
  nextAt: number;
  ok: boolean;
  status?: 'not-ready' | 'failed';
}

function sameCell(a: LiveCell, b: LiveCell): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4] && a[5] === b[5];
}

function sameRow(a: LiveFlowRow, b: LiveFlowRow): boolean {
  if (a.t !== b.t || a.coverMs !== b.coverMs || a.price !== b.price) return false;
  if (!sameCell(a.all, b.all) || !sameCell(a.pnlOther, b.pnlOther) || !sameCell(a.sizeOther, b.sizeOther)) return false;
  if ((a.makers === null) !== (b.makers === null)) return false;
  if (a.makers && b.makers && !sameCell(a.makers, b.makers)) return false;
  for (let i = 0; i < 8; i++) {
    if (!sameCell(a.pnl[i]!, b.pnl[i]!) || !sameCell(a.size[i]!, b.size[i]!)) return false;
  }
  return true;
}

/** Earliest `t` that changed between two ascending tail row arrays, or `Infinity` when identical. */
function tailDiffStart(prev: readonly LiveFlowRow[], next: readonly LiveFlowRow[]): number {
  const prevByT = new Map(prev.map(r => [r.t, r] as const));
  const nextByT = new Map(next.map(r => [r.t, r] as const));
  let earliest = Infinity;
  for (const r of next) {
    const old = prevByT.get(r.t);
    if (!old || !sameRow(old, r)) earliest = Math.min(earliest, r.t);
  }
  for (const r of prev) {
    if (!nextByT.has(r.t)) earliest = Math.min(earliest, r.t);
  }
  return earliest;
}

function retryWaitMs(answer: LiqAnswer): number {
  if (answer.status === 503 && answer.retryAfter !== undefined && Number.isFinite(answer.retryAfter)) {
    return Math.min(LIVE_FLOW_RETRY_MAX_MS, Math.max(LIVE_FLOW_RETRY_MIN_MS, answer.retryAfter * 1_000));
  }
  return LIVE_FLOW_FAILED_MS;
}

type Task =
  | { kind: 'tail'; key: 'tail'; url: string }
  | { kind: 'rollup'; key: 'rollup'; url: string }
  | { kind: 'day'; key: string; day: number; dayName: string; url: string };

/**
 * Plus reader for live flows (`live-flows.json`, `live-flows/<day>.json`, `live-flows-1h.json`):
 * - Zero DOM; asks nothing unless active, visible, BTC, with a valid Plus pass and URLs.
 * - Strictly one request in flight at a time, days newest first, at most 8 day files held.
 * - 404 on tail or rollup marks the feature off on the server (`featureOff === true`).
 * - 403 `plus_required` stops further asks until `accessChanged()`.
 * - Tracks `historyVersion` and `tailVersion` (plus `tailChangedFrom`) so the candle cache rebuilds only the open candle on a tail tick.
 */
export class LiveFlows {
  readonly #days = new Map<number, HeldDay>();
  #tail: HeldTail | null = null;
  #rollup: HeldRollup | null = null;
  #since: number | null = null;
  #inFlight: string | null = null;
  #want: LiveFlowsEnsure | null = null;
  #onChange: (() => void) | null = null;
  #lastCentre = 0;
  #refused = false;
  #featureOff = false;
  #gen = 0;
  #historyVersion = 0;
  #tailVersion = 0;
  #tailChangedFrom = Infinity;
  #capped = false;
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly fetch: LiqFetch,
    private readonly pass: (now: number) => string | null,
    private readonly levelsUrl: () => string,
    private readonly onRefused?: (pass: string) => void,
  ) {}

  get version(): number { return this.#historyVersion + this.#tailVersion; }
  get historyVersion(): number { return this.#historyVersion; }
  get tailVersion(): number { return this.#tailVersion; }
  get tailChangedFrom(): number { return this.#tailChangedFrom; }
  get refused(): boolean { return this.#refused; }
  /** True when the server answered 404 for the tail or hourly rollup (feature disabled on server). */
  get featureOff(): boolean { return this.#featureOff; }
  /** Earliest recorded minute reported by the tail, or null before the first tail arrives. */
  get since(): number | null { return this.#since; }
  /** True when the current short-candle view spans more than 3 days and only the newest 3 days are requested. */
  get capped(): boolean { return this.#capped; }
  /** True when a request is currently in flight. */
  get loading(): boolean { return this.#inFlight !== null; }
  /** Number of day files currently held in cache (bounded to `LIVE_FLOW_DAYS_KEPT`). */
  get heldDays(): number { return this.#days.size; }
  /** True once at least one file (tail, day or rollup) has been read successfully. */
  get hasAnswered(): boolean {
    if (this.#tail?.ok || this.#rollup?.ok) return true;
    for (const d of this.#days.values()) if (d.ok) return true;
    return false;
  }
  /** True when any held file has at least one row. */
  get hasData(): boolean {
    if (this.#tail?.rows.length || this.#rollup?.rows.length) return true;
    for (const d of this.#days.values()) if (d.rows.length) return true;
    return false;
  }
  /** Latest error kind when nothing has loaded yet (or a refresh is failing). */
  get trouble(): 'refused' | 'not-ready' | 'failed' | null {
    if (this.#refused) return 'refused';
    if (this.#tail && !this.#tail.ok) return this.#tail.status ?? 'failed';
    if (this.#rollup && !this.#rollup.ok) return this.#rollup.status ?? 'failed';
    for (const d of this.#days.values()) if (!d.ok) return d.status ?? 'failed';
    return null;
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  }
  #notify(): void { for (const fn of this.#listeners) fn(); }

  /** Call when Plus access changes (sign-in, renewal, sign-out): clears refusal/off state and invalidates in-flight answers. */
  accessChanged(): void {
    this.#gen++;
    this.#refused = false;
    this.#featureOff = false;
    this.#inFlight = null;
    this.#days.clear();
    this.#tail = null;
    this.#rollup = null;
    this.#since = null;
    this.#historyVersion++;
    this.#tailChangedFrom = Infinity;
    this.#notify();
  }

  /** Snapshot of all currently held rows for pure merging and bucketing. */
  dataView(): LiveFlowDataView {
    const dayRows: LiveFlowRow[] = [];
    for (const day of [...this.#days.keys()].sort((a, b) => a - b)) {
      const held = this.#days.get(day);
      if (held?.rows.length) dayRows.push(...held.rows);
    }
    return {
      dayRows,
      tailRows: this.#tail?.rows ?? [],
      tailAt: this.#tail?.ok ? this.#tail.at : null,
      rollupRows: this.#rollup?.rows ?? [],
    };
  }

  /**
   * Tell the reader what view is currently shown; starts at most one request at a time when gated in.
   * Safe to call on every draw and every 10 s tail tick.
   */
  ensure(opts: LiveFlowsEnsure, changed?: () => void): void {
    this.#want = opts;
    if (changed) this.#onChange = changed;
    if (opts.t1 > opts.t0) this.#lastCentre = (opts.t0 + opts.t1) / 2;
    const useHours = opts.tfMs >= HOUR;
    this.#capped = !useHours && opts.t1 - opts.t0 > LIVE_FLOW_SHORT_MAX_DAYS * DAY;
    this.#pump();
  }

  #pump(): void {
    if (this.#inFlight !== null) return;
    const opts = this.#want;
    if (!opts || !opts.active || !opts.visible || opts.coin !== 'BTC') return;
    if (this.#refused || this.#featureOff) return;
    if (!(opts.t1 > opts.t0)) return;
    const urls = liveFlowUrls(this.levelsUrl());
    if (!urls) return;
    const pass = this.pass(opts.now);
    if (pass === null) return;

    const task = this.#nextTask(opts, urls);
    if (!task) return;
    this.#start(task, pass, opts.now);
  }

  #nextTask(opts: LiveFlowsEnsure, urls: LiveFlowUrls): Task | null {
    const now = opts.now;
    const today = Math.floor(now / DAY) * DAY;
    const useHours = opts.tfMs >= HOUR;
    const live = opts.replayAt === null;
    const reachesPresent = live && opts.t0 <= now && opts.t1 >= Math.floor(now / MIN) * MIN;

    // 1. Live 30-minute tail: every 10 s while live, visible, active and view reaches present.
    if (reachesPresent && this.#tailDue(now)) {
      return { kind: 'tail', key: 'tail', url: urls.tail };
    }

    // 2. Long candles (>= 1 h): hourly rollup (every 15 min) + today's day file (every 5 min, when in view).
    if (useHours) {
      if (this.#rollupDue(now)) {
        return { kind: 'rollup', key: 'rollup', url: urls.rollup };
      }
      const clockEnd = opts.replayAt ?? now;
      if (opts.t1 > today && opts.t0 <= clockEnd && this.#dayDue(today, today, now)) {
        const name = utcDayName(today);
        return { kind: 'day', key: `day:${today}`, day: today, dayName: name, url: urls.day(name) };
      }
      // In replay on a past day at a non-hour moment, fetch that day once so the forming hour has its whole minutes.
      if (opts.replayAt !== null && opts.replayAt % HOUR !== 0) {
        const rDay = Math.floor(opts.replayAt / DAY) * DAY;
        if (rDay < today && rDay + DAY > opts.t0 && rDay < opts.t1 && this.#dayDue(rDay, today, now)) {
          const name = utcDayName(rDay);
          return { kind: 'day', key: `day:${rDay}`, day: rDay, dayName: name, url: urls.day(name) };
        }
      }
      return null;
    }

    // 3. Short candles (< 1 h): days in view, newest first; views wider than 3 days read only the newest 3 days.
    const effectiveEnd = Math.min(opts.t1, opts.replayAt ?? now);
    if (effectiveEnd <= opts.t0) return null;
    const askStart = this.#capped ? Math.max(opts.t0, effectiveEnd - LIVE_FLOW_SHORT_MAX_DAYS * DAY) : opts.t0;
    const firstDay = Math.floor(askStart / DAY) * DAY;
    const lastDay = Math.min(today, Math.floor(Math.max(askStart, effectiveEnd - 1) / DAY) * DAY);
    for (let day = lastDay; day >= firstDay; day -= DAY) {
      if (this.#since !== null && day + DAY <= this.#since) break;
      if (this.#dayDue(day, today, now)) {
        const name = utcDayName(day);
        return { kind: 'day', key: `day:${day}`, day, dayName: name, url: urls.day(name) };
      }
    }
    return null;
  }

  #tailDue(now: number): boolean {
    const held = this.#tail;
    return !held || now >= held.nextAt;
  }

  #rollupDue(now: number): boolean {
    const held = this.#rollup;
    return !held || now >= held.nextAt;
  }

  #dayDue(day: number, today: number, now: number): boolean {
    const held = this.#days.get(day);
    if (!held) return true;
    // A day that was fetched while it was still today rolls over past midnight: re-fetch once after it is final.
    if (day < today && held.ok && held.at < day + DAY + 2 * MIN && now >= held.nextAt) return true;
    return now >= held.nextAt;
  }

  #start(task: Task, pass: string, now: number): void {
    this.#inFlight = task.key;
    const gen = this.#gen;
    const finish = (apply: () => 'history' | 'tail' | 'state' | 'none'): void => {
      if (gen !== this.#gen) return;
      this.#inFlight = null;
      const checkNow = this.#want?.now ?? now;
      if (this.pass(checkNow) !== pass) return;
      const kind = apply();
      this.#trim();
      if (kind === 'history') {
        this.#historyVersion++;
        this.#tailChangedFrom = Infinity;
      } else if (kind === 'tail') {
        this.#tailVersion++;
      }
      if (kind !== 'none') {
        this.#onChange?.();
        this.#notify();
      }
      this.#pump();
    };

    void this.fetch(task.url, pass).then(
      answer => finish(() => this.#applyAnswer(task, pass, now, answer)),
      () => finish(() => this.#applyError(task, now, 'failed', LIVE_FLOW_FAILED_MS)),
    );
  }

  #applyAnswer(task: Task, pass: string, now: number, answer: LiqAnswer): 'history' | 'tail' | 'state' | 'none' {
    if (isRefusal(answer)) {
      this.#refused = true;
      this.onRefused?.(pass);
      return 'state';
    }
    if (answer.status === 404) {
      if (task.kind === 'tail' || task.kind === 'rollup') {
        this.#featureOff = true;
        return 'state';
      }
      const today = Math.floor(now / DAY) * DAY;
      this.#days.set(task.day, {
        rows: [],
        at: now,
        nextAt: task.day < today ? Infinity : now + LIVE_FLOW_TODAY_MS,
        ok: true,
        none: true,
      });
      return 'history';
    }
    if (answer.status < 200 || answer.status >= 300) {
      const kind = answer.status === 503 ? 'not-ready' : 'failed';
      return this.#applyError(task, now, kind, retryWaitMs(answer));
    }

    if (task.kind === 'tail') {
      const parsed = readLiveFlowTail(answer.body);
      if (!parsed) return this.#applyError(task, now, 'failed', LIVE_FLOW_FAILED_MS);
      const prevRows = this.#tail?.rows ?? [];
      const diffFrom = tailDiffStart(prevRows, parsed.rows);
      const hadFirst = this.#tail?.ok === true;
      this.#tail = {
        at: parsed.at,
        since: parsed.since,
        rows: parsed.rows,
        fetchedAt: now,
        nextAt: now + LIVE_FLOW_TAIL_MS,
        ok: true,
      };
      if (parsed.since !== null && (this.#since === null || parsed.since < this.#since)) {
        this.#since = parsed.since;
      }
      if (!hadFirst) {
        this.#tailChangedFrom = diffFrom;
        return 'tail';
      }
      if (Number.isFinite(diffFrom)) {
        this.#tailChangedFrom = diffFrom;
        return 'tail';
      }
      return 'none';
    }

    if (task.kind === 'rollup') {
      const parsed = readLiveFlowRollup(answer.body);
      if (!parsed) return this.#applyError(task, now, 'failed', LIVE_FLOW_FAILED_MS);
      this.#rollup = { rows: parsed.rows, fetchedAt: now, nextAt: now + LIVE_FLOW_ROLLUP_MS, ok: true };
      return 'history';
    }

    const parsed = readLiveFlowDay(answer.body, task.dayName);
    if (!parsed) return this.#applyError(task, now, 'failed', LIVE_FLOW_FAILED_MS);
    const today = Math.floor(now / DAY) * DAY;
    const sealed = task.day < today && now >= task.day + DAY + 2 * MIN;
    this.#days.set(task.day, {
      rows: parsed.rows,
      at: now,
      nextAt: sealed ? Infinity : now + LIVE_FLOW_TODAY_MS,
      ok: true,
    });
    return 'history';
  }

  #applyError(task: Task, now: number, status: 'not-ready' | 'failed', waitMs: number): 'state' {
    if (task.kind === 'tail') {
      const prev = this.#tail;
      this.#tail = {
        at: prev?.at ?? 0,
        since: prev?.since ?? null,
        rows: prev?.rows ?? [],
        fetchedAt: now,
        nextAt: now + waitMs,
        ok: false,
        status,
      };
    } else if (task.kind === 'rollup') {
      const prev = this.#rollup;
      this.#rollup = {
        rows: prev?.rows ?? [],
        fetchedAt: now,
        nextAt: now + waitMs,
        ok: false,
        status,
      };
    } else {
      const prev = this.#days.get(task.day);
      this.#days.set(task.day, {
        rows: prev?.rows ?? [],
        at: now,
        nextAt: now + waitMs,
        ok: false,
        status,
      });
    }
    return 'state';
  }

  /** Keep at most `LIVE_FLOW_DAYS_KEPT` (8) day files, evicting the farthest from view centre first. */
  #trim(): void {
    if (this.#days.size <= LIVE_FLOW_DAYS_KEPT) return;
    const centre = this.#lastCentre;
    const drop = [...this.#days.keys()]
      .filter(day => this.#inFlight !== `day:${day}`)
      .sort((a, b) => Math.abs(b + DAY / 2 - centre) - Math.abs(a + DAY / 2 - centre) || a - b);
    let evictedRows = false;
    while (this.#days.size > LIVE_FLOW_DAYS_KEPT && drop.length) {
      const day = drop.shift()!;
      if (this.#days.get(day)?.rows.length) evictedRows = true;
      this.#days.delete(day);
    }
    if (evictedRows) this.#historyVersion++;
  }
}
