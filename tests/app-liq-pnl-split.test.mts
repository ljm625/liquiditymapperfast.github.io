// +PnL | −PnL (Karl, 2026-11-27: "the profitable cohort side by side with the non-profitable cohort"): the liquidation column split into the
// profitable traders and everyone else, the two parts of everyone, on one dollar scale, each column with its own take profits; everywhere one
// series is drawn (a column too narrow to split, the stripe without room for two lanes, the seam, the Depth pane) it is everyone's, the two
// added up. And the plus beside a Depth pane's menu that adds a Depth panel (the menu alone hid it).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LiqLevelsSource, leftSet, type LiqStanding } from '../src/app/liq-levels.ts';
import type { LiqAnswer } from '../src/app/liq-history.ts';
import { LIQ_SPLITS, plusUrls, readLiqLevels, splitFor, traderSplit, type LiqLevelSettings } from '../src/app/liq-url.ts';
import { FREE_VIEW, depthView, effectiveView, narrowView, ownTakes, sharedScale, splitPair, type LiqView } from '../src/app/liq-view.ts';
import { depthUnderSplit, narrowFor, pairDescription, pairSummary, splitChoiceName, splitName, subNames } from '../src/app/liq-words.ts';
import { ownScales, stripePlan } from '../src/app/liq-split.ts';
import { createLevelsControl, pressGroup, pressSplit, type LevelsModel } from '../src/app/levels-control.ts';
import { BTC } from '../src/shared/coins.ts';
import { FakeElement, FakePage } from './fake-dom.mts';

const MIN = 60_000;
const AS_OF = Date.UTC(2026, 10, 15, 11, 25);
const LEVELS_URL = 'http://127.0.0.1:8791/v1/btc/liquidations.json';
const U = plusUrls(LEVELS_URL)!;
const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0));
const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await tick(); };
const pnl = (s: Partial<LiqLevelSettings> = {}): LiqLevelSettings => readLiqLevels({ liq: true, stops: true, takes: false, split: 'pnl', ...s });

test('+PnL | −PnL is a fourth split, a split of traders: saved and read back, drawn where liquidations or stops are on', () => {
  assert.deepEqual(LIQ_SPLITS, ['none', 'kinds', 'groups', 'pnl', 'cohorts']);
  assert.equal(readLiqLevels({ liq: true, split: 'pnl' }).split, 'pnl');
  assert.deepEqual(['none', 'kinds', 'groups', 'pnl', 'cohorts'].map(s => traderSplit(s as 'none')), [false, false, true, true, true]);
  assert.equal(splitFor('pnl', { liq: true, stops: false }), 'pnl'); assert.equal(splitFor('pnl', { liq: false, stops: true }), 'pnl');
  assert.equal(splitFor('pnl', { liq: false, stops: false }), 'none', 'take profits alone are never split');
});

test('its two columns: the +PnL traders then everyone else, both of the chosen kinds, each with its own take profits, on one dollar scale', () => {
  const pair = splitPair(pnl({ takes: true }), true)!;
  assert.deepEqual(pair, { split: 'pnl', left: { liq: true, stops: true, takes: true, group: 'profitable' }, right: { liq: true, stops: true, takes: true, group: 'losing' } });
  assert.equal(ownTakes(pair), true); assert.equal(sharedScale(pair), true);
  // The other splits keep their rules: the take profits with the left column; Everyone | +PnL on a scale each.
  const groups = splitPair(readLiqLevels({ liq: true, stops: true, takes: true, split: 'groups' }), true)!, kinds = splitPair(readLiqLevels({ liq: true, stops: true, takes: true, split: 'kinds' }), true)!;
  assert.equal(ownTakes(groups), false); assert.equal(groups.right.takes, false); assert.equal(sharedScale(groups), false);
  assert.equal(ownTakes(kinds), false); assert.equal(sharedScale(kinds), true);
  assert.equal(splitPair(pnl(), false), null, 'without Plus nothing is split');
});

