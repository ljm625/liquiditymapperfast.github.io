import test from 'node:test';
import assert from 'node:assert/strict';
import { LiqLevelsSource, binsIn, laterPair, liqRows, parseLiqGroups, parseLiqLevels, parseTriggerGroups, parseTriggers, subtractLevels, subtractTriggers, type LiqLevels } from '../src/app/liq-levels.ts';
import { DAY_MS, LiqHistory, MAX_DAYS, dayText, familiesFor, historyUrls, subtractRows, type HistRow, type LiqAnswer } from '../src/app/liq-history.ts';
import { LIQ_GROUPS, LIQ_LEVELS_URL, plusUrls, readLiqLevels } from '../src/app/liq-url.ts';
import { FREE_VIEW, groupName, groupTitle, ordersFamilyOf, viewKey, type LiqView } from '../src/app/liq-view.ts';
import { groupStep, losingDefinition, pressGroup } from '../src/app/levels-control.ts';
import { liqNote, liqWhy, ordersAbsent } from '../src/app/liq-words.ts';
import { BTC } from '../src/shared/coins.ts';

/**
 * The −PnL traders (`LiqGroup` 'losing', Discord request of 2026-11-26): everyone's levels less the +PnL traders', worked out on the page
 * from one snapshot's two files. Three groups give three series, +PnL and −PnL add up to everyone bin by bin, nothing is subtracted across
 * two snapshots, and where the +PnL part is missing nothing is drawn under the −PnL name.
 */
const MIN = 60_000;
const AS_OF = Date.UTC(2026, 10, 15, 11, 25);
const LEVELS_URL = 'http://127.0.0.1:8791/v1/btc/liquidations.json';
const U = plusUrls(LEVELS_URL)!;
const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0));
const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await tick(); };
const view = (v: Partial<LiqView>): LiqView => ({ ...FREE_VIEW, ...v });

/** A snapshot's times: HyperTracker's (created 35 minutes after the positions), or a live one (`asOf` = `createdAt`). */
const snap = (asOf: number, live: boolean): Record<string, number> => live ? { asOf, createdAt: asOf, fetchedAt: asOf + 1_000 } : { asOf, createdAt: asOf + 35 * MIN, fetchedAt: asOf + 41 * MIN };
type Bins = number[][];
const free = (bins: Bins, asOf = AS_OF, live = false, positions = 10): Record<string, unknown> => ({ v: 2, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { id: 'x', ...snap(asOf, live), completedAt: asOf }, mark: 100, positions, withLiquidation: 8, longSize: 1, shortSize: 1, step: 10, bins, beyond: { longUsd: 0, shortUsd: 0 } });
const groups = (profitable: Bins, asOf = AS_OF, live = false, positions = 4): Record<string, unknown> => ({ v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { id: 'x', ...snap(asOf, live), completedAt: asOf }, mark: 100, step: 10,
  groups: { profitable: { positions, withLiquidation: positions, longSize: 1, shortSize: 1, bins: profitable, beyond: { longUsd: 0, shortUsd: 0 } } } });
const kind = (bins: Bins, orders: number): Record<string, unknown> => ({ orders, wallets: orders, bins, beyond: { longUsd: 0, shortUsd: 0 }, cut: { longUsd: 0, shortUsd: 0 } });
const triggers = (stops: Bins, takes: Bins, asOf = AS_OF, live = false): Record<string, unknown> => ({ v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { ...snap(asOf, live), ordersAt: asOf }, mark: 100, markFrom: 'positions', step: 10, orders: 9, triggers: 8, entries: 0, unsized: { orders: 0, wallets: 0 },
  stops: kind(stops, 6), takes: kind(takes, 4) });
const triggerGroups = (stops: Bins, takes: Bins, asOf = AS_OF, live = false): Record<string, unknown> => ({ v: 1, coin: 'BTC', venue: 'hyperliquid', attribution: 'Powered by HyperTracker',
  snapshot: { ...snap(asOf, live), ordersAt: asOf }, mark: 100, markFrom: 'positions', step: 10,
  groups: { profitable: { stops: kind(stops, 2), takes: kind(takes, 1), unsized: { orders: 0, wallets: 0 } } } });

// Everyone's bins [k, longIso, longCross, shortIso, shortCross, longCount, shortCount, longTop, shortTop] and the +PnL traders' of the same
// snapshot. Bin 7: the largest long is not theirs (100 > 50), so the rest's is known; bin 8: theirs is everyone's largest, so the rest's is
// not; bin 12: all theirs, nothing left; bin 13: none of theirs.
const ALL: Bins = [[7, 0, 150, 0, 0, 3, 0, 100, 0], [8, 50, 100, 0, 0, 2, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200], [13, 0, 0, 80, 0, 0, 1, 0, 80]];
const PROF: Bins = [[7, 0, 50, 0, 0, 1, 0, 50, 0], [8, 0, 100, 0, 0, 1, 0, 100, 0], [12, 0, 0, 0, 300, 0, 4, 0, 200]];
// Stops (closing longs below, shorts above) and take profits, everyone's and theirs.
const STOPS: Bins = [[8, 300, 100, 0, 0, 2, 0, 300, 0], [12, 0, 0, 50, 150, 0, 3, 0, 100]];
const STOPS_P: Bins = [[8, 100, 0, 0, 0, 1, 0, 100, 0], [12, 0, 0, 0, 150, 0, 1, 0, 100]];
const TAKES: Bins = [[6, 0, 0, 0, 70, 0, 1, 0, 70], [14, 40, 20, 0, 0, 2, 0, 40, 0]];
const TAKES_P: Bins = [[14, 0, 20, 0, 0, 1, 0, 20, 0]];

const levelsOf = (bins: Bins, asOf = AS_OF): LiqLevels => parseLiqLevels(free(bins, asOf), 'BTC')!;
const groupOf = (bins: Bins, asOf = AS_OF): LiqLevels => parseLiqGroups(groups(bins, asOf), 'BTC')!.profitable;
/** Each bin's six summed fields (four dollar parts and two counts), by bin number. */
const fields = (l: LiqLevels): Map<number, number[]> => new Map([...l.k].map((k, i) => [k, [l.longIso[i]!, l.longCross[i]!, l.shortIso[i]!, l.shortCross[i]!, l.longWallets[i]!, l.shortWallets[i]!]]));
/** +PnL and −PnL add up to everyone in every bin and field. */
function addsUp(all: LiqLevels, profitable: LiqLevels, losing: LiqLevels): void {
  const a = fields(all), p = fields(profitable), l = fields(losing);
  for (const [k, want] of a) {
    const got = want.map((_, f) => (p.get(k)?.[f] ?? 0) + (l.get(k)?.[f] ?? 0));
    assert.deepEqual(got, want, `bin ${k}`);
  }
  for (const k of [...p.keys(), ...l.keys()]) assert.ok(a.has(k), `bin ${k} is everyone's`);
}

