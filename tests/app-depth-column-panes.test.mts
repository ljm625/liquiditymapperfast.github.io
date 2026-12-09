// The Depth panes a split asks for, offered in words at the foot of the levels control (Karl, 2026-11-27: "what I still am not finding is how
// to open multiple rows with different depth charts", after the plus beside a Depth pane's menu, itself added because the menu alone was not
// found): under a split, a Depth pane on Levels for each column none draws yet; from a Depth pane otherwise "Add a Depth panel" as its plus.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEPTH_PANES_MAX, columnDepthViews, columnPanes, type ColumnPanesState, type DepthCopy } from '../src/app/depth-copies.ts';
import { DEPTH_DEFAULT, LIQ_DEFAULT, type DepthSettings } from '../src/app/depth-settings.ts';
import { readLiqLevels, type LiqLevelSettings } from '../src/app/liq-url.ts';
import { depthView, splitPair, type LiqView } from '../src/app/liq-view.ts';
import { columnPanesLabel, depthPanesFull } from '../src/app/liq-words.ts';
import { createLevelsControl, levelsOffers, type LevelsAction, type LevelsModel } from '../src/app/levels-control.ts';
import { FakeElement, FakePage } from './fake-dom.mts';

const choice = (s: Partial<LiqLevelSettings>): LiqLevelSettings => readLiqLevels({ liq: true, stops: true, takes: false, ...s });
const pairOf = (s: Partial<LiqLevelSettings>) => splitPair(choice(s), true)!;
const view = (group: LiqView['group'], kinds: Partial<LiqView> = {}): LiqView => ({ liq: true, stops: true, takes: false, group, ...kinds });
const NEAR: DepthSettings = { ...LIQ_DEFAULT, preset: 'near' };
const state = (s: Partial<ColumnPanesState> = {}): ColumnPanesState & { show: { depth: boolean; oi: boolean } } =>
  ({ show: { depth: true, oi: true }, depthSource: 'liq', depthFirst: true, depthCopies: [], depthBands: DEPTH_DEFAULT, liqBands: NEAR, ...s }) as ColumnPanesState & { show: { depth: boolean; oi: boolean } };
const copy = (n: number, levels: LiqView, source: DepthCopy['source'] = 'liq'): DepthCopy => ({ n, source, depthBands: DEPTH_DEFAULT, liqBands: LIQ_DEFAULT, levels });
const groups = (views: readonly LiqView[]): string[] => views.map(v => v.group);

test('a Depth pane for each column: each column\'s traders with the kinds the first pane draws, or under Liquidations | Stops each kind', () => {
  assert.deepEqual(columnDepthViews(pairOf({ split: 'pnl', takes: true })), [view('profitable', { takes: true }), view('losing', { takes: true })]);
  assert.deepEqual(columnDepthViews(pairOf({ split: 'cohorts' })), [view('all'), view('profitable'), view('losing')]);
  // Everyone | +PnL leaves the take profits to the left column; a Depth pane of the +PnL traders draws them as the first pane does.
  assert.deepEqual(columnDepthViews(pairOf({ split: 'groups', takes: true })), [view('all', { takes: true }), view('profitable', { takes: true })]);
  assert.deepEqual(columnDepthViews(pairOf({ split: 'kinds', takes: true, group: 'losing' })), [
    { liq: true, stops: false, takes: true, group: 'losing' }, { liq: false, stops: true, takes: false, group: 'losing' }]);
});

test('the panes still needed: none for a column a Depth pane on Levels draws; each a copy on Levels with the first pane\'s bands, after the last Depth pane', () => {
  const pnl = pairOf({ split: 'pnl' }), first = depthView(choice({ split: 'pnl' }), true);
  assert.equal(first.group, 'all', 'under a split of traders the first pane draws everyone\'s');
  const plan = columnPanes(pnl, state(), first);
  assert.deepEqual(groups(plan.views), ['profitable', 'losing']);
  assert.deepEqual(plan.added, [2, 3]); assert.equal(plan.after, 'depth');
  assert.deepEqual(plan.patch!.depthCopies, [{ n: 2, source: 'liq', depthBands: DEPTH_DEFAULT, liqBands: NEAR, levels: view('profitable') }, { n: 3, source: 'liq', depthBands: DEPTH_DEFAULT, liqBands: NEAR, levels: view('losing') }]);
  assert.deepEqual(plan.patch!.show, { depth: true, oi: true }, 'the other panes untouched');
  // A copy on Levels drawing a column already: only the other; one on the order book draws none; one of other kinds is another view.
  assert.deepEqual(groups(columnPanes(pnl, state({ depthCopies: [copy(2, view('profitable'))] }), first).views), ['losing']);
  assert.deepEqual(groups(columnPanes(pnl, state({ depthCopies: [copy(2, view('profitable'), 'book')] }), first).views), ['profitable', 'losing']);
  assert.deepEqual(groups(columnPanes(pnl, state({ depthCopies: [copy(2, view('profitable', { stops: false }))] }), first).views), ['profitable', 'losing']);
  // Every column drawn: nothing to offer.
  const both = columnPanes(pnl, state({ depthCopies: [copy(2, view('profitable')), copy(5, view('losing'))] }), first);
  assert.deepEqual(both.views, []); assert.equal(both.patch, null);
  // The new ones go after the last Depth pane, numbered in the gaps.
  const after = columnPanes(pnl, state({ depthCopies: [copy(3, view('all'), 'book')] }), first);
  assert.equal(after.after, 'depth:3'); assert.deepEqual(after.added, [2, 4]);
});