test('one series under +PnL | −PnL is everyone\'s: the source\'s view, a column too narrow to split, the Depth pane', () => {
  const s = pnl({ takes: true, group: 'losing' }), pair = splitPair(s, true)!;
  const everyone = { liq: true, stops: true, takes: true, group: 'all' };
  assert.deepEqual(narrowView(pair), everyone, 'the two columns added up, never the left one alone');
  assert.deepEqual(effectiveView(s, true), everyone, 'the source keeps everyone\'s as its one series');
  assert.deepEqual(depthView(s, true), everyone, 'the Depth pane draws everyone\'s, not the saved Traders');
  assert.deepEqual(effectiveView(s, false), FREE_VIEW);
  // A kept split (take profits alone): drawn as none, the saved group counts.
  assert.deepEqual(depthView(pnl({ liq: false, stops: false, takes: true, group: 'losing' }), true), { liq: false, stops: false, takes: true, group: 'losing' });
  // Everyone | +PnL still draws its left column (everyone's) as its one series; Liquidations | Stops the two kinds added up where too narrow.
  const groups = readLiqLevels({ liq: true, stops: true, split: 'groups' });
  assert.deepEqual(effectiveView(groups, true), splitPair(groups, true)!.left);
  assert.deepEqual(narrowView(splitPair(readLiqLevels({ liq: true, stops: true, group: 'profitable', split: 'kinds' }), true)!), { liq: true, stops: true, takes: false, group: 'profitable' });
});

test('its words: named from the groups\' own names, each column captioned by its group, each column\'s take-profit bars, what it falls back to', () => {
  const pair = splitPair(pnl({ takes: true }), true)!;
  assert.equal(splitName('pnl'), '+PnL | −PnL'); assert.equal(splitChoiceName('pnl'), '+PnL | −PnL');
  assert.equal(splitName('groups'), 'Everyone | +PnL', 'the others as they were');
  assert.deepEqual(subNames(pair), ['+PnL', '−PnL']);
  assert.equal(pairSummary(pair), 'Left: +PnL · Right: −PnL · Curve: Liq + stops · TP curve');
  assert.equal(pairSummary(splitPair(readLiqLevels({ liq: true, stops: true, takes: true, split: 'groups' }), true)!), 'Left: Everyone · Right: +PnL · Curve: Liq + stops · TP curve on the left');
  assert.equal(pairDescription(pair), 'Left column: +PnL traders. Right column: −PnL traders. Curve: Liquidation and stop levels. Take-profit bars shown.');
  assert.equal(narrowFor(pair), 'Too narrow to split: Everyone');
  assert.equal(narrowFor({ split: 'kinds' }), 'Too narrow to split: Liq + stops');
  assert.equal(depthUnderSplit('pnl'), 'Under +PnL | −PnL the Depth pane draws everyone\'s levels.');
  assert.equal(depthUnderSplit('groups'), 'Under Everyone | +PnL the Depth pane draws everyone\'s levels.');
});

test('the stripe under +PnL | −PnL: a lane for each group with room, everyone\'s take profits by the live edge, everyone\'s levels in one lane without room', () => {
  const pair = splitPair(pnl({ takes: true }), true)!;
  assert.deepEqual(stripePlan(pair, true), { two: true, captions: ['Liq + stops · +PnL', 'Liq + stops · −PnL'], takes: 'Take profits · Everyone', whose: ['+PnL', '−PnL'], takesWhose: 'Everyone', standalone: true });
  assert.deepEqual(stripePlan(pair, false), { two: false, captions: ['Liq + stops · Everyone'], takes: 'Take profits · Everyone', whose: [null, null], takesWhose: null, standalone: false });
  // Everyone | +PnL as it was.
  const groups = splitPair(readLiqLevels({ liq: true, stops: true, takes: true, split: 'groups' }), true)!;
  assert.deepEqual(stripePlan(groups, true).captions, ['Liq + stops · Everyone', 'Liq + stops · +PnL']);
  assert.equal(stripePlan(groups, true).takes, 'Take profits · Everyone');
});