test('the −PnL group is a group of the choice: read back from a save, named apart, and the arrow keys reach it', () => {
  assert.deepEqual(LIQ_GROUPS, ['all', 'profitable', 'losing']);
  assert.equal(readLiqLevels({ liq: true, stops: false, takes: false, group: 'losing', split: 'none' }).group, 'losing');
  assert.equal(readLiqLevels({ liq: true, group: 'others' }).group, 'all', 'any other value is everyone');
  assert.deepEqual(LIQ_GROUPS.map(groupName), ['Everyone', '+PnL', '−PnL']);
  assert.deepEqual(LIQ_GROUPS.map(groupTitle), ['All traders', '+PnL traders', '−PnL traders']);
  assert.equal(new Set(LIQ_GROUPS.map(g => viewKey(view({ group: g })))).size, 3, 'three views, three keys');
  assert.deepEqual(LIQ_GROUPS.map(ordersFamilyOf), ['orders', 'orderGroups', 'orderLosing'], 'three families of orders in every key');
  // Arrow keys round at either end, among the groups offered (the Plus demo offers two).
  assert.equal(groupStep(LIQ_GROUPS, 'all', 'ArrowRight'), 'profitable');
  assert.equal(groupStep(LIQ_GROUPS, 'profitable', 'ArrowDown'), 'losing');
  assert.equal(groupStep(LIQ_GROUPS, 'losing', 'ArrowRight'), 'all');
  assert.equal(groupStep(LIQ_GROUPS, 'all', 'ArrowLeft'), 'losing');
  assert.equal(groupStep(LIQ_GROUPS, 'profitable', 'End'), 'losing');
  assert.equal(groupStep(LIQ_GROUPS, 'losing', 'Home'), 'all');
  assert.equal(groupStep(['all', 'profitable'], 'profitable', 'ArrowRight'), 'all');
  assert.equal(groupStep(LIQ_GROUPS, 'all', 'Enter'), null);
  // Without Plus it opens Plus, as the +PnL traders do; with it, it is chosen.
  assert.equal(pressGroup(FREE_VIEW, 'losing', false), 'plus');
  assert.deepEqual(pressGroup(FREE_VIEW, 'losing', true), { change: { group: 'losing' } });
  assert.ok(losingDefinition().startsWith('−PnL traders: everyone not among the +PnL traders'));
});

test('everyone\'s levels less the +PnL traders\' of one snapshot, bin by bin: the largest one known only where it is not theirs', () => {
  const all = levelsOf(ALL), profitable = groupOf(PROF), losing = subtractLevels(all, profitable)!;
  assert.ok(losing);
  assert.deepEqual([...losing.k], [7, 8, 13], 'a bin left empty (12, all theirs) is dropped');
  assert.equal(losing.longCross[0], 100); assert.equal(losing.longWallets[0], 2); assert.equal(losing.longTop[0], 100, 'everyone\'s largest is not theirs: it is the rest\'s');
  assert.equal(losing.longIso[1], 50); assert.equal(losing.longCross[1], 0); assert.equal(losing.longWallets[1], 1);
  assert.ok(Number.isNaN(losing.longTop[1]!), 'theirs is everyone\'s largest: the rest\'s is not known');
  assert.equal(losing.shortIso[2], 80); assert.equal(losing.shortTop[2], 80, 'a bin with none of theirs is everyone\'s');
  assert.equal(losing.positions, 6); assert.equal(losing.kind, 'liq'); assert.equal(losing.asOf, all.asOf); assert.equal(losing.createdAt, all.createdAt);
  addsUp(all, profitable, losing);
  // The largest of a range holding a bin whose largest is not known is not known either; nothing says a largest then.
  assert.ok(Number.isNaN(binsIn(losing, 'long', 70, 90).top));
  assert.equal(binsIn(losing, 'long', 70, 80).top, 100);
  assert.equal(binsIn(losing, 'long', 70, 90).positions, 3);
  const rows = liqRows(losing, null, 3, 60, 140);
  const row = rows.find(r => r.p0 === 60)!;
  assert.ok(Number.isNaN(row.longTop) && !row.longOne, 'a row of bins 6 to 8: no largest, no diamond');
  // Never across two snapshots, never on another grid or mark, and never where theirs holds a bin everyone's lacks.
  assert.equal(subtractLevels(all, groupOf(PROF, AS_OF + 30 * MIN)), null, 'another snapshot');
  assert.equal(subtractLevels(all, { ...profitable, step: 5 }), null, 'another grid');
  assert.equal(subtractLevels(all, { ...profitable, mark: 101 }), null, 'another mark');
  assert.equal(subtractLevels(all, groupOf([...PROF, [20, 0, 0, 0, 5, 0, 1, 0, 5]])), null, 'a bin of theirs beyond everyone\'s');
  assert.equal(subtractLevels(all, groupOf([[5, 1, 0, 0, 0, 1, 0, 1, 0], ...PROF])), null, 'a bin of theirs below everyone\'s first');
  // Rounding never leaves less than nothing: a bin theirs over-fills is empty, and dropped.
  const over = subtractLevels(all, groupOf([[7, 0, 151, 0, 0, 4, 0, 100, 0]]))!;
  assert.deepEqual([...over.k], [8, 12, 13]);
  for (const a of [over.longIso, over.longCross, over.shortIso, over.shortCross]) assert.ok([...a].every(v => v >= 0));
});

