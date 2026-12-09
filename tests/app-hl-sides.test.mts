import test from 'node:test';
import assert from 'node:assert/strict';
import { HL_MAX_DAYS, HL_PERIOD_MS, HL_RAMP, HL_ROLLUP_MS, HlSides, fixedAnchor, fixedUrls, hlAt, hlColor, hlFixedLines, hlLines, hlName, hlTag, mondayOf, readFixedFile, readFixedIndex, readSidesRows, shareOf, sidesUrls, type HlCell, type HlRow } from '../src/app/hl-sides.ts';
import type { LiqAnswer } from '../src/app/liq-history.ts';
import { nicknamesOn, onNicknames, setNicknames } from '../src/app/trader-names.ts';
import { placeEnds } from '../src/app/panes/ls-window.ts';
import { hlCardLines, hlTableRows } from '../src/app/panes/ls-pane.ts';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** 2026-11-15T00:00:00Z. */
const D = 1_794_700_800_000;
const LEVELS = 'https://levels.example/v1/btc/liquidations.json';
const HEAD = { v: 1, coin: 'BTC', cell: ['walletsLong', 'walletsShort', 'usdLong', 'usdShort'], pnl: [8, 9, 10, 11, 12, 13, 14, 15], size: [16, 1, 2, 3, 4, 5, 6, 7] };

/** A row fetched at `at`: band i of PnL has i + 1 long and 1 short wallets, $100 a wallet; size band i the same, reversed. */
function row(at: number, size = true): unknown[] {
  const band = (i: number): number[] => [i + 1, 1, 100 * (i + 1), 100];
  const pnl = Array.from({ length: 8 }, (_, i) => band(i));
  return [at - 41 * MIN, at - 6 * MIN, at, 90_000.5, [36 + 4, 8 + 4, 3_600 + 400, 800 + 400], pnl, size ? pnl.slice().reverse() : null];
}
const file = (day: string, rows: unknown[][]): unknown => ({ ...HEAD, day, rows });

test('a file is read when its cells and bands are in the order the page reads, a broken row is left out', () => {
  const rows = readSidesRows(file('2026-11-15', [row(D + HOUR), [1, 2, 3], row(D + 2 * HOUR, false)]))!;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0]!.all, [40, 12, 4_000, 1_200]);
  assert.equal(rows[1]!.size, null);
  assert.equal(readSidesRows({ ...HEAD, pnl: [15, 14, 13, 12, 11, 10, 9, 8], rows: [] }), null, 'bands in another order');
  assert.equal(readSidesRows({ ...HEAD, v: 2, rows: [] }), null);
  assert.equal(readSidesRows(null), null);
  const negative = row(D + HOUR); (negative[4] as number[])[0] = -1;
  assert.deepEqual(readSidesRows(file('2026-11-15', [negative])), []);
});

test('the default lines are the profitable traders, everyone and the losing traders; in dollars everyone is left out', () => {
  const rows = readSidesRows(file('2026-11-15', [row(D + HOUR), row(D + 2 * HOUR)]))!;
  const lines = hlLines(rows, 'groups', 'wallets', HL_PERIOD_MS);
  assert.deepEqual(lines.map(l => l.key), ['pos', 'all', 'neg']);
  // +PnL: bands 8 to 11 (1+2+3+4 long, 4 short); -PnL: bands 12 to 15 (5+6+7+8 long, 4 short).
  assert.equal(lines[0]!.points[0]!.long, 10 / 14);
  assert.equal(lines[1]!.points[0]!.long, 40 / 52);
  assert.equal(lines[2]!.points[0]!.long, 26 / 30);
  assert.deepEqual(lines[0]!.cells[0], [10, 4, 1_000, 400]);
  assert.deepEqual(lines.map(l => l.rank), [7, 4, 0]);
  assert.deepEqual(lines[0]!.points.map(p => p.t), [D + HOUR, D + 2 * HOUR], 'placed at fetchedAt');
  const dollars = hlLines(rows, 'groups', 'usd', HL_PERIOD_MS);
  assert.deepEqual(dollars.map(l => l.key), ['pos', 'neg']);
  assert.equal(dollars[0]!.points[0]!.long, 1_000 / 1_400);
  assert.deepEqual(hlLines(rows, 'off', 'wallets', HL_PERIOD_MS), [], 'switched off: no line');
});

