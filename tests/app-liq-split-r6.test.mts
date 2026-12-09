// Sol's review of the two new trader splits (2026-11-27, round 6): the candles start at every drawn column's snapshot; a split of traders says
// when its columns stand on different snapshots; each group whose orders are missing is named; the Liq tab draws a ready left half though
// everyone's file is not there, names the population its summary weighs, and gives three columns' own reason; the open control is drawn
// again on a resize.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LiqLevelsSource, type LiqLevels, type LiqSet } from '../src/app/liq-levels.ts';
import type { LiqAnswer } from '../src/app/liq-history.ts';
import { plusUrls, readLiqLevels, type LiqLevelSettings } from '../src/app/liq-url.ts';
import { liveAsk, setPhoneDrawn, splitPair, type LiqView } from '../src/app/liq-view.ts';
import { phoneDrawnViews } from '../src/app/liq-chips.ts';
import { mapOnlyFor, snapshotGap, splitNotes } from '../src/app/liq-words.ts';
import { clock } from '../src/app/format.ts';
import { BTC } from '../src/shared/coins.ts';
import { setPlusTiersForTests } from '../src/app/plus/config.ts';

// The page as before the tiers (Plus free, no comparison lock): the lock under the tiers, on since the launch, is plus-tiers.test.mts.
setPlusTiersForTests(false);

const MIN = 60_000, AS_OF = Date.UTC(2026, 10, 15, 11, 25), LEVELS_URL = 'http://127.0.0.1:8791/v1/btc/liquidations.json', U = plusUrls(LEVELS_URL)!;
const choice = (s: Partial<LiqLevelSettings>): LiqLevelSettings => readLiqLevels({ liq: true, stops: true, takes: false, ...s });

test('the ask names the columns drawn from sets of their own: the +PnL traders\' under +PnL | −PnL and under all three, none otherwise', () => {
  const groups = (v: LiqView[]): string[] => v.map(x => x.group);
  assert.deepEqual(groups(liveAsk(choice({ split: 'pnl' })).also), ['profitable']);
  assert.deepEqual(groups(liveAsk(choice({ split: 'cohorts' })).also), ['profitable']);
  for (const split of ['none', 'kinds', 'groups'] as const) assert.deepEqual(liveAsk(choice({ split })).also, [], split);
});