test('everyone\'s column is the first pane\'s where it is on Levels; on the order book, or closed beside copies, everyone gets a pane too', () => {
  const groupsPair = pairOf({ split: 'groups' }), first = depthView(choice({ split: 'groups' }), true);
  assert.deepEqual(groups(columnPanes(groupsPair, state(), first).views), ['profitable']);
  assert.deepEqual(groups(columnPanes(groupsPair, state({ depthSource: 'book' }), first).views), ['all', 'profitable']);
  assert.deepEqual(groups(columnPanes(pairOf({ split: 'cohorts' }), state(), first).views), ['profitable', 'losing']);
  const closed = columnPanes(groupsPair, state({ depthFirst: false, depthCopies: [copy(2, view('all'), 'book')] }), first);
  assert.deepEqual(groups(closed.views), ['all', 'profitable']); assert.equal(closed.patch!.depthFirst, false, 'a first pane closed beside a copy stays closed');
  // Liquidations | Stops: each kind of the chosen traders, the first pane drawing them added up.
  const kinds = columnPanes(pairOf({ split: 'kinds', group: 'profitable' }), state(), depthView(choice({ split: 'kinds', group: 'profitable' }), true));
  assert.deepEqual(kinds.views.map(v => [v.liq, v.stops, v.group]), [[true, false, 'profitable'], [false, true, 'profitable']]);
});

test('with Depth off, adding them switches it on as the top bar does, the first pane back too; past four panes in all nothing is added', () => {
  const pnl = pairOf({ split: 'pnl' }), first = depthView(choice({ split: 'pnl' }), true);
  const off = columnPanes(pnl, state({ show: { depth: false }, depthFirst: false, depthCopies: [copy(2, view('all'), 'book')] }), first);
  assert.deepEqual(groups(off.views), ['profitable', 'losing']);
  assert.equal(off.patch!.show.depth, true); assert.equal(off.patch!.depthFirst, true, 'the top bar\'s switch brings every Depth pane back');
  assert.equal(off.after, 'depth:2');
  // The first pane back on Levels draws everyone's column itself.
  assert.deepEqual(groups(columnPanes(pairOf({ split: 'groups' }), state({ show: { depth: false }, depthFirst: false, depthCopies: [copy(2, view('losing'), 'book')] }), first).views), ['profitable']);
  // The first and two copies: one more fits, two do not; nothing is added then, and the words say why.
  const full = columnPanes(pnl, state({ depthCopies: [copy(2, view('all'), 'book'), copy(3, view('all', { stops: false }))] }), first);
  assert.deepEqual(groups(full.views), ['profitable', 'losing']); assert.equal(full.patch, null);
  assert.ok(columnPanes(pnl, state({ depthCopies: [copy(2, view('all'), 'book'), copy(3, view('profitable'))] }), first).patch, 'one more fits');
  assert.equal(DEPTH_PANES_MAX, 4);
  assert.equal(depthPanesFull(DEPTH_PANES_MAX), 'At most 4 Depth panels: close one first.');
});

test('the words name the columns as the split does: traders by their group, Liquidations | Stops by their kind', () => {
  assert.equal(columnPanesLabel([view('profitable'), view('losing')], 'pnl'), 'Add Depth panels for +PnL and −PnL');
  assert.equal(columnPanesLabel([view('losing')], 'pnl'), 'Add a Depth panel for −PnL');
  assert.equal(columnPanesLabel([view('all'), view('profitable'), view('losing')], 'cohorts'), 'Add Depth panels for Everyone, +PnL and −PnL');
  assert.equal(columnPanesLabel(columnDepthViews(pairOf({ split: 'kinds' })), 'kinds'), 'Add Depth panels for Liquidations and Stops');
});

/** A levels model over a plain choice. */
function model(c: LiqLevelSettings): LevelsModel {
  return { get: () => c, set: () => {}, subscribe: () => () => {}, member: () => true };
}