test('a column\'s largest row is its own levels\' alone: its take profits are a dashed curve on a scale of their own (2026-11-30), never in LEVEL MAX', () => {
  const sc = (maxLevel: number, maxCum = 10): { maxLevel: number; maxCum: number } => ({ maxLevel, maxCum });
  assert.deepEqual(ownScales(sc(5), sc(3)), [sc(5), sc(3)]);
  assert.deepEqual(ownScales(null, sc(3)), [null, sc(3)], 'a column with nothing to draw has no maxima');
});

/** A levels model over a plain choice, recording what the control writes. */
function model(choice: LiqLevelSettings, member = true): LevelsModel & { writes: Partial<LiqLevelSettings>[] } {
  let c = choice; const listeners = new Set<() => void>(), writes: Partial<LiqLevelSettings>[] = [];
  return { writes, get: () => c, set: change => { writes.push(change); c = readLiqLevels({ ...c, ...change }); for (const l of listeners) l(); }, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; }, member: () => member };
}

test('the levels control: +PnL | −PnL is offered under Split; under it no group is chosen and a group pressed ends it; an opener that draws one series says so', () => {
  assert.deepEqual(pressSplit(readLiqLevels({ liq: false, stops: false, takes: true }), 'pnl', true), { change: { split: 'pnl', liq: true } }, 'liquidations come on, as for Everyone | +PnL');
  assert.deepEqual(pressSplit(pnl(), 'pnl', false), 'plus');
  assert.deepEqual(pressGroup(pnl(), 'profitable', true), { change: { group: 'profitable', split: 'none' } });
  const done = new FakePage().install();
  try {
    const m = model(readLiqLevels({ liq: true, stops: true, takes: false, group: 'all' }));
    const c = createLevelsControl(m, { locked: () => { throw new Error('no lock for a member'); } });
    const root = c.root as unknown as FakeElement, opts = root.querySelectorAll('.lv-opt'), radios = root.querySelectorAll('.lv-radio');
    assert.deepEqual(opts.map(o => o.querySelector('.lv-opt-label')!.textContent), ['None', 'Liquidations | Stops', 'Everyone | +PnL', '+PnL | −PnL', 'Everyone | +PnL | −PnL']);
    opts[3]!.click();
    assert.deepEqual(m.writes.at(-1), { split: 'pnl' });
    assert.deepEqual(opts.map(o => o.getAttribute('aria-checked')), ['false', 'false', 'false', 'true', 'false']);
    assert.deepEqual(radios.map(r => r.getAttribute('aria-checked')), ['false', 'false', 'false'], 'no group chosen: each column has its own');
    assert.equal(root.querySelector('.lv-sum')!.textContent, 'Left: +PnL · Right: −PnL · Curve: Liq + stops');
    radios[2]!.click();
    assert.deepEqual(m.writes.at(-1), { group: 'losing', split: 'none' }, 'a group pressed ends the split');
    c.destroy();
    // Opened from the first Depth pane (one series whatever the split): the live line says what it draws, the note why.
    const d = model(pnl());
    const dc = createLevelsControl(d, { locked: () => {}, oneSeries: () => depthUnderSplit('pnl') });
    const droot = dc.root as unknown as FakeElement;
    assert.equal(droot.querySelector('.lv-sum')!.textContent, 'Curve: Liq + stops', 'everyone\'s, not a left and a right column');
    assert.equal(droot.querySelector('.lv-split-kept')!.textContent, 'Under +PnL | −PnL the Depth pane draws everyone\'s levels.');
    assert.equal(droot.querySelector('.lv-split-kept')!.hidden, false);
    dc.destroy();
    // An opener drawing the split says nothing more (null), and '' draws one series with nothing added (Liquidations | Stops in a Depth pane).
    const k = model(readLiqLevels({ liq: true, stops: true, split: 'kinds' }));
    const kc = createLevelsControl(k, { locked: () => {}, oneSeries: () => '' });
    assert.equal((kc.root as unknown as FakeElement).querySelector('.lv-sum')!.textContent, 'Curve: Liq + stops');
    assert.equal((kc.root as unknown as FakeElement).querySelector('.lv-split-kept')!.hidden, true);
    kc.destroy();
    const n = model(pnl());
    const nc = createLevelsControl(n, { locked: () => {}, oneSeries: () => null });
    assert.equal((nc.root as unknown as FakeElement).querySelector('.lv-sum')!.textContent, 'Left: +PnL · Right: −PnL · Curve: Liq + stops');
    nc.destroy();
  } finally { done(); }
});