// The service: everyone's file at AS_OF, the +PnL traders' a snapshot (30 minutes) older, so the −PnL traders have no pair yet.
type Bins = number[][];
const snap = (asOf: number): Record<string, number> => ({ asOf, createdAt: asOf + 35 * MIN, fetchedAt: asOf + 41 * MIN });
const head = { v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker' };
const free = (bins: Bins, asOf: number): Record<string, unknown> => ({ ...head, v: 2, snapshot: { id: 'x', ...snap(asOf), completedAt: asOf }, mark: 100, positions: 10, withLiquidation: 8, longSize: 1, shortSize: 1, step: 10, bins, beyond: { longUsd: 0, shortUsd: 0 } });
const groupsDoc = (bins: Bins, asOf: number): Record<string, unknown> => ({ ...head, snapshot: { id: 'x', ...snap(asOf), completedAt: asOf }, mark: 100, step: 10, groups: { profitable: { positions: 4, withLiquidation: 4, longSize: 1, shortSize: 1, bins, beyond: { longUsd: 0, shortUsd: 0 } } } });
const ALL: Bins = [[7, 0, 150, 0, 0, 3, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200]];
const PROF: Bins = [[7, 0, 50, 0, 0, 1, 0, 50, 0], [12, 0, 0, 0, 100, 0, 1, 0, 100]];

test('the candles start at the earliest snapshot of every column drawn, the +PnL traders\' own set included (Sol r6: before midnight UTC their crossed levels stayed)', async () => {
  const older = AS_OF - 30 * MIN;
  const files: Record<string, LiqAnswer> = { [U.groups]: { status: 200, body: groupsDoc(PROF, older) } };
  const src = new LiqLevelsSource(async url => (url.includes('hyperliquid') ? [] : free(ALL, AS_OF)), () => AS_OF + 45 * MIN, () => LEVELS_URL,
    async url => files[url] ?? { status: 404, body: null }, { pass: () => 'v1.pass.sig', refused: () => {} });
  const froms: number[] = [];
  const ensure = src.candles.ensure.bind(src.candles);
  src.candles.ensure = (target, from, barMs, onLoad) => { froms.push(from); ensure(target, from, barMs, onLoad); };
  const liqOnly = choice({ stops: false, split: 'pnl' }), ask = liveAsk(liqOnly), left = splitPair(liqOnly, true)!.left;
  for (let i = 0; i < 3; i++) { src.ensure(BTC, () => {}, ask.view, ask.right, ask.also); await new Promise(r => setTimeout(r, 0)); }
  assert.equal(src.setOf(left).state, 'ready', 'the +PnL column draws its older snapshot');
  assert.equal(src.right?.levels, null, 'the −PnL traders have no pair: nothing of theirs counts');
  assert.ok(froms.at(-1)! <= older - MIN, `asked from ${new Date(froms.at(-1)!).toISOString()}, the +PnL column stood at ${new Date(older).toISOString()}`);
  // Asked as before the fix (no columns of their own): from everyone's snapshot, after theirs.
  src.ensure(BTC, () => {}, ask.view, ask.right);
  assert.equal(froms.at(-1), AS_OF - MIN);
});

/** The orders files (format 1) at a snapshot: everyone's, and the +PnL traders' own inside groups.profitable. */
const ordersDoc = (asOf: number): Record<string, unknown> => ({ ...head, snapshot: { id: 'x', ...snap(asOf), ordersAt: asOf }, mark: 100, markFrom: 'positions', step: 10, orders: 4, triggers: 4, entries: 0,
  unsized: { orders: 0, wallets: 0 }, stops: { orders: 2, wallets: 2, bins: [], beyond: { longUsd: 0, shortUsd: 0 }, cut: { longUsd: 0, shortUsd: 0 } },
  takes: { orders: 2, wallets: 2, bins: [[6, 0, 0, 0, 70, 0, 1, 0, 70], [14, 40, 20, 0, 0, 2, 0, 40, 0]], beyond: { longUsd: 0, shortUsd: 0 }, cut: { longUsd: 0, shortUsd: 0 } } });
const ownOrdersDoc = (asOf: number): Record<string, unknown> => { const b = ordersDoc(asOf); return { ...b, stops: undefined, takes: undefined, markFrom: 'orders', groups: { profitable: { unsized: 0, stops: b.stops, takes: b.takes } } }; };

test('the phone\'s own columns count where the candles start: take profits alone under +PnL | −PnL, from the +PnL traders\' older order file (Sol, review 2026-11-29)', async () => {
  const older = AS_OF - 30 * MIN;
  const files: Record<string, LiqAnswer> = { [U.groups]: { status: 200, body: groupsDoc(PROF, AS_OF) }, [U.triggers]: { status: 200, body: ordersDoc(AS_OF) }, [U.triggersGroups]: { status: 200, body: ownOrdersDoc(older) } };
  const src = new LiqLevelsSource(async url => (url.includes('hyperliquid') ? [] : free(ALL, AS_OF)), () => AS_OF + 45 * MIN, () => LEVELS_URL,
    async url => files[url] ?? { status: 404, body: null }, { pass: () => 'v1.pass.sig', refused: () => {} });
  const froms: number[] = [];
  const ensure = src.candles.ensure.bind(src.candles);
  src.candles.ensure = (target, from, barMs, onLoad) => { froms.push(from); ensure(target, from, barMs, onLoad); };
  const takesAlone = choice({ liq: false, stops: false, takes: true, split: 'pnl' });
  const asked = async (): Promise<void> => { const a = liveAsk(takesAlone); for (let i = 0; i < 3; i++) { src.ensure(BTC, () => {}, a.view, a.right, a.also, a.warm); await new Promise(r => setTimeout(r, 0)); } };
  // Without the tab: the map draws everyone's take profits alone (a split of traders needs liquidations or stops there), from everyone's file.
  await asked();
  assert.equal(froms.at(-1), AS_OF - MIN, 'the map alone: from everyone\'s orders');
  try {
    setPhoneDrawn(c => phoneDrawnViews(c, true));
    await asked();
    assert.equal(src.setOf({ liq: false, stops: false, takes: true, group: 'profitable' }).state, 'ready', 'the +PnL column draws its older file');
    assert.ok(froms.at(-1)! <= older - MIN, `asked from ${new Date(froms.at(-1)!).toISOString()}, the +PnL orders stood at ${new Date(older).toISOString()}`);
  } finally { setPhoneDrawn(null); }
});

/** A set as the words read it: its group, whether it stands, and when its positions and orders stood. */
const set = (group: LiqView['group'], liq: number | null, orders: number | null = null, ready = true, stops = true): Pick<LiqSet, 'view' | 'state' | 'levels' | 'asOfs'> =>
  ({ view: { liq: true, stops, takes: false, group }, state: ready ? 'ready' : 'loading', levels: ready ? ({} as LiqLevels) : null, asOfs: () => ({ liq, orders }) });

test('the columns of a split of traders on different snapshots say so, each behind the newest by its group and when; nothing where they agree', () => {
  const t0 = AS_OF, t1 = AS_OF - 30 * MIN, t2 = AS_OF - 60 * MIN;
  assert.equal(snapshotGap([set('all', t0), set('profitable', t0), set('losing', t0)]), '');
  assert.equal(snapshotGap([set('all', t0), set('profitable', t1), set('losing', t1)]), `+PnL, −PnL: positions as of ${clock(t1)}`, 'everyone a snapshot ahead');
  assert.equal(snapshotGap([set('profitable', t0), set('losing', t1)]), `−PnL: positions as of ${clock(t1)}`, 'the +PnL traders a snapshot ahead of the rest');
  // Positions and orders apart; the oldest first.
  assert.equal(snapshotGap([set('all', t0, t0), set('profitable', t1, t0), set('losing', t2, t1)]),
    `−PnL: positions as of ${clock(t2)} · +PnL: positions as of ${clock(t1)} · −PnL: stops as of ${clock(t1)}`);
  assert.equal(snapshotGap([set('all', null, t0, true, false), set('losing', null, t1, true, false)]), `−PnL: take profits as of ${clock(t1)}`, 'take profits on alone');
  // A column that does not stand says nothing of when; one standing column has nothing to differ from.
  assert.equal(snapshotGap([set('all', t0), set('losing', t1, null, false)]), '');
});

test('the split column\'s heading: the snapshot words as a warning first, and each group whose orders are missing named once', () => {
  const pair = splitPair(choice({ split: 'pnl' }), true)!;
  assert.deepEqual(splitNotes(pair, false, ['profitable', 'losing'], null, '+PnL, −PnL: positions as of 10:55'), [
    { text: '+PnL, −PnL: positions as of 10:55', role: 'warn' },
    { text: 'Liquidation and stop levels', role: 'name' },
    { text: '+PnL traders\' stops and take profits are not available yet.', role: 'warn' },
    { text: '−PnL traders\' stops and take profits are not available yet.', role: 'warn' },
  ]);
  // The old form: true names the group the split's orders come from, false none.
  assert.equal(splitNotes(pair, false, true).filter(l => l.role === 'warn').length, 1);
  assert.equal(splitNotes(pair, false, false).filter(l => l.role === 'warn').length, 0);
});

test('the map, the stripe and the Liq tab use these; the Liq tab draws a ready left half first and names whose total it weighs; the control is drawn again on a resize', () => {
  const heat = fs.readFileSync('src/app/panes/heat-pane.ts', 'utf8'), tab = fs.readFileSync('src/app/panes/liq-pane.ts', 'utf8'), stripe = fs.readFileSync('src/app/liq-stripe.ts', 'utf8');
  assert.match(heat, /const absent = \[\.\.\.new Set\(held\.filter\(set => set\.ordersAbsent\(\)\)\.map\(set => set\.view\.group\)\)\];/);
  // The take profits' line went to the settings button's tip (`splitTip`, 2026-12-03): the heading's notes are told none are shown.
  assert.match(heat, /const gap = traderSplit\(pair\.split\) \? snapshotGap\(held\) : '';\n\s+\/\/ How the take profits are drawn is said in the control's tip \(`splitTip`\)[^\n]*\n(?:\s+\/\/[^\n]*\n)*\s+const chosen = liveSplit\(state\.liqLevels\), narrow: HeadLine\[\] = [^\n]*\n\s+const notes: HeadLine\[\] = \[\.\.\.narrow, \.\.\.splitNotes\(pair, false, absent, stale, gap\)\]/);
  // The phone's columns (2026-11-29): each from its own set (the source's for its view, the right column's, or a set of its own), and the tab
  // empty only when no column stands and the summary's set does not either: a ready column draws though another is not there yet.
  assert.match(tab, /if \(viewKey\(v\) === viewKey\(src\.view\)\) return src;\n\s+if \(right && viewKey\(v\) === viewKey\(right\) && src\.right\) return src\.right;\n\s+return src\.setOf\(v\);/);
  assert.match(tab, /if \(cols\.every\(c => !c\.s\) && !sumS\) \{ this\.#setNote\(notes\); this\.#empty\(/);
  // Everyone's file missing with only the +PnL half standing: the foot notes each column that stands, never a column's levels unread
  // (reading them threw: reproduced on the page with everyone's order file blocked, 2026-11-27), and never a spread of the source itself,
  // whose getters a spread drops (`#noteSrc`).
  assert.doesNotMatch(tab, /liqNote\(\{ \.\.\.right, takesState: 'off' \}, right\.view, right\.levels!\.asOf\)/);
  assert.match(tab, /const notes = cols\.filter\(c => c\.s && c\.set\.levels\)\.map\(c => liqNote\(this\.#noteSrc\(c\.set, c\.view, false\), c\.view, c\.set\.levels!\.asOf\)\);/);
  // Every member forwarded, never a spread of the source (Sol, review 2026-11-29: a TP-alone split with only +PnL ready threw on the spread
  // source's missing asOfs), and the free file's attribution with it.
  assert.doesNotMatch(tab, /\{ \.\.\.set, takesState/);
  assert.match(tab, /asOfs: \(\) => set\.asOfs\(\), ordersOld: \(\) => set\.ordersOld\(\), ordersAbsent: \(\) => set\.ordersAbsent\(\),\n\s+liqOld: \(\) => set\.liqOld\(\), ordersOutOfDate: \(\) => set\.ordersOutOfDate\(\), attribution: \(\) => src\.attribution\(\),/);
  assert.match(tab, /who: trader \? groupName\('all'\) : ''/);
  assert.match(tab, /this\.#within\.textContent = note\?\.who \? `\$\{note\.who\} · \$\{span\}` : span;/);
  // Columns that do not fit say what is drawn instead: three give way to +PnL | −PnL, two to one series (`narrowFor`).
  assert.match(tab, /return \{ cols: cols\.slice\(1\), note: narrowNote\(splitName\('pnl'\)\) \};/);
  assert.match(tab, /return \{ cols: \[one\], note: narrowFor\(pair\) \};/);
  assert.equal(mapOnlyFor(), 'Three columns on the map only: Everyone');
  assert.match(fs.readFileSync('src/app/levels-control.ts', 'utf8'), /requestAnimationFrame\(\(\) => \{ if \(opened\?\.close === close\) \{ control\.sync\(\); place\(\); \} \}\);/);
});