test('the control shows the page\'s action at its foot where it was opened for it; a press runs it and closes, one that cannot be done says why', () => {
  const done = new FakePage().install(), was = levelsOffers.depth;
  try {
    const asked: unknown[] = [], ran: string[] = [], closed: string[] = [];
    let offer: LevelsAction | null = { label: 'Add Depth panels for +PnL and −PnL', refused: null, run: () => { ran.push('pnl'); offer = null; } };
    levelsOffers.depth = from => { asked.push(from); return offer; };
    const c = createLevelsControl(model(choice({ split: 'pnl' })), { locked: () => {}, depthFrom: 'depth', done: () => closed.push('closed') });
    const root = c.root as unknown as FakeElement, act = root.querySelector('.lv-act')!;
    assert.deepEqual(asked, ['depth'], 'asked where it was opened');
    assert.equal(act.hidden, false); assert.equal(act.textContent, 'Add Depth panels for +PnL and −PnL');
    assert.equal(act.getAttribute('aria-disabled'), null);
    const foot = root.querySelector('.lv-foot')!;
    assert.ok(foot.children.indexOf(act) > foot.children.indexOf(root.querySelector('.lv-split-kept')!), 'under the note on what the Depth pane draws');
    act.click();
    assert.deepEqual(ran, ['pnl']); assert.deepEqual(closed, ['closed']);
    assert.equal(act.hidden, true, 'drawn again: nothing left to offer');
    c.destroy();
    // One that cannot be done: muted, its reason on a press, nothing run, nothing closed.
    offer = { label: 'Add a Depth panel', refused: 'At most 4 Depth panels: close one first.', run: () => { ran.push('copy'); } };
    const r = createLevelsControl(model(choice({})), { locked: () => {}, depthFrom: 'depth:2', hideSplit: true, done: () => closed.push('closed') });
    const ract = (r.root as unknown as FakeElement).querySelector('.lv-act')!;
    assert.equal(ract.getAttribute('aria-disabled'), 'true');
    ract.click();
    assert.deepEqual(ran, ['pnl']); assert.deepEqual(closed, ['closed']);
    const flash = (r.root as unknown as FakeElement).querySelector('.lv-flash')!;
    assert.equal(flash.hidden, false); assert.equal(flash.textContent, 'At most 4 Depth panels: close one first.');
    assert.deepEqual(asked.at(-1), 'depth:2');
    r.destroy();
    // Opened for nothing of the kind (the Plus demo): not asked, nothing shown.
    const before = asked.length;
    const demo = createLevelsControl(model(choice({})), { locked: () => {}, hideSplit: true });
    assert.equal(asked.length, before); assert.equal((demo.root as unknown as FakeElement).querySelector('.lv-act')!.hidden, true);
    demo.destroy();
  } finally { levelsOffers.depth = was; done(); }
});

test('the page offers it: under a split from the column, the Liq levels panel, the Liq tab and the first Depth pane; from a Depth pane otherwise its plus\'s words', () => {
  const main = fs.readFileSync('src/app/main.ts', 'utf8');
  assert.match(main, /levelsOffers\.depth = from => \{\n\s+if \(isPhone\(\)\) return null;/);
  assert.match(main, /if \(pair && \(from === null \|\| from === 'depth'\)\) \{\n\s+const plan = columnPanes\(pair, s, liveDepthView\(s\.liqLevels\)\);\n\s+if \(plan\.views\.length\) return \{ label: columnPanesLabel\(plan\.views, pair\.split\), refused: plan\.patch \? null : depthPanesFull\(DEPTH_PANES_MAX\), run: addColumnPanes \};/);
  assert.match(main, /return \{ label: t\('Add a Depth panel'\), refused: canAddDepth\(s\.depthFirst, s\.depthCopies\) \? null : depthPanesFull\(DEPTH_PANES_MAX\), run: \(\) => arrange\.onPaneItem\(from, 'add-depth'\) \};/);
  // Each new pane right under the one before it, the first after the last Depth pane.
  assert.match(main, /for \(const n of plan\.added\) \{ depthPlaceAfter\.set\(n, after\); after = depthCopyId\(n\); \}\n\s+store\.set\(plan\.patch\);/);
  const opener = (file: string, re: RegExp): void => assert.match(fs.readFileSync(file, 'utf8'), re, file);
  opener('src/app/panes/heat-pane.ts', /toggleLevels\(button, this\.store, \{ oneSeries: \(\) => \{[\s\S]{0,600}?\}, depthFrom: null \}\);/);
  // The phone's Liq tab opens no Levels control since 2026-11-29: its buttons are the control, and a phone has no Depth panels to offer.
  assert.doesNotMatch(fs.readFileSync('src/app/panes/liq-pane.ts', 'utf8'), /toggleLevels\(/);
  opener('src/app/liq-panel.ts', /createLevelsControl\(store, \{ locked: [^\n]*, depthFrom: null \}\)/);
  opener('src/app/panes/lower-panes.ts', /depthUnderSplit\(under\) : ''; \}, depthFrom: this\.setup\.id \} : \{ hideSplit: true, depthFrom: this\.setup\.id \}\);/);
  const lc = fs.readFileSync('src/app/levels-control.ts', 'utf8');
  assert.match(lc, /createLevelsControl\(store, \{ locked: \(\) => lockedFrom\(anchor\)\(\), done: \(\) => close\(true\), \.\.\.options \}\);/, 'the popover closes once it is done');
  assert.match(lc, /close: \(\) => close\(true\), done: \(\) => close\(true\), \.\.\.options \}\);/, 'the sheet too');
});