// The service's files, as app-liq-losing.test.mts serves them: everyone's and the +PnL traders' of one snapshot, and their orders.
type Bins = number[][];
const snap = (asOf: number): Record<string, number> => ({ asOf, createdAt: asOf + 35 * MIN, fetchedAt: asOf + 41 * MIN });
const free = (bins: Bins): Record<string, unknown> => ({ v: 2, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { id: 'x', ...snap(AS_OF), completedAt: AS_OF }, mark: 100, positions: 10, withLiquidation: 8, longSize: 1, shortSize: 1, step: 10, bins, beyond: { longUsd: 0, shortUsd: 0 } });
const groups = (profitable: Bins): Record<string, unknown> => ({ v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { id: 'x', ...snap(AS_OF), completedAt: AS_OF }, mark: 100, step: 10,
  groups: { profitable: { positions: 4, withLiquidation: 4, longSize: 1, shortSize: 1, bins: profitable, beyond: { longUsd: 0, shortUsd: 0 } } } });
const kind = (bins: Bins, orders: number): Record<string, unknown> => ({ orders, wallets: orders, bins, beyond: { longUsd: 0, shortUsd: 0 }, cut: { longUsd: 0, shortUsd: 0 } });
const triggers = (stops: Bins, takes: Bins): Record<string, unknown> => ({ v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { ...snap(AS_OF), ordersAt: AS_OF }, mark: 100, markFrom: 'positions', step: 10, orders: 9, triggers: 8, entries: 0, unsized: { orders: 0, wallets: 0 },
  stops: kind(stops, 6), takes: kind(takes, 4) });
const triggerGroups = (stops: Bins, takes: Bins): Record<string, unknown> => ({ v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { ...snap(AS_OF), ordersAt: AS_OF }, mark: 100, markFrom: 'positions', step: 10,
  groups: { profitable: { stops: kind(stops, 2), takes: kind(takes, 1), unsized: { orders: 0, wallets: 0 } } } });
const ALL: Bins = [[7, 0, 150, 0, 0, 3, 0, 100, 0], [8, 50, 100, 0, 0, 2, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200], [13, 0, 0, 80, 0, 0, 1, 0, 80]];
const PROF: Bins = [[7, 0, 50, 0, 0, 1, 0, 50, 0], [8, 0, 100, 0, 0, 1, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200]];
const STOPS: Bins = [[8, 300, 100, 0, 0, 2, 0, 300, 0], [12, 0, 0, 50, 150, 0, 3, 0, 100]];
const STOPS_P: Bins = [[8, 100, 0, 0, 0, 1, 0, 100, 0], [12, 0, 0, 0, 150, 0, 1, 0, 100]];
const TAKES: Bins = [[6, 0, 0, 0, 70, 0, 1, 0, 70], [14, 40, 20, 0, 0, 2, 0, 40, 0]];
const TAKES_P: Bins = [[14, 0, 20, 0, 0, 1, 0, 20, 0]];
/** All a standing holds, both sides (its running sums end at the totals). */
const total = (s: LiqStanding | null): number => s ? s.long[s.long.length - 1]! + s.short[s.short.length - 1]! : NaN;

