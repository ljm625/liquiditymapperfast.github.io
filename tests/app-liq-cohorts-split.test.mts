// Everyone | +PnL | −PnL (Karl, 2026-11-27: "everyone and the profitable cohort and the not profitable cohort"): the liquidation column in
// three, in the map's column only (300 px where the plot keeps its floor), on one dollar scale (the two parts add up to everyone's bars), each
// column with its own take profits. The stripe and the Liq tab draw its one series, everyone's, as beside a column too narrow to split; so does
// the Depth pane. The two-column splits are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LiqLevelsSource, leftSet, type LiqStanding } from '../src/app/liq-levels.ts';
import type { LiqAnswer } from '../src/app/liq-history.ts';
import { plusUrls, readLiqLevels, splitFor, traderSplit, type LiqLevelSettings } from '../src/app/liq-url.ts';
import { columnOnly, depthView, effectiveView, liveAsk, narrowView, ownTakes, pairColumns, pairKey, sharedScale, splitPair } from '../src/app/liq-view.ts';
import { columnNames, depthUnderSplit, narrowFor, pairDescription, pairSummary, splitChoiceName, splitName } from '../src/app/liq-words.ts';
import { SPLIT_COLUMN_W, liqColumnWidth, ownScalesOf, splitFits, splitHeadsOf, splitScalesOf, splitWidth, stripePlan, subColumns, subColumnsOf, subIndexAt } from '../src/app/liq-split.ts';
import { splitNames, splitNamesOf } from '../src/app/map-top.ts';
import { MAP_PLOT_FLOOR } from '../src/app/layouts/dock-model.ts';
import { createLevelsControl, pressSplit, type LevelsModel } from '../src/app/levels-control.ts';
import { BTC } from '../src/shared/coins.ts';
import { FakeElement, FakePage } from './fake-dom.mts';

const cohorts = (s: Partial<LiqLevelSettings> = {}): LiqLevelSettings => readLiqLevels({ liq: true, stops: true, takes: false, split: 'cohorts', ...s });

test('Everyone | +PnL | −PnL is a fifth split, a split of traders, drawn where liquidations or stops are on', () => {
  assert.equal(readLiqLevels({ liq: true, split: 'cohorts' }).split, 'cohorts');
  assert.equal(traderSplit('cohorts'), true);
  assert.equal(splitFor('cohorts', { liq: false, stops: true }), 'cohorts'); assert.equal(splitFor('cohorts', { liq: false, stops: false }), 'none');
});

test('its three columns: everyone, the +PnL traders, everyone else; the map\'s column alone; one dollar scale; each with its own take profits', () => {
  const pair = splitPair(cohorts({ takes: true }), true)!;
  const of = (group: string): unknown => ({ liq: true, stops: true, takes: true, group });
  assert.deepEqual(pair, { split: 'cohorts', left: of('all'), mid: of('profitable'), right: of('losing') });
  assert.deepEqual(pairColumns(pair).map(v => v.group), ['all', 'profitable', 'losing']);
  assert.equal(columnOnly(pair), true); assert.equal(ownTakes(pair), true); assert.equal(sharedScale(pair), true);
  assert.notEqual(pairKey(pair), pairKey(splitPair(cohorts({ takes: true, liq: false }), true)), 'a key of its own for other kinds');
  // The two-column splits have no middle column and are drawn on the stripe and the Liq tab too.
  for (const split of ['kinds', 'groups', 'pnl'] as const) {
    const two = splitPair(readLiqLevels({ liq: true, stops: true, split }), true)!;
    assert.equal(two.mid, undefined); assert.equal(columnOnly(two), false); assert.equal(pairColumns(two).length, 2);
  }
});

test('one series under it is everyone\'s: the source\'s view (its left column), what a narrow column draws, the Depth pane; the source\'s right column is everyone else\'s', () => {
  const s = cohorts({ takes: true, group: 'profitable' }), pair = splitPair(s, true)!, everyone = { liq: true, stops: true, takes: true, group: 'all' };
  assert.deepEqual(effectiveView(s, true), everyone); assert.deepEqual(narrowView(pair), everyone); assert.deepEqual(depthView(s, true), everyone);
  assert.deepEqual(liveAsk(s), { view: everyone, right: { ...everyone, group: 'losing' }, also: [{ ...everyone, group: 'profitable' }], warm: [] }, 'the right column is the source\'s: its files are every column\'s; the middle one counts too');
});