test('by PnL the most profit is the top of the ramp; by size the largest; a snapshot without size bands has no point there', () => {
  const rows = readSidesRows(file('2026-11-15', [row(D + HOUR), row(D + 2 * HOUR, false)]))!;
  const pnl = hlLines(rows, 'pnl', 'wallets', HL_PERIOD_MS);
  assert.deepEqual(pnl.map(l => l.key), ['pnl8', 'pnl9', 'pnl10', 'pnl11', 'pnl12', 'pnl13', 'pnl14', 'pnl15']);
  assert.deepEqual(pnl.map(l => l.rank), [7, 6, 5, 4, 3, 2, 1, 0]);
  assert.equal(pnl[0]!.points.length, 2);
  const size = hlLines(rows, 'size', 'wallets', HL_PERIOD_MS);
  assert.deepEqual(size.map(l => l.key), ['size16', 'size1', 'size2', 'size3', 'size4', 'size5', 'size6', 'size7']);
  assert.deepEqual(size.map(l => l.rank), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(size[0]!.points.length, 1);
  // A group that holds no one has no reading, never 50 %.
  assert.equal(shareOf([0, 0, 0, 0] as HlCell, 'wallets'), null);
});

test('a reading holds until the next, or three periods when none follows', () => {
  const rows = readSidesRows(file('2026-11-15', [row(D + HOUR), row(D + 3 * HOUR)]))!;
  const [line] = hlLines(rows, 'groups', 'wallets', HL_PERIOD_MS);
  assert.equal(hlAt(line!, D + HOUR - 1), null);
  assert.deepEqual(hlAt(line!, D + HOUR + 89 * MIN)?.cell, [10, 4, 1_000, 400]);
  assert.equal(hlAt(line!, D + HOUR + 91 * MIN), null, 'a gap past three periods breaks the line');
  assert.ok(hlAt(line!, D + 3 * HOUR));
});

test('names and tags: the groups, and the bands by their edges in dollars', () => {
  assert.equal(hlName('pos'), '+PnL');
  assert.equal(hlName('neg'), '−PnL');
  assert.equal(hlName('pnl8'), 'Made $1M+');
  assert.equal(hlName('pnl13'), 'Lost $10K–$100K');
  assert.equal(hlName('pnl15'), 'Lost $1M+');
  assert.equal(hlName('size16'), 'Under $250 account');
  assert.equal(hlName('size7'), '$5M+ account');
  // Tags are the band's range in short: the edge nearest zero alone said "+$0" and "−$0" of the two bands around it.
  assert.deepEqual(['pnl8', 'pnl9', 'pnl11', 'pnl12', 'pnl13', 'pnl15'].map(hlTag), ['+$1M+', '+$100K–1M', '+$0–10K', '−$0–10K', '−$10K–100K', '−$1M+']);
  assert.deepEqual(['size16', 'size1', 'size6', 'size7'].map(hlTag), ['$0–250', '$250–10K', '$1M–5M', '$5M+']);
});

test('the ramp runs from the least to the most on either theme', () => {
  assert.equal(hlColor({ rank: 0 }, false), HL_RAMP.light[0]);
  assert.equal(hlColor({ rank: 7 }, true), HL_RAMP.dark[7]);
  assert.equal(hlColor({ rank: 9 }, false), HL_RAMP.light[7]);
  assert.equal(sidesUrls(LEVELS)!.rollup, 'https://levels.example/v1/plus/btc/long-short-history-4h.json');
  assert.equal(sidesUrls(LEVELS)!.day('2026-11-15'),'https://levels.example/v1/plus/btc/long-short-history/2026-11-15.json');
  assert.equal(sidesUrls('https://levels.example/other.json'), null);
});

/** A reader over a fake server: what was asked, and what each address answers. */
function rig(answers: (url: string) => LiqAnswer, pass: (now: number) => string | null = () => '') {
  const asked: string[] = [];
  let release: () => void = () => {};
  const landed = new Promise<void>(resolve => { release = resolve; });
  const fetch = async (url: string): Promise<LiqAnswer> => { asked.push(url); return answers(url); };
  const reader = new HlSides(fetch, pass, () => LEVELS);
  return { reader, asked, landed, release };
}
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

test('a view of days asks each day and the one before, holds past days, and asks the newest again after five minutes', async () => {
  const now = D + 12 * HOUR;
  const { reader, asked } = rig(url => ({ status: 200, body: file(url.slice(-15, -5), [row(Date.parse(`${url.slice(-15, -5)}T01:00:00Z`))]) }));
  let changes = 0;
  reader.ensure(D - DAY + HOUR, now, now, () => { changes++; });
  await settle();
  assert.deepEqual(asked.map(u => u.slice(-15, -5)), ['2026-11-13', '2026-11-14', '2026-11-15']);
  assert.equal(changes, 3);
  const { rows, periodMs } = reader.rows(D - DAY + HOUR, now);
  assert.equal(periodMs, HL_PERIOD_MS);
  assert.deepEqual(rows.map(r => r.fetchedAt), [D - DAY + HOUR, D + HOUR], 'in the view, with the one in force at its start');
  // Every landing moves the version on; around a view, whole days: a view that moves within them reads the same rows (the pane keeps its lines).
  assert.equal(reader.version, 3);
  assert.deepEqual(reader.rowsAround(D + 2 * HOUR, D + 3 * HOUR).rows.map(r => r.fetchedAt), [D - DAY + HOUR, D + HOUR], 'the day before and the day itself, whole');
  assert.deepEqual(reader.rowsAround(D + 5 * HOUR, D + 9 * HOUR).rows.map(r => r.fetchedAt), reader.rowsAround(D + 2 * HOUR, D + 3 * HOUR).rows.map(r => r.fetchedAt));
  // A minute later nothing is asked; five minutes later the newest two days again, never the day before them.
  reader.ensure(D - DAY + HOUR, now, now + MIN, () => {});
  assert.equal(asked.length, 3);
  reader.ensure(D - DAY + HOUR, now + 5 * MIN, now + 5 * MIN, () => {});
  await settle();
  assert.deepEqual(asked.slice(3).map(u => u.slice(-15, -5)), ['2026-11-14', '2026-11-15']);
});

test('a wide view reads the rollup, a refusal stops the asking, and without a pass nothing is asked', async () => {
  const now = D + 12 * HOUR, wide = { t0: now - (HL_MAX_DAYS + 1) * DAY, t1: now };
  const rolled = rig(() => ({ status: 200, body: { ...HEAD, hours: 4, rows: [row(now - 10 * DAY), row(now - 2 * HOUR)] } }));
  rolled.reader.ensure(wide.t0, wide.t1, now, () => {});
  await settle();
  assert.deepEqual(rolled.asked, ['https://levels.example/v1/plus/btc/long-short-history-4h.json']);
  const got = rolled.reader.rows(wide.t0, wide.t1);
  assert.equal(got.periodMs, HL_ROLLUP_MS);
  assert.equal(got.rows.length, 2);
  const refused = rig(() => ({ status: 403, body: { error: 'plus_required' } }));
  refused.reader.ensure(now - HOUR, now, now, () => {});
  await settle();
  const first = refused.asked.length;
  refused.reader.ensure(now - HOUR, now, now + HOUR, () => {});
  assert.equal(refused.asked.length, first, 'nothing more after the refusal');
  const member = rig(() => ({ status: 200, body: file('x', []) }), () => null);
  member.reader.ensure(now - HOUR, now, now, () => {});
  assert.deepEqual(member.asked, []);
  // A failed file is asked again a minute later, its rows kept.
  let fail = false;
  const flaky = rig(url => fail ? { status: 503, body: null } : { status: 200, body: file(url.slice(-15, -5), [row(D + HOUR)]) });
  flaky.reader.ensure(D, D + 2 * HOUR, D + 2 * HOUR, () => {});
  await settle();
  fail = true;
  flaky.reader.ensure(D, D + 2 * HOUR, D + 8 * HOUR, () => {});
  await settle();
  assert.equal(flaky.reader.rows(D, D + 2 * HOUR).rows.length, 1, 'kept through a failed read');
  const before = flaky.asked.length;
  flaky.reader.ensure(D, D + 2 * HOUR, D + 8 * HOUR + 30_000, () => {});
  assert.equal(flaky.asked.length, before, 'not within the minute');
  flaky.reader.ensure(D, D + 2 * HOUR, D + 8 * HOUR + 61_000, () => {});
  assert.ok(flaky.asked.length > before);
  const rows: HlRow[] = flaky.reader.rows(D, D + 2 * HOUR).rows;
  assert.equal(rows[0]!.createdAt, D + HOUR - 6 * MIN);
  // What an empty pane says: a file that could not be read with nothing of it held is a failure; one kept through a failed read, or a day the
  // service has none of (404, before its history), is not; a refusal is said apart.
  assert.equal(flaky.reader.failed(D, D + 2 * HOUR), false, 'rows kept: not a failure');
  const down = rig(() => ({ status: 503, body: null }));
  down.reader.ensure(D, D + 2 * HOUR, D + 2 * HOUR, () => {});
  await settle();
  assert.equal(down.reader.failed(D, D + 2 * HOUR), true);
  const none = rig(() => ({ status: 404, body: null }));
  none.reader.ensure(D, D + 2 * HOUR, D + 2 * HOUR, () => {});
  await settle();
  assert.equal(none.reader.failed(D, D + 2 * HOUR), false, 'a day the service has none of');
  assert.deepEqual([refused.reader.refused, none.reader.refused], [true, false]);
});

test('end marks and tags stay inside a short pane; where they cannot all fit, the most crowded tags give way', () => {
  // A 120 px pane: about 81 px between the top and bottom limits, room for six 14 px slots.
  const ends = [
    { id: 'bitget', x: 500, y: 10 }, { id: 'okx', x: 500, y: 24 }, { id: 'binance', x: 500, y: 26 }, { id: 'bybit', x: 500, y: 28 },
    { id: 'gate', x: 500, y: 40 }, { id: 'hl', x: 500, y: 25, tag: '-PnL' }, { id: 'hl', x: 500, y: 45, tag: 'All' }, { id: 'hl', x: 500, y: 87, tag: '+PnL' },
  ];
  const placed = placeEnds(ends, 6, 87);
  assert.equal(placed.length, 6, 'two tags give way');
  assert.deepEqual(placed.filter(e => e.tag).map(e => e.tag), ['+PnL'], 'the tags in the crowd go first; the lone one at the bottom stays');
  for (const e of placed) assert.ok(e.y >= 6 && e.y <= 87, `${e.id} at ${e.y}`);
  const ys = placed.map(e => e.y);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i]! - ys[i - 1]! >= 14 - 1e-9, `${ys}`);
  // Room for all: none dropped, and a stack that ran past the bottom is lifted back inside it.
  const lifted = placeEnds([{ x: 0, y: 80 }, { x: 0, y: 82 }, { x: 0, y: 84, tag: 'All' }], 6, 87);
  assert.deepEqual(lifted.map(e => e.y), [59, 73, 87]);
  // Ends far apart in time are not pushed apart.
  assert.deepEqual(placeEnds([{ x: 0, y: 50 }, { x: 300, y: 52 }], 6, 87).map(e => e.y), [50, 52]);
  // The line brought forward from the table keeps its tag in the crowd: the others give way in its place.
  const kept = placeEnds(ends.map(e => e.tag === '-PnL' ? { ...e, keep: true } : e), 6, 87);
  assert.equal(kept.length, 6);
  assert.deepEqual(kept.filter(e => e.tag).map(e => e.tag), ['-PnL']);
});