test('everyone\'s stops and take profits less the +PnL traders\' of one order file, each kind apart, take profits with their sides swapped', () => {
  const all = parseTriggers(triggers(STOPS, TAKES), 'BTC')!, mine = parseTriggerGroups(triggerGroups(STOPS_P, TAKES_P), 'BTC')!;
  const rest = subtractTriggers(all, mine)!;
  assert.ok(rest);
  assert.equal(rest.stops.kind, 'stops'); assert.equal(rest.takes.kind, 'takes');
  assert.deepEqual([...rest.stops.k], [8, 12]);
  assert.equal(rest.stops.longIso[0], 200); assert.equal(rest.stops.longCross[0], 100); assert.equal(rest.stops.longWallets[0], 1);
  assert.equal(rest.stops.shortIso[1], 50); assert.equal(rest.stops.shortCross[1], 0); assert.equal(rest.stops.shortWallets[1], 2);
  // The take profit that closes a long at [140, 150) is a sell above the mark: on the short side once swapped, theirs taken off it.
  const at14 = [...rest.takes.k].indexOf(14);
  assert.equal(rest.takes.shortIso[at14], 40); assert.equal(rest.takes.shortCross[at14], 0); assert.equal(rest.takes.shortWallets[at14], 1);
  assert.equal(rest.takes.shortTop[at14], 40, 'their largest (20) is not everyone\'s (40)');
  addsUp(all.stops, mine.stops, rest.stops); addsUp(all.takes, mine.takes, rest.takes);
  assert.equal(subtractTriggers(all, parseTriggerGroups(triggerGroups(STOPS_P, TAKES_P, AS_OF - 60 * MIN), 'BTC')!), null, 'another order file');
});

/** A levels service as the page reads it: the free file by `get`, the Plus files by `read`, every request noted. */
function service(files: Record<string, LiqAnswer | (() => LiqAnswer)>, freeDoc: () => unknown, start = AS_OF + 45 * MIN) {
  let now = start;
  const asked: string[] = [];
  const src = new LiqLevelsSource(
    async url => { if (url.includes('hyperliquid')) return []; asked.push(url); return freeDoc(); },
    () => now, () => LEVELS_URL,
    async url => { asked.push(url); const f = files[url]; if (!f) return { status: 404, body: null }; return typeof f === 'function' ? f() : f; },
    { pass: () => 'v1.pass.sig', refused: () => {} });
  return { src, asked, at: (t: number) => { now = t; }, now: () => now };
}

test('the live column: the −PnL traders ask for the groups file and no file of their own, and three groups draw three series that add up', async () => {
  const s = service({ [U.groups]: { status: 200, body: groups(PROF) }, [U.triggers]: { status: 200, body: triggers(STOPS, TAKES) }, [U.triggersGroups]: { status: 200, body: triggerGroups(STOPS_P, TAKES_P) } }, () => free(ALL));
  s.src.ensure(BTC, () => {}, view({ group: 'losing' })); await settle();
  assert.deepEqual(s.asked, [LEVELS_URL, U.groups], 'everyone\'s file and the groups file, nothing else');
  assert.equal(s.src.state, 'ready');
  const losing = s.src.levels!;
  assert.deepEqual([...losing.k], [7, 8, 13]);
  s.src.ensure(BTC, () => {}, view({ group: 'profitable' })); await settle();
  const profitable = s.src.levels!;
  s.src.ensure(BTC, () => {}, FREE_VIEW); await settle();
  const all = s.src.levels!;
  assert.notDeepEqual([...losing.k], [...profitable.k]); assert.notDeepEqual([...losing.k], [...all.k]);
  addsUp(all, profitable, losing);
  // Stops: everyone's orders and theirs, both asked for; the −PnL traders' are the difference.
  s.src.ensure(BTC, () => {}, view({ liq: false, stops: true, group: 'losing' })); await settle();
  assert.ok(s.asked.includes(U.triggers) && s.asked.includes(U.triggersGroups), 'both order files');
  assert.equal(s.src.state, 'ready'); assert.equal(s.src.levels!.kind, 'stops');
  assert.equal(s.src.levels!.longIso[0], 200);
  // Liq + stops with take profits beside: the sum of their liquidations and their stops, and their take profits.
  s.src.ensure(BTC, () => {}, view({ liq: true, stops: true, takes: true, group: 'losing' })); await settle();
  assert.equal(s.src.levels!.kind, 'both'); assert.equal(s.src.takesState, 'ready');
  assert.equal(s.src.takes!.shortIso[[...s.src.takes!.k].indexOf(14)], 40);
  // Each group's drawing is keyed apart, so no two share a cache.
  const keys = new Set<string>();
  for (const group of LIQ_GROUPS) { s.src.ensure(BTC, () => {}, view({ liq: true, stops: true, takes: true, group })); await settle(); keys.add(s.src.key()); keys.add(s.src.takesKey()); }
  assert.equal(keys.size, 6);
});

test('the live column keeps the last pair while everyone\'s file is a snapshot ahead, never subtracting across two snapshots', async () => {
  const t1 = AS_OF, t2 = AS_OF + 5 * MIN;
  const ALL2: Bins = [[7, 0, 400, 0, 0, 5, 0, 300, 0]], PROF2: Bins = [[7, 0, 100, 0, 0, 1, 0, 100, 0]];
  let freeAt = t1, groupsAt = t1;
  const s = service({ [U.groups]: () => ({ status: 200, body: groupsAt === t1 ? groups(PROF, t1, true) : groups(PROF2, t2, true) }) },
    () => freeAt === t1 ? free(ALL, t1, true) : free(ALL2, t2, true), t1 + 10_000);
  const losing = view({ group: 'losing' });
  s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.state, 'ready'); assert.equal(s.src.levels!.asOf, t1);
  // Everyone's file moves on; the groups file still holds the snapshot before: the −PnL traders stay as they were, drawn and fresh.
  freeAt = t2;
  s.at(t1 + 75_000); s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.state, 'ready', 'never nothing while the last pair stands');
  assert.equal(s.src.levels!.asOf, t1, 'the last pair, not everyone\'s new file less their old one');
  assert.equal(s.src.levels!.longCross[0], 100);
  // Their file for the new snapshot: the new pair.
  groupsAt = t2;
  s.at(t1 + 75_000 + 3 * MIN); s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.levels!.asOf, t2);
  assert.equal(s.src.levels!.longCross[0], 300);
  assert.equal(s.src.levels!.longTop[0], 300, 'everyone\'s largest (300) is not theirs (100)');
});