test('its words: named from the group names, a name over each column, what all three share, what it falls back to', () => {
  const pair = splitPair(cohorts({ takes: true }), true)!;
  assert.equal(splitName('cohorts'), 'Everyone | +PnL | −PnL'); assert.equal(splitChoiceName('cohorts'), 'Everyone | +PnL | −PnL');
  assert.deepEqual(columnNames(pair), ['Everyone', '+PnL', '−PnL']);
  assert.deepEqual(columnNames(splitPair(readLiqLevels({ liq: true, stops: true, split: 'kinds' }), true)!), ['Liquidations', 'Stops']);
  assert.equal(pairSummary(pair), 'Everyone | +PnL | −PnL · Curve: Liq + stops · TP curve');
  assert.equal(pairDescription(pair), 'Traders: Everyone | +PnL | −PnL. Curve: Liquidation and stop levels. Take-profit bars shown.');
  assert.equal(narrowFor(pair), 'Too narrow to split: Everyone');
  assert.equal(depthUnderSplit('cohorts'), 'Under Everyone | +PnL | −PnL the Depth pane draws everyone\'s levels.');
});

test('its room: 300 px where the plot keeps the desktop\'s floor, else one column; three sub-columns and the pointer\'s one', () => {
  const pair = splitPair(cohorts(), true)!;
  assert.equal(splitWidth(pair), 300); assert.equal(splitWidth(splitPair(readLiqLevels({ liq: true, split: 'pnl' }), true)!), SPLIT_COLUMN_W);
  const base = { shown: true, compact: false, strip: 16, column: 128, floor: MAP_PLOT_FLOOR };
  assert.equal(liqColumnWidth({ ...base, split: 300, plotUnsplit: MAP_PLOT_FLOOR + 172 }), 300, 'just room for three');
  assert.equal(liqColumnWidth({ ...base, split: 300, plotUnsplit: MAP_PLOT_FLOOR + 171 }), 128, 'a pixel short: one column, never two of the three');
  assert.equal(liqColumnWidth({ ...base, split: true, plotUnsplit: MAP_PLOT_FLOOR + 72 }), SPLIT_COLUMN_W, 'two as before');
  assert.equal(liqColumnWidth({ ...base, split: 0, plotUnsplit: 5_000 }), 128);
  assert.equal(splitFits(MAP_PLOT_FLOOR + 172, 128, MAP_PLOT_FLOOR, 300), true); assert.equal(splitFits(MAP_PLOT_FLOOR + 171, 128, MAP_PLOT_FLOOR, 300), false);
  assert.deepEqual(subColumnsOf(400, 300, 3), [{ x0: 400, w: 100 }, { x0: 500, w: 100 }, { x0: 600, w: 100 }]);
  assert.deepEqual(subColumnsOf(0, 301, 3).map(s => s.w), [100, 100, 101], 'the last takes what is left');
  assert.deepEqual(subColumnsOf(400, 200, 2), subColumns(400, 200), 'two as before');
  assert.deepEqual([399.9, 400, 499, 500, 599, 600, 699].map(x => subIndexAt(x, 400, 300, 3)), [0, 0, 0, 1, 1, 2, 2]);
});

test('its scales and heading: one shared scale over the three (each heading its own figures), any number of sub-columns', () => {
  const sc = (maxLevel: number, maxCum: number): { maxLevel: number; maxCum: number } => ({ maxLevel, maxCum });
  assert.deepEqual(splitScalesOf([sc(100, 300), sc(30, 90), sc(70, 210)], true), [sc(100, 300), sc(100, 300), sc(100, 300)]);
  assert.deepEqual(splitScalesOf([sc(100, 300), sc(0, 0), sc(70, 210)], false), [sc(100, 300), sc(1, 1), sc(70, 210)], 'own scales never below 1');
  // Each its own: the take profits never count for LEVEL MAX (a dashed curve on a scale of their own since 2026-11-30, TP MAX).
  assert.deepEqual(ownScalesOf([sc(10, 50), null, sc(5, 20)]), [sc(10, 50), null, sc(5, 20)]);
  const measure = (text: string): number => text.length * 5;
  const heads = splitHeadsOf(measure, { maxima: [['LEVEL MAX $1M', 'CUM MAX $2M'], null, ['LEVEL MAX $3M', 'CUM MAX $4M']], across: 'All three columns on one dollar scale', subRoom: 89, wholeRoom: 289 });
  assert.deepEqual(heads.subs.map(h => h.scale.length), [2, 0, 2]); assert.equal(heads.across.length, 1); assert.equal(heads.rows, 3);
  // The button's names: for two the plan is the two-name one's, for three each name between its dividers.
  const o = { room: 192, border: 1, pad: 6, arrow: 18 };
  const two = splitNames({ ...o, subX: 100 }), many = splitNamesOf({ ...o, subXs: [100] });
  assert.deepEqual([many.firstMax, many.dividers[0], many.lefts[0], many.maxes[0]], [two.firstMax, two.divider, two.secondLeft, two.secondMax]);
  const three = splitNamesOf({ ...o, room: 292, subXs: [100, 200] });
  assert.equal(three.dividers.length, 2); assert.ok(three.lefts[0]! < three.dividers[1]! && three.lefts[1]! > three.dividers[1]!);
  assert.ok(three.lefts[0]! + three.maxes[0]! <= three.dividers[1]!, 'the middle name stops before the next divider');
});

