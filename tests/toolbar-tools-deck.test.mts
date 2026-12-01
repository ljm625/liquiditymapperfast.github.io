// The top bar's last deck without the Plus button (Karl, 2026-11-30: "Since the plus feature got delayed, this part of the top bar has a gap
// ... Place the guide and author buttons in the same row"): the Guide and the Author share the first row, Install and the screenshot the
// second as halves, the screenshot taking the whole row where installing is not offered; while Plus is sold, the old rows under
// `.deck-tools-plus`, which no rule of the free layout reaches.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PLUS_FREE } from '../src/app/plus/config.ts';

const toolbar = fs.readFileSync('src/app/toolbar.ts', 'utf8'), css = fs.readFileSync('src/app/styles.css', 'utf8');
const rule = (selector: string): string => css.split('\n').find(line => line.startsWith(`${selector} {`)) ?? '';

test('with Plus free the Guide and the Author share the first row and the marks the second, Install before the screenshot', () => {
  assert.equal(PLUS_FREE, true, 'Plus is free: the layout without its button is the one shown');
  assert.match(toolbar, /PLUS_FREE\s*\?\s*deck\('tools', 'LiquidityMapperFast', \[this\.#guide, this\.#author\], \[this\.#install\.root, this\.#shot, \.\.\.unhosted\]\)/);
  assert.match(toolbar, /:\s*deck\('tools', 'LiquidityMapperFast', \[this\.#plus, this\.#guide\], \[this\.#author, this\.#install\.root, this\.#shot, \.\.\.unhosted\]\)/, 'sold: as before');
  assert.match(toolbar, /tools\.classList\.toggle\('deck-tools-plus', !PLUS_FREE\);/);
});

test('the first row gives each name its own width, the second is halves, and the screenshot takes the whole row where installing is not offered', () => {
  assert.match(rule('.toolbar.cockpit .deck-tools:not(.deck-tools-plus) .deck-row'), /grid-template-columns: auto auto;/, 'never twice the longer name');
  assert.match(rule('.toolbar.cockpit .deck-tools:not(.deck-tools-plus) .deck-row:last-of-type'), /grid-template-columns: 1fr 1fr;/);
  assert.match(rule('.toolbar.cockpit .deck-tools:not(.deck-tools-plus) .deck-row:has(> button.install[hidden]) > button.icon-btn'), /grid-column: 1 \/ -1;/);
  assert.match(rule(':root:not([data-frame="bevel"]) .toolbar.cockpit .deck-tools:not(.deck-tools-plus) .deck-row:first-of-type > button'), /padding-inline: 3px;/, 'the names\' sides as the Panels deck\'s, the bevel frame its own');
});

test('the Plus layout keeps its own columns, and no rule of the free layout reaches it', () => {
  assert.match(rule('.toolbar.cockpit .deck-tools-plus .deck-row'), /grid-template-columns: minmax\(0, 1fr\) 24px 24px;/);
  assert.match(rule('.toolbar.cockpit .deck-tools-plus .deck-row:first-of-type'), /grid-template-columns: auto minmax\(0, 1fr\);/);
  assert.match(rule('.toolbar.cockpit .deck-tools-plus .deck-row:has(> button.install[hidden]) > :first-child:not(.plus-btn)'), /grid-column: 1 \/ 3;/);
  const placing = css.split('\n').filter(line => /^(:root\S* )?\.toolbar\.cockpit \.deck-tools\b[^{]*\.deck-row[^{]*\{[^}]*(grid-template-columns|grid-column|padding)/.test(line));
  // The marks' own boxes (no sides: icons) are the same in both layouts; every other rule that places the rows names its layout.
  const scoped = placing.filter(line => !line.startsWith('.toolbar.cockpit .deck-tools .deck-row > button'));
  assert.equal(scoped.length, 7, scoped.join('\n'));
  for (const line of scoped) assert.match(line, /\.deck-tools(:not\(\.deck-tools-plus\)|-plus) /, line);
});