test('the popup names each Hyperliquid line with its share and the wallets or dollars behind it, and says what they count', () => {
  const rows = readSidesRows(file('2026-11-15', [row(D + HOUR)]))!;
  const at = D + HOUR + 10 * MIN;
  const wallets = hlCardLines(hlLines(rows, 'groups', 'wallets', HL_PERIOD_MS), at, 'wallets');
  assert.deepEqual(wallets.slice(0, 3).map(l => l.label), ['Hyperliquid +PnL', 'Hyperliquid Everyone', 'Hyperliquid −PnL']);
  assert.equal(wallets[0]!.text, '71.4% long · 28.6% short · longs 2.50× the shorts · 10 long, 4 short');
  assert.equal(wallets[0]!.color, 'buy');
  assert.ok(wallets.every(l => l.table === false), 'the table carries the rows; the notes stay with the help');
  assert.match(wallets[3]!.text, /^Hyperliquid: every wallet's BTC position in HyperTracker's snapshots/);
  assert.equal(wallets.length, 4);
  const dollars = hlCardLines(hlLines(rows, 'groups', 'usd', HL_PERIOD_MS), at, 'usd');
  assert.deepEqual(dollars.slice(0, 2).map(l => l.label), ['Hyperliquid +PnL', 'Hyperliquid −PnL']);
  assert.equal(dollars[0]!.text, '71.4% long · 28.6% short · longs 2.50× the shorts · $1K long, $400 short');
  assert.match(dollars[dollars.length - 1]!.text, /^In dollars every long has a short/);
  // A band by its range; a moment past the hold has no reading.
  const bands = hlCardLines(hlLines(rows, 'pnl', 'wallets', HL_PERIOD_MS), D + 5 * HOUR, 'wallets');
  assert.equal(bands[0]!.label, 'Made $1M+');
  assert.equal(bands[0]!.text, 'no reading');
  assert.deepEqual(hlCardLines([], at, 'wallets'), []);
  const PALETTE = { bid: '#00ff00', ask: '#ff0000', text: '#000000', muted: '#888888' };
  const table = hlTableRows(hlLines(rows, 'groups', 'wallets', HL_PERIOD_MS), at, PALETTE);
  assert.deepEqual(table[0]!.map(c => c.text), ['Hyperliquid +PnL', '71.4%', '28.6%', '2.50×']);
  assert.equal(table[0]![3]!.color, table[0]![1]!.color, 'the longs lead: × in their colour');
  // Alone in the pane (the exchanges off): the head names Hyperliquid, so the rows name the groups alone.
  assert.deepEqual(hlTableRows(hlLines(rows, 'groups', 'wallets', HL_PERIOD_MS), at, PALETTE, true).map(r => r[0]!.text), ['+PnL', 'Everyone', '−PnL']);
  assert.deepEqual(hlTableRows(hlLines(rows, 'groups', 'wallets', HL_PERIOD_MS), D, PALETTE)[0]!.map(c => c.text), ['Hyperliquid +PnL', '–', '–', '–']);
});