test('the stripe under it: everyone\'s levels in one lane and everyone\'s take profits, whatever the room', () => {
  const pair = splitPair(cohorts({ takes: true }), true)!, one = { two: false, captions: ['Liq + stops · Everyone'], takes: 'Take profits · Everyone', whose: [null, null], takesWhose: null, standalone: false };
  assert.deepEqual(stripePlan(pair, true), one); assert.deepEqual(stripePlan(pair, false), one);
});

/** A levels model over a plain choice, recording what the control writes. */
function model(choice: LiqLevelSettings): LevelsModel & { writes: Partial<LiqLevelSettings>[] } {
  let c = choice; const listeners = new Set<() => void>(), writes: Partial<LiqLevelSettings>[] = [];
  return { writes, get: () => c, set: change => { writes.push(change); c = readLiqLevels({ ...c, ...change }); for (const l of listeners) l(); }, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; }, member: () => true };
}

test('the levels control offers it last under Split; under it no group is chosen and the live line names the three', () => {
  assert.deepEqual(pressSplit(readLiqLevels({ liq: false, stops: false, takes: true }), 'cohorts', true), { change: { split: 'cohorts', liq: true } });
  const done = new FakePage().install();
  try {
    const m = model(readLiqLevels({ liq: true, stops: true }));
    const c = createLevelsControl(m, { locked: () => {} });
    const root = c.root as unknown as FakeElement, opts = root.querySelectorAll('.lv-opt');
    assert.equal(opts.length, 5); assert.equal(opts[4]!.dataset.split, 'cohorts');
    opts[4]!.click();
    assert.deepEqual(m.writes.at(-1), { split: 'cohorts' });
    assert.deepEqual(root.querySelectorAll('.lv-radio').map(r => r.getAttribute('aria-checked')), ['false', 'false', 'false']);
    assert.equal(root.querySelector('.lv-sum')!.textContent, 'Everyone | +PnL | −PnL · Curve: Liq + stops');
    c.destroy();
    // From the Liq tab or a narrow map (one series): what is drawn, and why.
    const n = model(cohorts());
    const nc = createLevelsControl(n, { locked: () => {}, oneSeries: () => narrowFor(splitPair(cohorts(), true)!) });
    assert.equal((nc.root as unknown as FakeElement).querySelector('.lv-sum')!.textContent, 'Curve: Liq + stops');
    assert.equal((nc.root as unknown as FakeElement).querySelector('.lv-split-kept')!.textContent, 'Too narrow to split: Everyone');
    nc.destroy();
  } finally { done(); }
});