test('a groups file that never pairs says no groups for this snapshot; the +PnL traders\' orders missing leave the −PnL traders\' missing too', async () => {
  // The groups file holds a snapshot before everyone's from the start: nothing pairs, and after the tries for this snapshot it is said.
  const s = service({ [U.groups]: { status: 200, body: groups(PROF, AS_OF - 30 * MIN) } }, () => free(ALL));
  const losing = view({ group: 'losing' });
  s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.levels, null, 'nothing subtracted across two snapshots');
  assert.equal(s.src.state, 'loading');
  for (let i = 1; i <= 4; i++) { s.at(AS_OF + 45 * MIN + i * 3 * MIN); s.src.ensure(BTC, () => {}, losing); await settle(); }
  assert.equal(s.src.state, 'missing'); assert.equal(s.src.missing(), 'groups');
  assert.equal(liqWhy(s.src, null), 'No trader groups for this snapshot yet.');
  // Their orders not on the server (404) for a newer snapshot: the −PnL traders' held before go, and that is said by their own name; never
  // everyone's in their place.
  const t1 = AS_OF, t2 = AS_OF + 5 * MIN;
  let at = t1, own: LiqAnswer = { status: 200, body: triggerGroups(STOPS_P, TAKES_P, t1, true) };
  const o = service({ [U.groups]: () => ({ status: 200, body: groups(PROF, at, true) }), [U.triggers]: () => ({ status: 200, body: triggers(STOPS, TAKES, at, true) }), [U.triggersGroups]: () => own },
    () => free(ALL, at, true), t1 + 10_000);
  const stops = view({ liq: false, stops: true, group: 'losing' });
  o.src.ensure(BTC, () => {}, stops); await settle();
  assert.equal(o.src.state, 'ready', 'held while theirs are');
  assert.equal(o.src.levels!.longIso[0], 200);
  at = t2; own = { status: 404, body: null };
  o.at(t1 + 75_000); o.src.ensure(BTC, () => {}, stops); await settle();
  assert.equal(o.src.levels, null, 'the pair held before is dropped with theirs');
  assert.equal(o.src.state, 'missing'); assert.equal(o.src.missing(), 'profitable-orders'); assert.ok(o.src.ordersAbsent());
  assert.equal(liqWhy(o.src, null), '−PnL traders\' stops and take profits are not available yet.');
  assert.equal(ordersAbsent('profitable'), '+PnL traders\' stops and take profits are not available yet.');
  // Liq + stops then draws their liquidations alone, as the +PnL traders' do, and the note names them.
  o.src.ensure(BTC, () => {}, view({ liq: true, stops: true, group: 'losing' })); await settle();
  assert.equal(o.src.state, 'ready'); assert.equal(o.src.levels!.kind, 'liq'); assert.equal(o.src.levels!.asOf, t2);
  const note = liqNote(o.src, o.src.view, o.src.levels!.asOf);
  assert.ok(note.startsWith('−PnL traders\' liquidations and stops at'), note);
  assert.ok(note.includes('−PnL traders\' stops and take profits are not available yet.'), note);
});

// The history: the service's 224 buckets (history.rs) and its 13 wide ones of the rollups.
const EDGES = [...Array.from({ length: 160 }, (_, i) => (i + 1) / 32), ...Array.from({ length: 64 }, (_, i) => 5 + (i + 1) * 5 / 16)];
const ROLLUP_EDGES = [0.125, 0.25, 0.3125, 0.5, 0.625, 1, 1.25, 2, 2.5, 5, 10, 20, 25];
const zeros = (n = EDGES.length): number[] => new Array(n).fill(0);
const part = (at: Record<number, [number, number]>, n = EDGES.length): unknown[] => { const l = zeros(n), s = zeros(n); for (const [i, [a, b]] of Object.entries(at)) { l[Number(i)] = a; s[Number(i)] = b; } return [0, 0, l, s]; };
/** A free row, a groups row and an orders row by the snapshot's fetch time; `createdAt` five minutes before it. */
const freeRow = (fetchedAt: number, at: Record<number, [number, number]>, n = EDGES.length): unknown[] => { const p = part(at, n); return [fetchedAt - 2_400_000, fetchedAt - 300_000, fetchedAt, 100_000, 0, 0, p[2], p[3]]; };
const plusRow = (fetchedAt: number, a: unknown[] | null, b: unknown[] | null = null): unknown[] => [fetchedAt - 2_400_000, fetchedAt - 300_000, fetchedAt, 100_000, a, b];
const groupRow = (fetchedAt: number, a: unknown[] | null): unknown[] => [fetchedAt - 2_400_000, fetchedAt - 300_000, fetchedAt, 100_000, a, null];

test('history rows: the −PnL traders\' are everyone\'s less the +PnL traders\' of each snapshot both hold, joined by createdAt', () => {
  const row = (createdAt: number, mark: number, parts: ([number, number] | null)[]): HistRow => ({ asOf: createdAt - 1, createdAt, fetchedAt: createdAt + 1, mark,
    parts: parts.map(p => p ? { long: Float64Array.from([p[0], 0]), short: Float64Array.from([p[1], 0]) } : null) });
  const all = [row(1, 100, [[50, 40]]), row(2, 100, [[60, 30]]), row(3, 100, [[70, 20]]), row(4, 100, [[80, 10]])];
  const theirs = [row(2, 100, [[10, 30]]), row(3, 100, [null]), row(4, 101, [[1, 1]]), row(5, 100, [[1, 1]])];
  const rest = subtractRows(all, theirs);
  assert.deepEqual(rest.map(r => r.createdAt), [2, 3], 'only snapshots both hold, on one mark');
  assert.deepEqual([...rest[0]!.parts[0]!.long], [50, 0]); assert.deepEqual([...rest[0]!.parts[0]!.short], [0, 0]);
  assert.equal(rest[1]!.parts[0], null, 'a part they lack draws nothing, never everyone\'s');
  assert.equal(rest[0]!.fetchedAt, 3, 'placed where everyone\'s row is');
  // Orders rows: two parts each, each subtracted apart.
  const two = subtractRows([row(9, 100, [[5, 5], [7, 7]])], [row(9, 100, [[1, 2], null])]);
  assert.deepEqual([...two[0]!.parts[0]!.long], [4, 0]); assert.equal(two[0]!.parts[1], null);
  assert.deepEqual(familiesFor(view({ group: 'losing' })), ['free', 'groups'], 'everyone\'s first: its buckets');
  assert.deepEqual(familiesFor(view({ liq: false, stops: true, group: 'losing' })), ['orders', 'orderGroups']);
  assert.deepEqual(familiesFor(view({ liq: true, stops: true, takes: true, group: 'losing' })), ['free', 'groups', 'orders', 'orderGroups']);
});