test('the source under +PnL | −PnL: everyone\'s as its one series, the −PnL traders\' as the right column, theirs as a set of its own, each with its own take profits', async () => {
  let now = AS_OF + 45 * MIN;
  const asked: string[] = [];
  const files: Record<string, LiqAnswer> = { [U.groups]: { status: 200, body: groups(PROF) }, [U.triggers]: { status: 200, body: triggers(STOPS, TAKES) }, [U.triggersGroups]: { status: 200, body: triggerGroups(STOPS_P, TAKES_P) } };
  const src = new LiqLevelsSource(async url => { if (url.includes('hyperliquid')) return []; asked.push(url); return free(ALL); }, () => now, () => LEVELS_URL,
    async url => { asked.push(url); return files[url] ?? { status: 404, body: null }; }, { pass: () => 'v1.pass.sig', refused: () => {} });
  const choice = pnl({ takes: true }), pair = splitPair(choice, true)!;
  src.ensure(BTC, () => {}, effectiveView(choice, true), pair.right); await settle();
  assert.equal(new Set(asked).size, asked.length, 'no file asked twice');
  assert.ok([LEVELS_URL, U.groups, U.triggers, U.triggersGroups].every(u => asked.includes(u)), 'every file both columns need, from the right column\'s needs');
  const left = leftSet(src, pair), right = src.right!;
  assert.notEqual(left, src, 'the left column is a set of its own'); assert.equal(leftSet(src, splitPair(readLiqLevels({ liq: true, split: 'groups' }), true)!), src);
  assert.deepEqual([src.state, left.state, right.state], ['ready', 'ready', 'ready']);
  assert.deepEqual([src.view.group, left.view.group, right.view.group], ['all', 'profitable', 'losing']);
  // Their levels and the rest's add up to everyone's (Liq + stops), bin by bin through the totals.
  assert.equal(total(left.standing()) + total(right.standing()), total(src.standing()));
  assert.ok(total(left.standing()) > 0 && total(right.standing()) > 0);
  // Each column's own take profits: theirs (20) and the rest's (130 − 20), which add up to everyone's beside the source's curve.
  assert.deepEqual([src.takesStateOf(pair.left), src.takesStateOf(pair.right)], ['ready', 'ready']);
  assert.equal(total(src.takesStandingOf(pair.left)), 20); assert.equal(total(src.takesStandingOf(pair.right)), 110); assert.equal(total(src.takesStanding()), 130);
  // A view without take profits has none, and says off.
  const plain: LiqView = { ...pair.left, takes: false };
  assert.equal(src.takesStandingOf(plain), null); assert.equal(src.takesStateOf(plain), 'off');
  now += MIN;
});