// The fixed groups (the levels service's fixed.rs, 2026-11-28): the +PnL and -PnL wallets of an anchor, counted later wherever their PnL went.
const CELL4 = ['walletsLong', 'walletsShort', 'usdLong', 'usdShort'];
/** A fixed group's row fetched at `at`: its +PnL members 3 long and 1 short ($100 each), its -PnL members 5 and 5. */
const fixedRow = (at: number): unknown[] => [at - 41 * MIN, at - 6 * MIN, at, [3, 1, 300, 100], [5, 5, 500, 500]];
const fixedFile = (kind: 'day' | 'week', anchor: string, rows: unknown[][]): unknown =>
  ({ v: 1, coin: 'BTC', kind, anchor, asOf: D - 30 * MIN, createdAt: D + 5 * MIN, fetchedAt: D + 10 * MIN, members: [10, 20], followDays: kind === 'day' ? 35 : 365, cell: CELL4, rows });
const INDEX = { v: 1, coin: 'BTC', day: ['2026-11-15', '2026-11-14', '2026-11-16'], week: ['2026-11-09'], followDays: [35, 365] };
/** 2026-11-09T00:00:00Z, the Monday before D (a Sunday). */
const MONDAY = D - 6 * DAY;

test('the fixed groups\' index and files are read, a broken row left out and another shape refused', () => {
  const index = readFixedIndex(INDEX)!;
  assert.deepEqual(index.day, [D - DAY, D, D + DAY], 'in day order');
  assert.deepEqual(index.week, [MONDAY]);
  assert.deepEqual(index.follow, [35, 365]);
  assert.equal(readFixedIndex({ ...INDEX, followDays: [35] }), null);
  assert.equal(readFixedIndex({ ...INDEX, v: 2 }), null);
  const file = readFixedFile(fixedFile('day', '2026-11-15', [fixedRow(D + 2 * HOUR), [1, 2], fixedRow(D + HOUR)]))!;
  assert.equal(file.kind, 'day');
  assert.equal(file.anchor, D);
  assert.deepEqual(file.members, [10, 20]);
  assert.deepEqual(file.rows.map(r => r.fetchedAt), [D + HOUR, D + 2 * HOUR], 'in fetch order, the broken row left out');
  assert.equal(readFixedFile({ ...(fixedFile('day', '2026-11-15', []) as object), kind: 'month' }), null);
  assert.equal(readFixedFile({ ...(fixedFile('day', '2026-11-15', []) as object), anchor: '15 Nov' }), null);
  assert.equal(fixedUrls(LEVELS)!.index, 'https://levels.example/v1/plus/btc/long-short-fixed.json');
  assert.equal(fixedUrls(LEVELS)!.day('2026-11-15'), 'https://levels.example/v1/plus/btc/long-short-fixed/2026-11-15.json');
  assert.equal(fixedUrls(LEVELS)!.week('2026-11-09'), 'https://levels.example/v1/plus/btc/long-short-fixed-week/2026-11-09.json');
});

