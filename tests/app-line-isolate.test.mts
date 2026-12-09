import test from 'node:test';
import assert from 'node:assert/strict';
import { BOX_W, placeTable, type TableCell, type TableRoom } from '../src/app/panes/pane-table.ts';
import { boxedRows, frontLast, hiddenAmong, hoverLine, lineLook, linesCount, readHiddenLines, showAllLines, toggleLine, type HiddenLines } from '../src/app/panes/line-isolate.ts';
import { LAYOUT_KEYS, readSettings } from '../src/app/store.ts';

test('a click hides a line and the next shows it again; the last line drawn is never hidden; keys of other panes and coins are kept', () => {
  const present = ['binance', 'bybit', 'okx'];
  let hidden: HiddenLines = { funding: ['okx'] };
  hidden = toggleLine(hidden, 'ls', 'bybit', present);
  assert.deepEqual(hidden, { funding: ['okx'], ls: ['bybit'] });
  hidden = toggleLine(hidden, 'ls', 'okx', present);
  assert.deepEqual(hidden.ls, ['bybit', 'okx']);
  // Binance is the last line drawn: a click on it changes nothing (the same object back, so the store is not touched).
  assert.equal(toggleLine(hidden, 'ls', 'binance', present), hidden);
  hidden = toggleLine(hidden, 'ls', 'bybit', present);
  assert.deepEqual(hidden.ls, ['okx']);
  // A key hidden on another coin (Gate, listed there) stays hidden here, where it is not present.
  hidden = toggleLine({ ls: ['gateio'] }, 'ls', 'okx', present);
  assert.deepEqual(hidden.ls, ['gateio', 'okx']);
  // Showing the last hidden line leaves the pane out altogether.
  assert.deepEqual(toggleLine({ ls: ['okx'] }, 'ls', 'okx', present), {});
  assert.deepEqual(showAllLines({ ls: ['okx', 'bybit'], funding: ['okx'] }, 'ls'), { funding: ['okx'] });
  const none: HiddenLines = {};
  assert.equal(showAllLines(none, 'ls'), none, 'nothing hidden: nothing to change');
});

test('hidden among the lines present, never every line with something to draw', () => {
  assert.deepEqual([...hiddenAmong(undefined, ['a', 'b'])], []);
  assert.deepEqual([...hiddenAmong(['b', 'gone'], ['a', 'b'])], ['b']);
  // Every line hidden (a split changed, another coin): all are drawn, what is kept is not changed.
  assert.deepEqual([...hiddenAmong(['a', 'b'], ['a', 'b'])], []);
  // A row with no reading in view (c) does not count as one drawn: with a and b hidden the pane would be blank, so all are drawn.
  assert.deepEqual([...hiddenAmong(['a', 'b'], ['a', 'b', 'c'], ['a', 'b'])], []);
  assert.deepEqual([...hiddenAmong(['a'], ['a', 'b', 'c'], ['a', 'b'])], ['a']);
});

test('the line a pointer is on comes last and in front, the others faded; a hidden row brings none; the menu wins over the table', () => {
  assert.deepEqual(lineLook('a', null), { front: false, faded: false });
  assert.deepEqual(lineLook('a', 'a'), { front: true, faded: false });
  assert.deepEqual(lineLook('b', 'a'), { front: false, faded: true });
  assert.deepEqual(frontLast(['a', 'b', 'c'], x => x, 'a'), ['b', 'c', 'a']);
  assert.deepEqual(frontLast(['a', 'b', 'c'], x => x, null), ['a', 'b', 'c']);
  assert.equal(hoverLine('b', null, ['a', 'b']), 'b');
  assert.equal(hoverLine('c', null, ['a', 'b']), null, 'a hidden line is not drawn: nothing to bring forward');
  assert.equal(hoverLine('b', 'a', ['a', 'b']), 'a');
  assert.equal(hoverLine(null, null, ['a']), null);
});

test('the Lines button counts the lines drawn only while some are hidden', () => {
  assert.equal(linesCount(new Set(), ['a', 'b']), '');
  assert.equal(linesCount(new Set(['b']), ['a', 'b', 'c']), '2/3');
});

test('table rows of lines carry a box in the line colour, filled while drawn; a hidden line keeps its figures, muted; a row without a key has none', () => {
  const rows: TableCell[][] = [[{ text: 'Binance' }, { text: '60%', color: '#0f0', bar: 0.5, bold: true }], [{ text: 'Bybit' }, { text: '70%', color: '#0f0' }], [{ text: 'Median' }, { text: '1%' }]];
  const out = boxedRows(rows, ['binance', 'bybit'], ['#d4a106', '#e8590c'], new Set(['bybit']), '#888');
  assert.deepEqual(out[0], [{ text: 'Binance', box: { color: '#d4a106', on: true } }, { text: '60%', color: '#0f0', bar: 0.5, bold: true }]);
  assert.deepEqual(out[1], [{ text: 'Bybit', box: { color: '#e8590c', on: false }, color: '#888' }, { text: '70%', color: '#888', bar: undefined, bold: false }]);
  assert.deepEqual(out[2], [{ text: 'Median' }, { text: '1%' }]);
  assert.equal(rows[0]![0]!.box, undefined, 'the rows given are not changed');
});

test('a row name with a box widens its column by the box, so the table is placed for it', () => {
  const measure = (text: string): number => text.length * 5;
  const room: TableRoom = { w: 700, h: 140, plotW: 400, axisW: 60, pointing: false };
  const plain = [[{ text: 'Binance' }, { text: '60%' }], [{ text: 'OKX' }, { text: '50%' }]];
  const boxed = boxedRows(plain, ['binance', 'okx'], ['#111', '#222'], new Set(), '#888');
  const a = placeTable(measure, room, { heads: ['', 'Longs'], minCols: 2, rows: plain })!, b = placeTable(measure, room, { heads: ['', 'Longs'], minCols: 2, rows: boxed })!;
  assert.equal(b.widths![0]! - a.widths![0]!, BOX_W);
  assert.equal(b.width - a.width, BOX_W);
});

test('hidden lines are saved and carried by layouts, read field by field', () => {
  assert.ok((LAYOUT_KEYS as readonly string[]).includes('hiddenLines'));
  assert.deepEqual(readSettings({}).hiddenLines, {});
  assert.deepEqual(readSettings({ hiddenLines: { ls: ['okx', 'okx', 'hl:pos', 3, ''], funding: 'okx', other: ['x'] } }).hiddenLines, { ls: ['okx', 'hl:pos'] });
  assert.deepEqual(readHiddenLines(['okx']), {});
  assert.deepEqual(readHiddenLines(null), {});
  assert.equal(readHiddenLines({ ls: Array.from({ length: 100 }, (_, i) => `k${i}`) }).ls!.length, 64);
  assert.deepEqual(readHiddenLines({ ls: ['x'.repeat(65), 'ok'] }), { ls: ['ok'] });
});