test('the Depth pane\'s history draws the −PnL traders from the days and the rollups of both families, and the three groups add up', async () => {
  const day = Date.UTC(2026, 10, 15), now = day + 12 * 3_600_000;
  const t1 = day + 3_600_000, t2 = day + 3 * 3_600_000, t3 = day + 5 * 3_600_000;
  const H = historyUrls(LIQ_LEVELS_URL)!, P = plusUrls(LIQ_LEVELS_URL)!;
  const files: Record<string, unknown> = {
    [H.index]: { edges: EDGES, first: day - 3 * DAY_MS, last: now - 600_000 },
    [H.day(dayText(day))]: { rows: [freeRow(t1, { 10: [100, 200] }), freeRow(t2, { 10: [300, 400], 20: [5, 0] }), freeRow(t3, { 10: [500, 600] })] },
    // Theirs: t1, t2 (t3 has no groups part: no −PnL row there either).
    [P.groupsDay(dayText(day))]: { rows: [groupRow(t1, part({ 10: [10, 20] })), groupRow(t2, part({ 10: [30, 40] })), groupRow(t3, null)] },
    [P.triggersDay(dayText(day))]: { rows: [plusRow(t1, part({ 20: [7, 8] }), part({ 20: [50, 0], 30: [0, 60] }))] },
    [P.triggersGroupsDay(dayText(day))]: { groups: ['profitable'], kinds: ['stops', 'takes'], rows: [plusRow(t1, [0, 0, ...part({ 20: [2, 3] }).slice(2)], [0, 0, ...part({ 20: [10, 0] }).slice(2)])] },
    // Rollups: one block where both families' last snapshot is the same, one where it is not.
    [P.rollup.free]: { v: 1, coin: 'BTC', hours: 4, edges: ROLLUP_EDGES, rows: [freeRow(t1, { 9: [1_000, 900] }, 13), freeRow(t3 + 4 * 3_600_000, { 9: [2_000, 0] }, 13)] },
    [P.rollup.groups]: { v: 1, coin: 'BTC', hours: 4, edges: ROLLUP_EDGES, groups: ['profitable'], rows: [groupRow(t1, part({ 9: [400, 100] }, 13)), groupRow(t3 + 3 * 3_600_000, part({ 9: [1, 0] }, 13))] },
  };
  const h = new LiqHistory((url) => url in files ? Promise.resolve(files[url]) : Promise.reject(new Error('404')), { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  const ask = async (v: LiqView, from = day, to = now): Promise<void> => { for (let i = 0; i < 4; i++) { h.ensure(from, to, now, () => {}, v); await settle(); } };
  const losing = view({ group: 'losing' }), profitable = view({ group: 'profitable' });
  await ask(losing); await ask(profitable); await ask(FREE_VIEW);
  const rest = h.rows(day, now, losing), mine = h.rows(day, now, profitable), all = h.rows(day, now, FREE_VIEW);
  assert.deepEqual(rest.map(r => r.fetchedAt), [t1, t2], 'the snapshot without their part has no row');
  assert.deepEqual(rest.map(r => [r.long[10], r.short[10]]), [[90, 180], [270, 360]]);
  for (const r of rest) {
    const a = all.find(x => x.createdAt === r.createdAt)!, p = mine.find(x => x.createdAt === r.createdAt)!;
    for (let i = 0; i < EDGES.length; i++) {
      assert.equal(r.long[i]! + p.long[i]!, a.long[i]!, `long bucket ${i}`);
      assert.equal(r.short[i]! + p.short[i]!, a.short[i]!, `short bucket ${i}`);
    }
  }
  // Their stops and take profits: everyone's orders less theirs (take profits drawn with their sides swapped).
  const orders = view({ liq: false, stops: true, takes: false, group: 'losing' });
  await ask(orders);
  assert.deepEqual(h.rows(day, now, orders).map(r => [r.fetchedAt, r.long[20], r.short[20]]), [[t1, 5, 5]]);
  const takes = view({ liq: false, stops: false, takes: true, group: 'losing' });
  await ask(takes);
  assert.deepEqual(h.series(day, now, takes).rows.map(r => [r.short[20], r.long[30]]), [[40, 60]], 'their sells above (50 - 10) and the buys below (60)');
  // Wide: the rollups; a block whose two families' last snapshots differ has no row.
  const wideFrom = now - (MAX_DAYS + 10) * DAY_MS;
  await ask(losing, wideFrom, now);
  const wide = h.series(wideFrom, now, losing);
  assert.equal(wide.wide, true); assert.equal(wide.edges!.length, 13);
  assert.deepEqual(wide.rows.map(r => [r.fetchedAt, r.long[9], r.short[9]]), [[t1, 600, 800]]);
});

test('review r1: a groups file a snapshot behind still pairs with everyone\'s file of its own snapshot; a 503 for this one says so', async () => {
  const t0 = AS_OF, t1 = AS_OF + 5 * MIN, t2 = AS_OF + 10 * MIN;
  let freeAt = t1, groupsAt = t0;
  const s = service({ [U.groups]: () => ({ status: 200, body: groups(PROF, groupsAt, true) }) }, () => free(ALL, freeAt, true), t1 + 10_000);
  const losing = view({ group: 'losing' });
  s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.levels, null, 'nothing across two snapshots'); assert.equal(s.src.state, 'loading');
  // Everyone's file moves on to t2 as theirs reaches t1: theirs pairs with everyone's t1 file, kept from before.
  freeAt = t2; groupsAt = t1;
  s.at(t1 + 10_000 + 3 * MIN); s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.state, 'ready', 'not loading for good'); assert.equal(s.src.levels!.asOf, t1);
  // A groups file held from a snapshot before, then 503s for this one: no groups for this snapshot yet.
  let answer: LiqAnswer = { status: 200, body: groups(PROF, t0, true) };
  const w = service({ [U.groups]: () => answer }, () => free(ALL, t1, true), t1 + 10_000);
  w.src.ensure(BTC, () => {}, losing); await settle();
  answer = { status: 503, body: null, retryAfter: 30 };
  w.at(t1 + 10_000 + 3 * MIN); w.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(w.src.state, 'missing'); assert.equal(w.src.missing(), 'groups');
});

test('review r1: with the +PnL traders\' orders not on the server, that is the reason said, whatever everyone\'s order file does', async () => {
  // Both order files answer 404: everyone's is a failed read, theirs is absent; the −PnL stops say theirs are not available yet.
  const s = service({ [U.groups]: { status: 200, body: groups(PROF) } }, () => free(ALL));
  s.src.ensure(BTC, () => {}, view({ liq: false, stops: true, group: 'losing' })); await settle();
  assert.equal(s.src.levels, null);
  assert.equal(s.src.state, 'missing'); assert.equal(s.src.missing(), 'profitable-orders');
  assert.equal(liqWhy(s.src, null), '\u2212PnL traders\' stops and take profits are not available yet.');
});

