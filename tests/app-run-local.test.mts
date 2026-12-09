import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GUIDE_URL, INSTALL_COMMANDS, LOCAL_ADDRESS, LOCAL_VENUES, REPO_URL, SETUP_PROMPT, UPDATE_COMMANDS, WEBSITE_VENUES, replyLine, setupPrompt } from '../src/app/run-local/prompt.ts';
import { LOCAL_SERVICE } from '../src/app/served.ts';
import { LANGUAGES } from '../src/app/i18n.ts';
import { STATUS_SLOTS, fitsIn, statusForms } from '../src/app/statusbar.ts';
import { SECTIONS } from '../src/app/guide/content.ts';
import { BROWSER_VENUES } from '../src/shared/venues.ts';
import { PUBLIC_ORDERBOOK_VENUE_IDS } from '../src/server/public-orderbook-selection.mts';
import { CONNECTOR_FACTORIES } from '../src/server/v2/connectors.mts';
import { NODE_TOO_OLD, loadsSqlite } from '../src/server/node-support.mts';

const read = (...parts: string[]): string => fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8');

test('the prompt names the official repository, the commands the panel lists and what a working copy answers', () => {
  assert.match(SETUP_PROMPT, /^Help me install or update LiquidityMapperFast on my computer\./);
  assert.ok(SETUP_PROMPT.includes(`Official code (free, MIT licence): ${REPO_URL}\n`));
  assert.ok(SETUP_PROMPT.includes(`git clone ${REPO_URL}.git`));
  for (const command of ['cd LiquidityMapperFast', 'npm ci --include=dev', 'npm run build', 'npm run live', 'git pull --ff-only origin master']) {
    assert.ok(SETUP_PROMPT.includes(command), command);
  }
  // What it checks is what the server says: its health answer, its state's statuses, its line once it listens, its address.
  assert.ok(SETUP_PROMPT.includes(`"service":"${LOCAL_SERVICE}"`));
  assert.ok(read('src', 'server', 'http.mts').includes(`service: '${LOCAL_SERVICE}'`), 'the server names itself as the page and the prompt expect');
  assert.ok(read('src', 'server', 'v2', 'api.mts').includes('statuses'), 'the state lists each venue under statuses');
  // The states it calls normal are states the server reports (its feeds' states, and HyperTracker's mode without a key).
  const states = read('src', 'domain', 'contracts.ts') + read('src', 'adapters', 'hypertracker-mock.mts');
  for (const state of ['connecting', 'backoff', 'mock', 'unavailable']) {
    assert.ok(SETUP_PROMPT.includes('"' + state + '"') && states.includes("'" + state + "'"), state);
  }
  assert.ok(SETUP_PROMPT.includes('"LiquidityMapperFast local server listening at"'));
  assert.ok(read('src', 'server', 'main.mts').includes('LiquidityMapperFast local server listening at http://'), 'the line the prompt waits for');
  assert.ok(read('src', 'server', 'main.mts').includes('Number(process.env.PORT ?? 8787)'), 'the port the prompt and the panel name');
  assert.ok(SETUP_PROMPT.includes('127.0.0.1:8787') && SETUP_PROMPT.includes('PORT environment variable'));
  assert.ok(SETUP_PROMPT.includes('docs/run-locally.md'));
  assert.ok(fs.existsSync(path.join(process.cwd(), 'docs', 'run-locally.md')));
  assert.equal(GUIDE_URL, `${REPO_URL}/blob/master/docs/run-locally.md`);
  assert.equal(LOCAL_ADDRESS, 'http://127.0.0.1:8787/?coin=BTC');
});