// The service's files: everyone's and the +PnL traders' of one snapshot, and their orders (as app-liq-pnl-split.test.mts serves them).
const MIN = 60_000, AS_OF = Date.UTC(2026, 10, 15, 11, 25), LEVELS_URL = 'http://127.0.0.1:8791/v1/btc/liquidations.json', U = plusUrls(LEVELS_URL)!;
const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };
type Bins = number[][];
const snap = (asOf: number): Record<string, number> => ({ asOf, createdAt: asOf + 35 * MIN, fetchedAt: asOf + 41 * MIN });
const head = { v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker' };
const free = (bins: Bins): Record<string, unknown> => ({ ...head, v: 2, snapshot: { id: 'x', ...snap(AS_OF), completedAt: AS_OF }, mark: 100, positions: 10, withLiquidation: 8, longSize: 1, shortSize: 1, step: 10, bins, beyond: { longUsd: 0, shortUsd: 0 } });
const groups = (bins: Bins): Record<string, unknown> => ({ ...head, snapshot: { id: 'x', ...snap(AS_OF), completedAt: AS_OF }, mark: 100, step: 10, groups: { profitable: { positions: 4, withLiquidation: 4, longSize: 1, shortSize: 1, bins, beyond: { longUsd: 0, shortUsd: 0 } } } });
const kind = (bins: Bins, orders: number): Record<string, unknown> => ({ orders, wallets: orders, bins, beyond: { longUsd: 0, shortUsd: 0 }, cut: { longUsd: 0, shortUsd: 0 } });
const triggers = (stops: Bins, takes: Bins): Record<string, unknown> => ({ ...head, snapshot: { ...snap(AS_OF), ordersAt: AS_OF }, mark: 100, markFrom: 'positions', step: 10, orders: 9, triggers: 8, entries: 0, unsized: { orders: 0, wallets: 0 }, stops: kind(stops, 6), takes: kind(takes, 4) });
const triggerGroups = (stops: Bins, takes: Bins): Record<string, unknown> => ({ ...head, snapshot: { ...snap(AS_OF), ordersAt: AS_OF }, mark: 100, markFrom: 'positions', step: 10, groups: { profitable: { stops: kind(stops, 2), takes: kind(takes, 1), unsized: { orders: 0, wallets: 0 } } } });
const ALL: Bins = [[7, 0, 150, 0, 0, 3, 0, 100, 0], [8, 50, 100, 0, 0, 2, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200], [13, 0, 0, 80, 0, 0, 1, 0, 80]];
const PROF: Bins = [[7, 0, 50, 0, 0, 1, 0, 50, 0], [8, 0, 100, 0, 0, 1, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200]];
const STOPS: Bins = [[8, 300, 100, 0, 0, 2, 0, 300, 0], [12, 0, 0, 50, 150, 0, 3, 0, 100]], STOPS_P: Bins = [[8, 100, 0, 0, 0, 1, 0, 100, 0], [12, 0, 0, 0, 150, 0, 1, 0, 100]];
const TAKES: Bins = [[6, 0, 0, 0, 70, 0, 1, 0, 70], [14, 40, 20, 0, 0, 2, 0, 40, 0]], TAKES_P: Bins = [[14, 0, 20, 0, 0, 1, 0, 20, 0]];
const total = (s: LiqStanding | null): number => s ? s.long[s.long.length - 1]! + s.short[s.short.length - 1]! : NaN;

test('the source under it: everyone\'s as its view and left column, everyone else\'s as its right, the +PnL traders\' a set of its own, each column\'s take profits', async () => {
  const asked: string[] = [];
  const files: Record<string, LiqAnswer> = { [U.groups]: { status: 200, body: groups(PROF) }, [U.triggers]: { status: 200, body: triggers(STOPS, TAKES) }, [U.triggersGroups]: { status: 200, body: triggerGroups(STOPS_P, TAKES_P) } };
  const src = new LiqLevelsSource(async url => { if (url.includes('hyperliquid')) return []; asked.push(url); return free(ALL); }, () => AS_OF + 45 * MIN, () => LEVELS_URL,
    async url => { asked.push(url); return files[url] ?? { status: 404, body: null }; }, { pass: () => 'v1.pass.sig', refused: () => {} });
  const choice = cohorts({ takes: true }), pair = splitPair(choice, true)!, ask = liveAsk(choice);
  src.ensure(BTC, () => {}, ask.view, ask.right, ask.also); await settle();
  assert.equal(new Set(asked).size, asked.length, 'no file twice');
  assert.ok([LEVELS_URL, U.groups, U.triggers, U.triggersGroups].every(u => asked.includes(u)));
  // The painter's sets, as heat-pane.ts makes them: the left the source, the middle its own set, the right the source's right column.
  const sets = pairColumns(pair).map((col, i, all) => i === all.length - 1 ? src.right : i === 0 ? leftSet(src, pair) : src.setOf(col));
  assert.equal(sets[0], src); assert.deepEqual(sets.map(s => s?.view.group), ['all', 'profitable', 'losing']);
  assert.deepEqual(sets.map(s => s?.state), ['ready', 'ready', 'ready']);
  // The two parts add up to everyone's (Liq + stops), and each column's take profits too (130 = 20 + 110).
  assert.equal(total(sets[1]!.standing()) + total(sets[2]!.standing()), total(sets[0]!.standing()));
  assert.deepEqual(pairColumns(pair).map(col => total(src.takesStandingOf(col))), [130, 20, 110]);
});