test('review r1: wide views: theirs absent and everyone\'s orders rollup failing leave the −PnL liquidations drawn; rollups on two grids are not combined', async () => {
  const day = Date.UTC(2026, 10, 15), now = day + 12 * 3_600_000, t1 = day + 3_600_000;
  const P = plusUrls(LIQ_LEVELS_URL)!;
  const files: Record<string, unknown> = {
    [P.rollup.free]: { v: 1, coin: 'BTC', hours: 4, edges: ROLLUP_EDGES, rows: [freeRow(t1, { 9: [1_000, 900] }, 13)] },
    [P.rollup.groups]: { v: 1, coin: 'BTC', hours: 4, edges: ROLLUP_EDGES, groups: ['profitable'], rows: [groupRow(t1, part({ 9: [400, 100] }, 13))] },
  };
  const status: Record<string, string> = { [P.rollup.triggers]: '503', [P.rollup.triggersGroups]: '404' };
  const make = (): LiqHistory => new LiqHistory(url => url in files ? Promise.resolve(files[url]) : Promise.reject(new Error(status[url] ?? '404')), { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  const from = now - (MAX_DAYS + 10) * DAY_MS, both = view({ liq: true, stops: true, group: 'losing' });
  const ask = async (h: LiqHistory, v: LiqView): Promise<void> => { for (let i = 0; i < 4; i++) { h.ensure(from, now, now, () => {}, v); await settle(); } };
  const h = make();
  await ask(h, both);
  const s = h.series(from, now, both);
  assert.ok(s.ordersAbsent, 'theirs said absent');
  assert.deepEqual(s.rows.map(r => [r.long[9], r.short[9]]), [[600, 800]], 'their liquidations alone, as the +PnL traders\' are drawn');
  assert.equal(h.shape(both).failed, null);
  // Their liquidations' rollup on another grid: nothing is subtracted across two grids, and it is said as not read.
  files[P.rollup.groups] = { v: 1, coin: 'BTC', hours: 4, edges: ROLLUP_EDGES.map((e, i) => i === 3 ? 0.4 : e), groups: ['profitable'], rows: [groupRow(t1, part({ 9: [400, 100] }, 13))] };
  const g = make(), liq = view({ group: 'losing' });
  await ask(g, liq);
  assert.deepEqual(g.series(from, now, liq).rows, []);
  assert.equal(g.shape(liq).failed, 'groups');
});

test('review r2: a file published again for the same snapshot replaces the earlier one; orders pair from both kept lists; a failed groups read is said', async () => {
  const t1 = AS_OF, t2 = AS_OF + 5 * MIN;
  // Everyone's file for t1 published again with a later fetch and other bins: the −PnL traders follow it.
  let freeDoc = free(ALL, t1, true);
  const s = service({ [U.groups]: { status: 200, body: groups(PROF, t1, true) } }, () => freeDoc, t1 + 10_000);
  const losing = view({ group: 'losing' });
  s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.levels!.longCross[0], 100);
  const again = free([[7, 0, 220, 0, 0, 3, 0, 120, 0], ...ALL.slice(1)], t1, true) as { snapshot: Record<string, number> };
  again.snapshot = { ...again.snapshot, fetchedAt: t1 + 61_000 };
  freeDoc = again;
  s.at(t1 + 75_000); s.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(s.src.levels!.longCross[0], 170, 'the later version of the snapshot, less theirs');
  // Their order file for t1 comes, then theirs for t2, and only then everyone's t1 (late): the t1 pair is made from what is kept of theirs.
  let freeAt = t1, ownAt = t1, everyone: LiqAnswer = { status: 503, body: null };
  const o = service({ [U.groups]: { status: 200, body: groups(PROF, t1, true) },
    [U.triggers]: () => everyone, [U.triggersGroups]: () => ({ status: 200, body: triggerGroups(STOPS_P, TAKES_P, ownAt, true) }) },
  () => free(ALL, freeAt, true), t1 + 10_000);
  const stops = view({ liq: false, stops: true, group: 'losing' });
  o.src.ensure(BTC, () => {}, stops); await settle();
  assert.equal(o.src.levels, null, 'everyone\'s not there yet: nothing');
  freeAt = t2; ownAt = t2; everyone = { status: 200, body: triggers(STOPS, TAKES, t1, true) };
  o.at(t1 + 10_000 + 3 * MIN); o.src.ensure(BTC, () => {}, stops); await settle();
  assert.equal(o.src.state, 'ready', 'everyone\'s late t1 pairs with their t1, kept'); assert.equal(o.src.levels!.longIso[0], 200);
  assert.equal(o.src.levels!.asOf, t1);
  // A groups file held from a snapshot before, then failed reads (500): not read, not loading for good.
  let answer: LiqAnswer = { status: 200, body: groups(PROF, t1 - 5 * MIN, true) };
  const f = service({ [U.groups]: () => answer }, () => free(ALL, t1, true), t1 + 10_000);
  f.src.ensure(BTC, () => {}, losing); await settle();
  answer = { status: 500, body: null };
  f.at(t1 + 10_000 + 3 * MIN); f.src.ensure(BTC, () => {}, losing); await settle();
  assert.equal(f.src.state, 'unavailable');
});

test('review r2: wide −PnL stops ask the +PnL traders\' orders rollup first, so their absence is known though everyone\'s keeps failing', async () => {
  const day = Date.UTC(2026, 10, 15), now = day + 12 * 3_600_000;
  const P = plusUrls(LIQ_LEVELS_URL)!, asked: string[] = [];
  const status: Record<string, string> = { [P.rollup.triggers]: '503', [P.rollup.triggersGroups]: '404' };
  const h = new LiqHistory(url => { asked.push(url); return Promise.reject(new Error(status[url] ?? '404')); }, { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  const from = now - (MAX_DAYS + 10) * DAY_MS, stops = view({ liq: false, stops: true, group: 'losing' });
  for (let i = 0; i < 3; i++) { h.ensure(from, now, now + i * 61_000, () => {}, stops); await settle(); }
  assert.equal(asked[0], P.rollup.triggersGroups, 'theirs is the first file asked');
  const s = h.series(from, now, stops);
  assert.ok(s.ordersAbsent, 'said not available yet, not a failed read');
  assert.equal(h.shape(stops).failed, null);
});

test('review r3: their file published again alone for the same snapshot replaces the −PnL traders\' levels and orders, never with an older version', async () => {
  // The rule: a later snapshot, or the same one with either file later and the other no older.
  const at = (asOf: number, createdAt: number, fetchedAt: number) => ({ asOf, createdAt, fetchedAt });
  const held = { all: at(10, 20, 30), part: at(10, 20, 30) };
  assert.equal(laterPair(at(10, 20, 30), at(10, 20, 30), null), true, 'nothing held');
  assert.equal(laterPair(at(11, 21, 31), at(11, 21, 31), held), true); assert.equal(laterPair(at(9, 19, 29), at(9, 19, 29), held), false);
  assert.equal(laterPair(at(10, 21, 31), at(10, 21, 31), held), true, 'made again later');
  assert.equal(laterPair(at(10, 20, 30), at(10, 20, 31), held), true, 'theirs alone published again');
  assert.equal(laterPair(at(10, 20, 31), at(10, 20, 30), held), true, 'everyone\'s alone published again');
  assert.equal(laterPair(at(10, 20, 30), at(10, 20, 30), held), false, 'the same versions');
  assert.equal(laterPair(at(10, 20, 31), at(10, 20, 29), held), false, 'never an older version of theirs');
  // The live column: their groups and orders files for t1 come again with a later fetch (asked again after the clock was set back), everyone's
  // files the same: the −PnL traders' liquidations and stops follow theirs.
  const t1 = AS_OF;
  const again = (doc: Record<string, unknown>, fetchedAt: number): Record<string, unknown> => ({ ...doc, snapshot: { ...(doc.snapshot as Record<string, number>), fetchedAt } });
  let groupsDoc = groups(PROF, t1, true), ownDoc = triggerGroups(STOPS_P, TAKES_P, t1, true);
  const s = service({ [U.groups]: () => ({ status: 200, body: groupsDoc }), [U.triggers]: { status: 200, body: triggers(STOPS, TAKES, t1, true) },
    [U.triggersGroups]: () => ({ status: 200, body: ownDoc }) }, () => free(ALL, t1, true), t1 + 10 * MIN);
  const both = view({ liq: true, stops: true, group: 'losing' }), liq = view({ group: 'losing' }), stops = view({ liq: false, stops: true, group: 'losing' });
  const values = async (): Promise<[number, number]> => {
    s.src.ensure(BTC, () => {}, liq); await settle(); const l = s.src.levels!.longCross[[...s.src.levels!.k].indexOf(7)]!;
    s.src.ensure(BTC, () => {}, stops); await settle(); const o = s.src.levels!.longIso[[...s.src.levels!.k].indexOf(8)]!;
    return [l, o];
  };
  s.src.ensure(BTC, () => {}, both); await settle();
  assert.deepEqual(await values(), [100, 200], 'everyone\'s less theirs: 150 - 50 and 300 - 100');
  groupsDoc = again(groups([[7, 0, 30, 0, 0, 1, 0, 30, 0], ...PROF.slice(1)], t1, true), t1 + 61_000);
  ownDoc = again(triggerGroups([[8, 90, 0, 0, 0, 1, 0, 90, 0], ...STOPS_P.slice(1)], TAKES_P, t1, true), t1 + 61_000);
  s.at(t1 + 7 * MIN); s.src.ensure(BTC, () => {}, both); await settle();
  assert.deepEqual(await values(), [120, 210], 'their later versions: 150 - 30 and 300 - 90');
  // An edge's older copy of theirs afterwards changes nothing.
  groupsDoc = groups(PROF, t1, true); ownDoc = triggerGroups(STOPS_P, TAKES_P, t1, true);
  s.at(t1 + 4 * MIN); s.src.ensure(BTC, () => {}, both); await settle();
  assert.deepEqual(await values(), [120, 210]);
});

test('review r3: a failing +PnL orders day lets the next probe ask another family\'s, so their liquidations are drawn; one file a minute', async () => {
  const day = Date.UTC(2026, 10, 15), now = day + 12 * 3_600_000, t1 = day + 3_600_000;
  const H = historyUrls(LIQ_LEVELS_URL)!, P = plusUrls(LIQ_LEVELS_URL)!, asked: string[] = [];
  const files: Record<string, unknown> = {
    [H.index]: { edges: EDGES, first: day - 3 * DAY_MS, last: now - 600_000 },
    [P.groupsDay(dayText(day))]: { rows: [groupRow(t1, part({ 10: [10, 20] }))] },
    [P.groupsDay(dayText(day - DAY_MS))]: { rows: [] },
  };
  const h = new LiqHistory(url => { asked.push(url); return url in files ? Promise.resolve(files[url]) : Promise.reject(new Error(url.includes('trigger') ? '500' : '404')); },
    { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  const v = view({ liq: true, takes: true, group: 'profitable' });
  assert.deepEqual(familiesFor(v), ['groups', 'orderGroups']);
  const paid = (): string[] => asked.filter(u => u !== H.index);
  h.ensure(day, now, now, () => {}, v); await settle();
  assert.deepEqual(paid(), [], 'the index first');
  h.ensure(day, now, now, () => {}, v); await settle();
  assert.deepEqual(paid(), [P.triggersGroupsDay(dayText(day))], 'theirs first (its absence decides what a −PnL view draws)');
  h.ensure(day, now, now + 30_000, () => {}, v); await settle();
  assert.equal(paid().length, 1, 'a failed probe waits a minute');
  h.ensure(day, now, now + 61_000, () => {}, v); await settle();
  assert.equal(paid()[1], P.groupsDay(dayText(day)), 'then another family\'s newest day, not their orders\' again');
  for (let i = 2; i < 4; i++) { h.ensure(day, now, now + i * 61_000, () => {}, v); await settle(); }
  assert.deepEqual(h.rows(day, now, v).map(r => [r.fetchedAt, r.long[10], r.short[10]]), [[t1, 10, 20]], 'their liquidations drawn');
  // Every family failing: tried in turn, one file a minute.
  const all: string[] = [];
  const g = new LiqHistory(url => { all.push(url); return url === H.index ? Promise.resolve(files[url]) : Promise.reject(new Error('500')); },
    { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  g.ensure(day, now, now, () => {}, v); await settle();
  for (let i = 0; i < 4; i++) { g.ensure(day, now, now + i * 61_000, () => {}, v); await settle(); }
  assert.deepEqual(all.filter(u => u !== H.index), [P.triggersGroupsDay(dayText(day)), P.groupsDay(dayText(day)), P.triggersGroupsDay(dayText(day)), P.groupsDay(dayText(day))]);
});

/** A history service whose Plus files answer only when the test says (`answer`), every Plus file asked noted. */
function heldService(day: number, now: number) {
  const H = historyUrls(LIQ_LEVELS_URL)!, asked: string[] = [], held = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }[]>();
  const index = { edges: EDGES, first: day - 3 * DAY_MS, last: now - 600_000 };
  const get = (url: string): Promise<unknown> => {
    if (url === H.index) return Promise.resolve(index);
    asked.push(url);
    return new Promise((resolve, reject) => { const list = held.get(url) ?? []; list.push({ resolve, reject }); held.set(url, list); });
  };
  const answer = async (url: string, body: unknown): Promise<void> => { const p = held.get(url)?.shift(); assert.ok(p, `no request on its way for ${url}`); if (body instanceof Error) p.reject(body); else p.resolve(body); await settle(); };
  const h = new LiqHistory(get, { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  return { h, asked, answer };
}

test('review r4: a probe retired by a reset (the pass changed, the clock stepped back) changes nothing when it answers late', async () => {
  const day = Date.UTC(2026, 10, 15), now = day + 12 * 3_600_000, t1 = day + 3_600_000, P = plusUrls(LIQ_LEVELS_URL)!;
  const v = view({ liq: true, takes: true, group: 'profitable' }), ordersDay = P.triggersGroupsDay(dayText(day)), groupsDay = P.groupsDay(dayText(day));
  const groupsFile = { rows: [groupRow(t1, part({ 10: [10, 20] }))] }, ordersFile = { groups: ['profitable'], kinds: ['stops', 'takes'], rows: [] };
  const start = async (s: ReturnType<typeof heldService>): Promise<void> => {
    s.h.ensure(day, now, now, () => {}, v); await settle();
    s.h.ensure(day, now, now, () => {}, v); await settle();
    assert.deepEqual(s.asked, [ordersDay], 'probe 1: their orders\' newest day');
    s.h.accessChanged();
    s.h.ensure(day, now, now + 1_000, () => {}, v); await settle();
    assert.deepEqual(s.asked, [ordersDay, groupsDay], 'probe 2 at once (their orders\' day is still on its way)');
  };
  // Probe 1 answers late, a success, while probe 2 is on its way: nothing is opened.
  const a = heldService(day, now);
  await start(a);
  await a.answer(ordersDay, ordersFile);
  a.h.ensure(day - 2 * DAY_MS, now, now + 2_000, () => {}, v); await settle();
  assert.equal(a.asked.length, 2, 'a retired probe\'s success opens nothing');
  // Probe 2 answered, then probe 1 fails late: the files stay open (a wider view asks every day due at once).
  const b = heldService(day, now);
  await start(b);
  await b.answer(groupsDay, groupsFile);
  b.h.ensure(day, now, now + 2_000, () => {}, v); await settle();
  const opened = b.asked.length;
  assert.ok(opened > 2, 'open once probe 2 was answered');
  await b.answer(ordersDay, new Error('500'));
  b.h.ensure(day - 2 * DAY_MS, now, now + 61_000, () => {}, v); await settle();
  assert.ok(b.asked.length - opened >= 3, `a retired probe's failure closes nothing (${b.asked.length - opened} asked at once)`);
  assert.ok(b.asked.slice(opened).includes(ordersDay), 'and leaves its day no retry time');
  // The clock steps back two hours with probe 1 on its way: probe 2 goes at once; probe 1 failing late, on the old clock, delays nothing.
  const c = heldService(day, now), back = now - 2 * 3_600_000;
  c.h.ensure(day, now, now, () => {}, v); await settle();
  c.h.ensure(day, now, now, () => {}, v); await settle();
  c.h.ensure(day, now, back, () => {}, v); await settle();
  assert.deepEqual(c.asked, [ordersDay, groupsDay], 'a new probe at once after the step back');
  await c.answer(groupsDay, new Error('500'));
  await c.answer(ordersDay, new Error('500'));
  c.h.ensure(day, now, back + 61_000, () => {}, v); await settle();
  assert.deepEqual(c.asked.slice(2), [ordersDay], 'the next probe a minute after probe 2 failed, on this clock');
});

test('review r4: two Depth panes: one whose only file keeps failing does not keep the other\'s healthy history from being asked', async () => {
  const day = Date.UTC(2026, 10, 15), now = day + 12 * 3_600_000, t1 = day + 3_600_000, P = plusUrls(LIQ_LEVELS_URL)!, asked: string[] = [];
  const freeRollup = { v: 1, coin: 'BTC', hours: 4, edges: ROLLUP_EDGES, rows: [freeRow(t1, { 9: [1_000, 900] }, 13)] };
  const h = new LiqHistory(url => { asked.push(url); return url === P.rollup.free ? Promise.resolve(freeRollup) : Promise.reject(new Error('500')); },
    { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  const from = now - (MAX_DAYS + 10) * DAY_MS, stops = view({ liq: false, stops: true, group: 'profitable' });
  assert.deepEqual(familiesFor(stops), ['orderGroups']); assert.deepEqual(familiesFor(FREE_VIEW), ['free']);
  // Each minute the first pane (+PnL stops, their orders' rollup failing) asks before the second (everyone's liquidations).
  for (let i = 0; i < 3; i++) { h.ensure(from, now, now + i * 61_000, () => {}, stops); await settle(); h.ensure(from, now, now + i * 61_000, () => {}, FREE_VIEW); await settle(); }
  assert.deepEqual(asked.slice(0, 2), [P.rollup.triggersGroups, P.rollup.free], 'the second pane\'s file is the next probe');
  assert.deepEqual(h.series(from, now, FREE_VIEW).rows.map(r => [r.long[9], r.short[9]]), [[1_000, 900]], 'its history drawn');
  // One pane alone with a failing file: tried again each minute, as before.
  const alone: string[] = [];
  const g = new LiqHistory(url => { alone.push(url); return Promise.reject(new Error('500')); }, { freeFrom: () => day - 7 * DAY_MS, pass: () => 'v1.member.sig', refused: () => {} });
  for (let i = 0; i < 3; i++) { g.ensure(from, now, now + i * 61_000, () => {}, stops); await settle(); }
  assert.deepEqual(alone, [P.rollup.triggersGroups, P.rollup.triggersGroups, P.rollup.triggersGroups]);
});