test('the painters take the left column from its own set and each column\'s take profits under +PnL | −PnL (map, stripe, phone tab)', () => {
  const heat = fs.readFileSync('src/app/panes/heat-pane.ts', 'utf8'), stripe = fs.readFileSync('src/app/liq-stripe.ts', 'utf8'), tab = fs.readFileSync('src/app/panes/liq-pane.ts', 'utf8');
  assert.match(heat, /const sets: \(LiqSet \| null\)\[\] = cols\.map\(\(col, i\) => i === n - 1 \? src\.right : i === 0 \? leftSet\(src, pair\) : src\.setOf\(col\)\);/);
  assert.match(heat, /const shared = sharedScale\(pair\)/);
  assert.match(stripe, /const leftLaneSet = \(src: LiqLevelsSource, plan: StripePlan, pair: LiqPair \| null\): LiqSet => plan\.two && pair \? leftSet\(src, pair\) : src;/);
  assert.match(stripe, /painted\.lanes = \{ levels: lanes\.levels, takes: lanes\.takes, whose: plan\.whose\[0\], takesWhose: plan\.takesWhose, set: own \? null : left \};/);
  assert.match(heat, /const stands = stripeStands\(src, plan, pair\);/);
  // The phone's columns (2026-11-29): each column's set its own (`#setOf`), its own take profits beside it, one dollar scale across the columns
  // with a small column drawn larger by a round factor its badge says (`magnifier`).
  assert.match(tab, /const set = this\.#setOf\(view, right\), why = whyOf\(set\), s = why \? null : set\.standing\(\), takes = takesBeside\(view\);/);
  assert.match(tab, /const ts = s && takes && src\.takesStateOf\(view\) === 'ready' \? src\.takesStandingOf\(view\) : null;/);
  // One dollar scale across the columns, never a column drawn larger (Sol and the owner's rule of 2026-11-21: a small column reads small).
  assert.match(tab, /const maxLevel = Math\.max\(1, \.\.\.cols\.map\(c => c\.prof\?\.maxLevel \?\? 0\)\), maxCum = Math\.max\(1, \.\.\.cols\.map\(c => c\.prof\?\.maxCum \?\? 0\)\), maxTake = Math\.max\(1, \.\.\.cols\.map\(c => c\.tprof\?\.maxCum \?\? 0\)\);/);
  assert.doesNotMatch(tab, /magnifier/);
  // Each opener tells the control what it draws (Sol, review 2026-11-27): the column where too narrow, the Depth pane. The phone's Liq tab
  // opens none: its buttons are the control (2026-11-29).
  assert.match(heat, /oneSeries: \(\) => \{ const pair = liveSplit\(this\.store\.state\.liqLevels\); return pair && !liqSplitDrawn\(this\.store\.state\) \? narrowFor\(pair\) : null; \}/);
  assert.doesNotMatch(tab, /toggleLevels\(/);
  assert.match(fs.readFileSync('src/app/panes/lower-panes.ts', 'utf8'), /\{ oneSeries: \(\) => \{ const under = this\.setup\.allUnder\(\); return under \? depthUnderSplit\(under\) : ''; \}, depthFrom: this\.setup\.id \}/);
});

test('a Depth pane\'s plus beside its menu adds a Depth panel, shown while one can be added (Karl, 2026-11-27: "I can\'t find that option in the UI")', () => {
  const layout = fs.readFileSync('src/app/layout.ts', 'utf8'), main = fs.readFileSync('src/app/main.ts', 'utf8'), css = fs.readFileSync('src/app/styles.css', 'utf8');
  // The page's item is also a button (MenuItem.button), and the layout shows it beside the menu of a pane under the map while it is offered.
  assert.match(main, /\[\{ id: 'add-depth', label: t\('Add a Depth panel'\), button: true \}\]/);
  assert.match(layout, /const add = m\.kind === 'strip' \? el\('button', \{ type: 'button', class: 'pane-add', hidden: true, onclick: \(\) => \{ const item = this\.#buttonItem\(m\.id\); if \(item\) this\.onPaneItem\(m\.id, item\.id\); \} \}\) : null;/);
  assert.match(layout, /const tools = el\('div', \{ class: 'pane-tools' \}, \.\.\.\(max \? \[max\] : \[\]\), \.\.\.\(add \? \[add\] : \[\]\), more, \.\.\.\(m\.closable \? \[close\] : \[\]\)\);/);
  assert.match(layout, /#buttonItem\(id: string\): MenuItem \| null \{ return this\.paneItems\(id\)\.find\(item => item\.button\) \?\? null; \}/);
  assert.match(layout, /button\.hidden = !item;/);
  // Shown and hidden again with every layout of the page (a copy added or closed, the phone's layout, the Depth switch).
  assert.match(main, /arrange\.rebuild\(\);\n\s+arrange\.refreshPaneItems\(\);/);
  // It keeps the header's room and draws a plus; hidden, it takes none.
  assert.match(css, /\.pane-add\[hidden\] \{ display: none; \}/);
  assert.match(css, /\.pane-head\.has-tools:has\(> \.pane-tools > \.pane-add:not\(\[hidden\]\)\):has\(> \.pane-tools > \.pane-range\):has\(> \.pane-tools > \.pane-max\) \{ padding-right: 120px; \}/);
});
