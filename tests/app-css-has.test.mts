import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// A `:has()` before a selector's last part must end in a part that names something: a class, an id, an attribute or a tag (styles.css, the note
// at its top). Chrome restyles what such rules point at under every element a `:has()` was tested on, whenever anything under it changes; ending
// in `*`, `:not(...)` or `:first-child` alone made that every element under `<main>`, several times a second (2026-12-04, 10 to 39 ms each time).

/** The stylesheet without its comments. */
const read = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Where the bracket or parenthesis opened at `at` closes. */
function closing(text: string, at: number): number {
  const open = text[at]!, close = open === '(' ? ')' : ']';
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === '\'') { i = text.indexOf(ch, i + 1); if (i < 0) return text.length; continue; }
    if (ch === open) depth++; else if (ch === close && --depth === 0) return i;
  }
  return text.length;
}

/** Split at the commas outside any parentheses or brackets. */
function splitTop(text: string): string[] {
  const out: string[] = []; let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '(' || ch === '[') i = closing(text, i);
    else if (ch === '"' || ch === '\'') i = text.indexOf(ch, i + 1);
    else if (ch === ',') { out.push(text.slice(from, i)); from = i + 1; }
  }
  out.push(text.slice(from));
  return out.map(s => s.trim()).filter(Boolean);
}

/** Every style rule's selector list in a stylesheet (the at-rules' own preludes left out; rules nested in them kept). */
function selectorLists(text: string): string[] {
  const out: string[] = []; let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === '\'') { const end = text.indexOf(ch, i + 1); i = end < 0 ? text.length : end; continue; }
    if (ch === '(') { i = closing(text, i); continue; }
    if (ch === '{') { const prelude = text.slice(from, i).trim(); if (prelude && !prelude.startsWith('@')) out.push(prelude); from = i + 1; }
    else if (ch === '}' || ch === ';') from = i + 1;
  }
  return out;
}

/** Where a selector's last part (its last compound) starts: after its last combinator outside parentheses and brackets. */
function lastPartAt(selector: string): number {
  let at = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (ch === '(' || ch === '[') { i = closing(selector, i); continue; }
    if (ch === '>' || ch === '+' || ch === '~' || /\s/.test(ch)) {
      let j = i; while (j < selector.length && /[\s>+~]/.test(selector[j]!)) j++;
      at = j; i = j - 1;
    }
  }
  return at;
}

/** Whether a compound names something Chrome can find its elements by: a tag, a class, an id or an attribute (or an `:is()`/`:where()` of such). */
function names(compound: string): boolean {
  if (/^[a-zA-Z]/.test(compound)) return true;
  for (let i = 0; i < compound.length; i++) {
    const ch = compound[i]!;
    if (ch === '.' || ch === '#' || ch === '[') return true;
    if (ch === ':') {
      const m = /^::?([\w-]+)/.exec(compound.slice(i));
      if (!m) continue;
      i += m[0].length;
      if (compound[i] === '(') {
        const end = closing(compound, i), argument = compound.slice(i + 1, end);
        if ((m[1] === 'is' || m[1] === 'where') && splitTop(argument).every(names)) return true;
        i = end;
      } else i--;
    }
  }
  return false;
}

/** The selectors with a `:has()` before their last part whose last part names nothing. */
function unnamedTails(text: string): string[] {
  const out: string[] = [];
  for (const list of selectorLists(text)) for (const selector of splitTop(list)) {
    const at = lastPartAt(selector);
    if (selector.slice(0, at).includes(':has(') && !names(selector.slice(at))) out.push(selector);
  }
  return out;
}

test('the check finds the rules that restyled the page\'s main column, and passes what replaced them', () => {
  const planted = [
    '.toolbar.cockpit .deck-tools-plus .deck-row:has(> button.install[hidden]) > :first-child:not(.plus-btn) { grid-column: 1 / 3; }',
    '.panel.sized .panel-body:has(> [data-fill]) > * { flex: 0 0 auto; }',
    ':where([data-frame="bevel"]) .layout-row:is(:has(> button:not(:disabled):is(:hover, :focus-visible)), [data-preview]:hover, [data-preview]:has(:focus-visible)) > :not(button) { color: var(--bar-text); }',
  ].join('\n');
  assert.equal(unnamedTails(planted).length, 3);
  const fixed = [
    '.toolbar.cockpit .deck-tools-plus .deck-row:has(> button.install[hidden]) > .author-btn { grid-column: 1 / 3; }',
    '.panel.sized .panel-body:has(> [data-fill]) { display: flex; }',
    ':where([data-frame="bevel"]) .layout-row:is(:has(> button:not(:disabled):is(:hover, :focus-visible)), [data-preview]:hover, [data-preview]:has(:focus-visible)) > :is(.layout-date, .script-example-name, .script-on) { color: var(--bar-text); }',
    'html[data-layout^="phone"] main[data-tab="map"]:is(:has(.pane.lt:not([hidden])), :has(.pane.funding:not([hidden]))) .pane.sizes:not([hidden]) { flex-basis: 30% !important; }',
    '.sheet .sheet-field.stack:has(> select) > select { grid-row: 2; }',
    'html:not([data-frame="bevel"]) .sheet .size-ctl:has(> .size-menu)::after { right: 11px; }',
    '@media (max-width: 600px) { .a:has(> .b) .c { color: red; } }',
  ].join('\n');
  assert.deepEqual(unnamedTails(fixed), []);
  assert.deepEqual(unnamedTails('@media (max-width: 600px) { .a:has(> .b) > * { color: red; } }'), ['.a:has(> .b) > *'], 'inside an at-rule too');
});

test('no stylesheet of the page has a :has() before a last part that names nothing (2026-12-04)', () => {
  const dir = 'src/app', files = fs.readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('.css')).map(f => path.join(dir, f));
  assert.ok(files.length >= 3, `found the stylesheets (${files.join(', ')})`);
  const found = files.flatMap(file => unnamedTails(read(file)).map(s => `${file}: ${s}`));
  assert.deepEqual(found, []);
});