test('a view reads the group of its first day, a wide view the Monday\'s before it, and a gap the latest group that still reaches its end', () => {
  assert.equal(mondayOf(D + 5 * HOUR), MONDAY, 'a Sunday: the Monday before');
  assert.equal(mondayOf(MONDAY + 3 * HOUR), MONDAY);
  const index = readFixedIndex(INDEX)!;
  assert.deepEqual(fixedAnchor(D + 2 * HOUR, D + 5 * HOUR, index), { kind: 'day', day: D });
  // A day without a group (the service kept none): the latest one before the view whose 35 days reach its end.
  assert.deepEqual(fixedAnchor(D + 2 * DAY + HOUR, D + 2 * DAY + 5 * HOUR, index), { kind: 'day', day: D + DAY });
  // Before every group: the earliest inside the view, else none.
  assert.deepEqual(fixedAnchor(D - 2 * DAY, D - DAY / 2, index), { kind: 'day', day: D - DAY });
  assert.equal(fixedAnchor(D - 5 * DAY, D - 4 * DAY, index), null);
  // Wider than a month: the Monday's group at or before the start.
  assert.deepEqual(fixedAnchor(D - 3 * DAY, D + 37 * DAY, index), { kind: 'week', day: MONDAY });
});

test('the fixed lines are +PnL and -PnL of the members holding a position, at fetchedAt, by wallets or dollars, and say since when', () => {
  const day = readFixedFile(fixedFile('day', '2026-11-15', [fixedRow(D + HOUR), fixedRow(D + 2 * HOUR)]))!;
  const lines = hlFixedLines(day, 'wallets');
  assert.deepEqual(lines.map(l => l.key), ['posFixed', 'negFixed']);
  assert.deepEqual(lines.map(l => l.rank), [7, 0]);
  assert.deepEqual(lines[0]!.points.map(p => p.t), [D + HOUR, D + 2 * HOUR]);
  assert.equal(lines[0]!.points[0]!.long, 3 / 4);
  assert.equal(lines[1]!.points[0]!.long, 0.5);
  assert.equal(lines[0]!.periodMs, HL_PERIOD_MS);
  assert.deepEqual(lines[0]!.fixed, { since: D + 10 * MIN, members: 10 });
  assert.deepEqual(lines[1]!.fixed, { since: D + 10 * MIN, members: 20 });
  assert.equal(hlFixedLines(day, 'usd')[0]!.points[0]!.long, 300 / 400);
  const week = readFixedFile(fixedFile('week', '2026-11-09', [fixedRow(D + HOUR)]))!;
  assert.equal(hlFixedLines(week, 'wallets')[0]!.periodMs, HL_ROLLUP_MS);
  // The sides' own lines then give everyone alone (none in dollars); the names say fixed, the tags stay short.
  const rows = readSidesRows(file('2026-11-15', [row(D + HOUR)]))!;
  assert.deepEqual(hlLines(rows, 'fixed', 'wallets', HL_PERIOD_MS).map(l => l.key), ['all']);
  assert.deepEqual(hlLines(rows, 'fixed', 'usd', HL_PERIOD_MS), []);
  assert.equal(hlName('posFixed'), '+PnL, fixed');
  assert.equal(hlTag('negFixed'), '−PnL');
  // The popup says how many members still hold, and when the groups were fixed.
  const card = hlCardLines(lines, D + HOUR + MIN, 'wallets');
  assert.ok(card.some(l => (l.text ?? '').includes('4 of 10 still hold BTC')), JSON.stringify(card));
  // When they were fixed is a line of its own, which the table says under its rows too; why they are fixed is the popup's alone.
  const fixedAt = card.find(l => (l.text ?? '').startsWith('Wallets fixed at'));
  assert.ok(fixedAt && fixedAt.table !== false, JSON.stringify(card));
  assert.equal(card.find(l => (l.text ?? '').startsWith('+PnL and −PnL fixed:'))?.table, false);
  // In dollars the fixed groups are not said to sit on opposite sides of 50 % (a wallet that opened since is in neither); the live ones are.
  const dollars = (split: 'groups' | 'fixed') => hlCardLines(lines, D + HOUR + MIN, 'usd', split).find(l => (l.text ?? '').startsWith('In dollars'))!;
  assert.equal(dollars('fixed').text, 'In dollars every long has a short: all wallets together are always half long.');
  assert.match(dollars('groups').text, /opposite sides of 50 %/);
  assert.notEqual(dollars('fixed').table, false, 'the table says it too');
});