test('the prompt keeps the assistant inside its bounds', () => {
  for (const rule of ['Ask before you install software', 'never use sudo or administrator rights', 'do not install it there', 'leave .env files alone',
    'never stop a program you did not start', 'Never delete data/runtime/', 'leave it and set the PORT', 'do not work around that',
    "ask for my approval to run that command outside it, through your tool's own approval request", 'my operating system would have to grant a permission']) {
    assert.ok(SETUP_PROMPT.includes(rule), rule);
  }
  assert.ok(!/HyperLiquidMap/i.test(SETUP_PROMPT), 'the repository is named by its own name');
  // One line a step, and steps 1 to 8 in order (an assistant follows them by number: "go to step 5").
  const steps = [...SETUP_PROMPT.matchAll(/^(\d)\. /gm)].map(m => Number(m[1]));
  assert.deepEqual(steps, [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const target of [...SETUP_PROMPT.matchAll(/step (\d)/g)].map(m => Number(m[1]))) assert.ok(target >= 1 && target <= 8);
});

test('the Node.js versions the prompt asks for are the ones the start script accepts', () => {
  assert.ok(SETUP_PROMPT.includes('Node.js must be 22.13 or later on the 22 line, or 23.4 or later'));
  for (const [version, ok] of [['v20.18.0', false], ['v22.5.0', false], ['v22.12.0', false], ['v22.13.0', true], ['v22.21.1', true], ['v23.0.0', false],
    ['v23.3.0', false], ['v23.4.0', true], ['v24.0.0', true], ['v26.1.0', true]] as const) {
    assert.equal(loadsSqlite(version), ok, version);
  }
  assert.equal(NODE_TOO_OLD('v22.12.0'), 'LiquidityMapperFast needs Node.js 22.13 or later on the 22 line, or 23.4 or later; this is v22.12.0. Install the current LTS from https://nodejs.org/en/download, then start it again.');
  const pkg = JSON.parse(read('package.json')) as { engines: { node: string }; scripts: Record<string, string> };
  assert.equal(pkg.engines.node, '^22.13.0 || >=23.4.0');
  // The collector marks on threads sized to the computer, not on the server's one thread (Research_Findings.md 2026-12-05).
  assert.equal(pkg.scripts.live, 'node --v8-pool-size=0 --concurrent-marking-max-worker-num=0 build/tools/scripts/start-live.mjs');
  assert.ok(read('scripts', 'start-live.mts').includes('loadsSqlite'), 'the start script checks the version before it loads node:sqlite');
});

test('a page in another language asks for answers in it; an English page adds nothing', () => {
  assert.equal(replyLine('en', 'English'), '');
  assert.equal(setupPrompt('en', 'English'), SETUP_PROMPT);
  for (const { code, name } of LANGUAGES.filter(l => l.code !== 'en')) {
    const line = replyLine(code, name);
    assert.match(line, new RegExp(`^Please reply in [A-Z][a-z]+(?: [A-Z][a-z]+)? \\(${name}\\)\\.$`), code);
    assert.equal(setupPrompt(code, name), `${SETUP_PROMPT}\n\n${line}`);
  }
  assert.equal(replyLine('de', 'Deutsch'), 'Please reply in German (Deutsch).');
  assert.equal(replyLine('zh', '中文'), 'Please reply in Simplified Chinese (中文).');
});

test('the commands for a person: a new copy, and an update that keeps the history', () => {
  assert.deepEqual(INSTALL_COMMANDS, [`git clone ${REPO_URL}.git`, 'cd LiquidityMapperFast', 'npm ci --include=dev', 'npm run build', 'npm run live']);
  assert.equal(REPO_URL.split('/').at(-1), 'LiquidityMapperFast', 'the folder git clone makes is the one cd enters');
  assert.deepEqual(UPDATE_COMMANDS, ['git pull --ff-only origin master', 'npm ci --include=dev', 'npm run build', 'npm run live']);
  const docs = read('docs', 'run-locally.md');
  for (const command of [...INSTALL_COMMANDS, ...UPDATE_COMMANDS]) assert.ok(docs.includes(command), `docs/run-locally.md: ${command}`);
});

test('the venue counts the panel, the guide and the docs say are the ones the code reads', () => {
  assert.equal(WEBSITE_VENUES, BROWSER_VENUES.length);
  const local = new Set<string>([...PUBLIC_ORDERBOOK_VENUE_IDS, ...Object.keys(CONNECTOR_FACTORIES)]);
  assert.equal(local.size, PUBLIC_ORDERBOOK_VENUE_IDS.length + Object.keys(CONNECTOR_FACTORIES).length, 'no venue counted twice');
  assert.equal(LOCAL_VENUES, local.size);
  const section = SECTIONS.find(s => s.id === 'run-locally');
  assert.ok(section, 'the guide has the section the panel links to');
  const first = section.blocks[0];
  assert.ok(first?.t === 'p' && first.text.startsWith('**Run locally**'), 'its first block says what the feature is');
  assert.ok(first.t === 'p' && first.text.includes(`from up to ${LOCAL_VENUES} venues`) && first.text.includes(`from ${WEBSITE_VENUES})`));
  assert.ok(read('docs', 'run-locally.md').includes(`up to ${LOCAL_VENUES} venues`));
  const panel = read('src', 'app', 'run-local', 'panel.ts');
  assert.ok(panel.includes("showGuide('run-locally')"));
  // Ceilings, not counts: a new copy starts with the recommended venues, as the website does, and the bar counts those switched on.
  for (const name of ['WEBSITE_VENUES', 'LOCAL_VENUES']) assert.ok(panel.includes(`t('Up to {n}', { n: String(${name}) })`), name);
});

test('the bar shows the word only where it fits beside every status word at its longest', () => {
  assert.equal(fitsIn(800, 800), true);
  assert.equal(fitsIn(800.4, 800), true, 'half a pixel of rounding');
  assert.equal(fitsIn(800.6, 800), false);
  assert.equal(fitsIn(0, 800), false, 'nothing measured: no answer');
  assert.equal(fitsIn(800, 0), false, 'a bar not laid out: no answer');
  const forms = statusForms();
  assert.deepEqual(Object.keys(forms), [...STATUS_SLOTS]);
  for (const slot of STATUS_SLOTS) {
    assert.ok(forms[slot].length > 0, slot);
    for (const form of forms[slot]) assert.ok(form.text.trim() !== '', slot);
  }
  assert.equal(forms.rec.length, 12, 'a date in each month: their names differ in length');
  assert.ok(forms.mark.every(form => form.state === 'stale' && form.text.includes(' · ')), 'a price with its age');
});