test('with the groups fixed the reader asks the index, then the chosen group, again every five minutes while it is followed', async () => {
  const now = D + 6 * HOUR;
  const { reader, asked } = rig(url => url.endsWith('/long-short-fixed.json') ? { status: 200, body: INDEX }
    : url.endsWith('/long-short-fixed/2026-11-15.json') ? { status: 200, body: fixedFile('day', '2026-11-15', [fixedRow(D + HOUR)]) }
      : { status: 404, body: null });
  let changes = 0;
  reader.ensureFixed(D + 2 * HOUR, D + 5 * HOUR, now, () => { changes++; });
  await settle();
  assert.deepEqual(asked.map(u => u.split('/plus/btc/')[1]), ['long-short-fixed.json'], 'the index first');
  assert.equal(reader.fixed(D + 2 * HOUR, D + 5 * HOUR), null);
  reader.ensureFixed(D + 2 * HOUR, D + 5 * HOUR, now, () => { changes++; });
  await settle();
  assert.deepEqual(asked.map(u => u.split('/plus/btc/')[1]), ['long-short-fixed.json', 'long-short-fixed/2026-11-15.json']);
  assert.equal(reader.fixed(D + 2 * HOUR, D + 5 * HOUR)!.rows.length, 1);
  assert.equal(changes, 2);
  // A minute later nothing; five minutes later both again (the group is followed for 35 days).
  reader.ensureFixed(D + 2 * HOUR, D + 5 * HOUR, now + MIN, () => {});
  assert.equal(asked.length, 2);
  reader.ensureFixed(D + 2 * HOUR, D + 5 * HOUR, now + 5 * MIN, () => {});
  await settle();
  assert.equal(asked.length, 4);
});

test('groups wear plain amounts unless the nicknames are asked for, and whoever draws them hears of a change', () => {
  assert.equal(nicknamesOn(), false);
  const plain = hlName('pnl8');
  assert.match(plain, /^Made /);
  let heard = 0;
  const stop = onNicknames(() => { heard++; });
  try {
    setNicknames(true); setNicknames(true);
    assert.deepEqual([heard, hlName('pnl8'), hlName('size7'), hlName('all')], [1, 'Money Printer', 'Leviathan', 'Everyone']);
  } finally { setNicknames(false); stop(); }
  assert.equal(hlName('pnl8'), plain);
});
