import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { mcpServer } from '../src/server/v2/mcp.mts';
import { mcpTools, type McpData } from '../src/server/v2/mcp-tools.mts';
import { Downloads, FREE_BYTES } from '../src/server/v2/member-downloads.mts';
import { DOWNLOAD_LEVEL, Membership, memberTools, passLevel, PLUS_LEVEL, type MemberThread } from '../src/server/v2/member.mts';
import { Upstream } from '../src/server/v2/member-upstream.mts';
import { answerMember, type FromMemberWorker, type ToMemberWorker } from '../src/server/v2/member-worker.mts';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 7, 12);
const pass = (ent: number, tag = 'sig'): string => `v1.${Buffer.from(JSON.stringify({ exp: 1, ent })).toString('base64url')}.${tag}`;
const LEVELS_LINK = `https://levels.liquiditymapper.com/v1/k/${'a'.repeat(43)}/`, DATA_LINK = `/v1/d/${'b'.repeat(43)}/`, DATA_URL = `https://history.liquiditymapper.com${DATA_LINK}`;

type Served = unknown | ArrayBuffer | number;
/** The site's servers: what each address answers (a number is a status), and what they were asked. */
function site(files: Record<string, Served>): { fetch: (url: string, init?: RequestInit) => Promise<Response>; asked: { url: string; auth: string | null }[]; files: Record<string, Served> } {
  const asked: { url: string; auth: string | null }[] = [];
  return { asked, files, fetch: async (url, init) => {
    asked.push({ url, auth: new Headers(init?.headers).get('authorization') });
    assert.equal(init?.redirect, 'error');
    let found = files[url];
    if (typeof found === 'function') found = (found as () => Served)();
    if (found === undefined) return new Response('', { status: 404 });
    if (typeof found === 'number') return new Response('', { status: found });
    return new Response(found instanceof ArrayBuffer ? found : JSON.stringify(found));
  } };
}
const upstream = (files: Record<string, Served>, ent = 10) => { const s = site(files), up = new Upstream(s.fetch, () => NOW); up.setPass(pass(ent)); return { up, ...s }; };
const ask = async (up: Upstream, name: string, args: Record<string, unknown> = {}) => {
  const out = await answerMember(up, new Downloads(up, { root: os.tmpdir() }), name, args);
  return { ...out, body: JSON.parse(out.text) };
};
const link = { 'https://plus.liquiditymapper.com/v1/link': { base: LEVELS_LINK, until: NOW + 12 * HOUR, now: NOW } };

// ---- The pass -------------------------------------------------------------------------------------------------------------------------------

test('a pass is known by its shape, and says its level', () => {
  assert.equal(passLevel(pass(10)), 10);
  assert.equal(passLevel(pass(100)), 100);
  assert.equal(passLevel(pass(0)), 0);
  for (const bad of [null, 5, '', 'v1.x', 'v1.e30.sig', `v2${pass(10).slice(2)}`, `${pass(10)}\n`, `${pass(10)} x`, `v1.${'a'.repeat(3000)}.b`]) assert.equal(passLevel(bad), null, String(bad).slice(0, 20));
});

function thread(): MemberThread & { sent: ToMemberWorker[]; emit(event: string, what: unknown): void } {
  const listeners = new Map<string, (what: never) => void>(), sent: ToMemberWorker[] = [];
  return { sent, postMessage: m => { sent.push(m); }, on: (event: string, take: (what: never) => void) => { listeners.set(event, take); }, unref() {}, terminate() {}, emit: (event, what) => { listeners.get(event)?.(what as never); } } as ReturnType<typeof thread>;
}
const reply = (id: number, status = '', text = '{}'): FromMemberWorker => ({ id, text, isError: status !== '', status });

test('without a membership a tool says what to do, and nothing is started', async () => {
  let started = 0, now = NOW;
  const member = new Membership({ now: () => now, start: () => { started++; return thread(); }, port: () => 8799 });
  const said = async (level: number) => JSON.parse((await member.call('get_levels', {}, level)).text);
  let body = await said(PLUS_LEVEL);
  assert.equal(body.status, 'membership_not_connected');
  assert.match(body.error, /http:\/\/127\.0\.0\.1:8799/);
  member.connect(pass(10), NOW + HOUR);
  assert.deepEqual(member.status(), { connected: true, level: 10, until: NOW + HOUR });
  body = await said(DOWNLOAD_LEVEL);
  assert.equal(body.status, 'inner_circle_required');
  member.connect(pass(0), NOW + HOUR);
  assert.equal((await said(PLUS_LEVEL)).status, 'plus_required');
  now += 2 * HOUR;
  assert.equal((await said(PLUS_LEVEL)).status, 'membership_expired');
  assert.deepEqual(member.status(), { connected: false, level: 0, until: null });
  // One that has run out changes nothing; one said to last for ever is held for a day.
  member.connect(pass(10), now);
  assert.equal(member.status().connected, false);
  member.connect(pass(10), now + 900 * DAY);
  assert.equal(member.status().until, now + 25 * HOUR);
  assert.equal(started, 0);
});

test('the thread gets the pass before the first question, its answers in any order, and a refused pass is not shown again', async () => {
  const t = thread(), member = new Membership({ now: () => NOW, start: () => t, callMs: 60 });
  member.connect(pass(10), NOW + HOUR);
  const one = member.call('get_levels', { at: 1 }, PLUS_LEVEL), two = member.call('get_levels', { at: 2 }, PLUS_LEVEL);
  assert.deepEqual(t.sent.map(m => m.t), ['pass', 'call', 'call']);
  t.emit('message', reply(2, '', '"two"')); t.emit('message', reply(1, '', '"one"'));
  assert.deepEqual([(await one).text, (await two).text], ['"one"', '"two"']);
  // Nothing is sent for the same pass again; the next is.
  member.connect(pass(10), NOW + HOUR); member.connect(pass(10, 'next'), NOW + HOUR);
  assert.deepEqual(t.sent.slice(3).map(m => m.t), ['pass']);
  const slow = await member.call('get_levels', {}, PLUS_LEVEL);
  assert.equal(JSON.parse(slow.text).status, 'unreachable');
  const refused = member.call('get_levels', {}, PLUS_LEVEL);
  t.emit('message', reply(4, 'membership_refused'));
  await refused;
  assert.equal(member.status().connected, false);
  member.connect(pass(10, 'next'), NOW + HOUR);
  assert.equal(member.status().connected, false, 'the page hands the same one over again');
  assert.deepEqual(t.sent[t.sent.length - 1], { t: 'pass', pass: null }, 'the thread forgets it');
  assert.equal(JSON.parse((await member.call('x', {}, PLUS_LEVEL)).text).status, 'membership_refused');
  member.connect(pass(10, 'third'), NOW + HOUR);
  assert.equal(member.status().connected, true);
  member.disconnect();
  assert.deepEqual(t.sent[t.sent.length - 1], { t: 'pass', pass: null });
  assert.equal(JSON.parse((await member.call('x', {}, PLUS_LEVEL)).text).status, 'membership_not_connected');
});

test('a thread that dies answers what waited, and the next question starts another with the pass', async () => {
  const threads = [thread(), thread()];
  let n = 0;
  const member = new Membership({ now: () => NOW, start: () => threads[n++]! });
  member.connect(pass(10), NOW + HOUR);
  const waits = member.call('get_levels', {}, PLUS_LEVEL);
  threads[0]!.emit('error', new Error('out of memory')); threads[0]!.emit('exit', 1);
  assert.equal((await waits).isError, true);
  void member.call('get_levels', {}, PLUS_LEVEL);
  assert.deepEqual(threads[1]!.sent.map(m => m.t), ['pass', 'call']);
  threads[1]!.emit('message', reply(2));
});

test('a download the thread died under is said to have stopped, once', async () => {
  const threads = [thread(), thread()];
  let n = 0;
  const member = new Membership({ now: () => NOW, start: () => threads[n++]! });
  member.connect(pass(100), NOW + HOUR);
  const starts = member.call('download_data', {}, DOWNLOAD_LEVEL);
  threads[0]!.emit('message', reply(1, '', '{"state":"running"}'));
  await starts;
  threads[0]!.emit('error', new Error('out of memory'));
  const first = await member.call('get_download', {}, DOWNLOAD_LEVEL);
  assert.equal(first.isError, true);
  assert.equal(JSON.parse(first.text).status, 'failed');
  void member.call('get_download', {}, DOWNLOAD_LEVEL);
  assert.deepEqual(threads[1]!.sent.map(m => m.t), ['pass', 'call']);
  threads[1]!.emit('message', reply(2));
});

interface Reply { status: number; text: string }
const send = (port: number, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: '/', headers: { 'content-type': 'application/json', ...headers } }, res => { let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text })); });
  req.on('error', reject);
  req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
});

test('the route: this computer\'s own page connects, asks and takes back; the pass never comes out', async () => {
  const member = new Membership({ start: thread }), server = http.createServer(member.route);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port, p = pass(100), until = Date.now() + HOUR;
  try {
    assert.deepEqual(JSON.parse((await send(port, 'GET')).text), { connected: false, level: 0, until: null });
    for (const [body, headers, status] of [
      [{ pass: p, until }, { origin: 'https://evil.example' }, 403], [{ pass: p, until }, { 'sec-fetch-site': 'cross-site' }, 403], [{ pass: p, until }, { host: 'rebound.example' }, 403], [{ pass: p, until }, { 'x-forwarded-for': '1.2.3.4' }, 403],
      [{ pass: p, until }, { 'content-type': 'text/plain' }, 415], ['not json', {}, 400], ['null', {}, 400], [{ pass: 'v1.x.y', until }, {}, 400], [{ pass: p }, {}, 400], [{ pass: p, until, more: 'x'.repeat(9_000) }, {}, 413],
    ] as [unknown, Record<string, string>, number][]) {
      const r = await send(port, 'POST', body, headers);
      assert.equal(r.status, status, JSON.stringify(headers)); assert.ok(!r.text.includes(p));
    }
    assert.equal(member.status().connected, false);
    const set = await send(port, 'POST', { pass: p, until }, { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' });
    assert.deepEqual([set.status, JSON.parse(set.text)], [200, { connected: true, level: 100, until }]);
    for (const [method, headers] of [['GET', {}], ['PUT', {}]] as const) assert.ok(!(await send(port, method, undefined, headers)).text.includes('v1.'));
    assert.equal((await send(port, 'DELETE', undefined, { origin: 'https://evil.example' })).status, 403);
    assert.equal(member.status().connected, true);
    assert.equal(JSON.parse((await send(port, 'DELETE')).text).connected, false);
  } finally { server.close(); }
});

test('a member\'s question that takes long does not hold the recorder\'s own, and each tool says what it does', async () => {
  let let1 = (): void => {};
  const member = { call: () => new Promise<{ text: string }>(resolve => { let1 = () => resolve({ text: '{"late":1}' }); }) };
  const own = { name: 'own', title: 'Own', description: '', inputSchema: {}, run: () => ({ text: '{"own":1}' }) };
  const route = mcpServer({ info: { name: 'x', title: 'x', version: '1' }, instructions: '', tools: [own, ...memberTools(member)], log: () => {} });
  const server = http.createServer(route);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port, rpc = async (method: string, params: unknown = {}) => JSON.parse((await send(port, 'POST', { jsonrpc: '2.0', id: 1, method, params })).text).result;
  try {
    const slow = rpc('tools/call', { name: 'get_levels', arguments: {} });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal((await rpc('tools/call', { name: 'own', arguments: {} })).content[0].text, '{"own":1}');
    let1();
    assert.equal((await slow).content[0].text, '{"late":1}');
    const { tools } = await rpc('tools/list') as { tools: { name: string; annotations: Record<string, unknown>; inputSchema: { additionalProperties?: boolean } }[] };
    assert.deepEqual(tools.filter(t => t.annotations.readOnlyHint === false).map(t => t.name), ['download_data', 'cancel_download']);
    assert.ok(tools.every(t => t.annotations.destructiveHint === false));
  } finally { server.close(); }
});

test('a window older than the copy keeps goes to the membership; without one a window that reaches into the copy is cut as before', async () => {
  const asked: unknown[] = [];
  let level = 0;
  const data = { now: () => NOW, coin: 'BTC', keepMs: 7 * DAY, candleMarkets: () => ['binance:BTCUSDT'], markets: () => [], candlesPaced: async () => [], liquidations: async () => [],
    member: { status: () => ({ connected: level > 0, level, until: null }), call: async (name: string, args: unknown) => { asked.push([name, args]); return { text: '{}' }; } } } as unknown as McpData;
  const tool = (name: string) => mcpTools(data).find(t => t.name === name)!, lane = (name: string, args: Record<string, unknown>) => (tool(name).lane as (args: Record<string, unknown>) => string)(args);
  const old = { from: '2026-11-20', to: '2026-11-22' }, across = { from: '2026-11-20' };
  await tool('find_events').run(old);
  assert.deepEqual(asked, [['find_events', { from: Date.UTC(2026, 10, 20), to: Date.UTC(2026, 10, 22) }]]);
  assert.match((await tool('get_series').run({ metric: 'liquidations', timeframe: '1d', ...across })).text, /cut to what this copy keeps/);
  assert.equal(asked.length, 1);
  assert.equal(lane('get_series', across), 'recorder');
  level = 10;
  assert.equal(lane('get_series', across), 'members');
  await tool('get_series').run({ metric: 'liquidations', ...across });
  assert.deepEqual(asked[1], ['get_series', { metric: 'liquidations', from: Date.UTC(2026, 10, 20), to: NOW }]);
  assert.equal(lane('get_series', { hours: 24 }), 'recorder');
  assert.equal(lane('get_series', { metric: 'open_interest', ...old }), 'recorder');
  assert.equal(lane('get_series', { from: 'nonsense' }), 'recorder');
});

// ---- The site's servers -----------------------------------------------------------------------------------------------------------------------

test('a file is read under the secret link, without the pass; where no link is given, with it; and a refusal is said without either', async () => {
  const body = { rows: [] }, a = upstream({ ...link, [`${LEVELS_LINK}btc/x.json`]: body });
  assert.deepEqual(await a.up.levels('btc/x.json', HOUR), body);
  await a.up.levels('btc/x.json', HOUR);
  assert.deepEqual(a.asked.map(x => x.auth !== null), [true, false], 'the pass for the link alone, and the file read once');

  const b = upstream({ 'https://plus.liquiditymapper.com/v1/link': 403, 'https://levels.liquiditymapper.com/v1/btc/x.json': body });
  assert.deepEqual(await b.up.levels('btc/x.json', HOUR), body);

  // A link to somewhere else is no link.
  const c = upstream({ 'https://plus.liquiditymapper.com/v1/link': { base: 'https://evil.example/v1/k/x/', until: NOW + HOUR, now: NOW } });
  assert.equal(await c.up.levels('btc/x.json', HOUR), null);
  assert.ok(c.asked.every(x => new URL(x.url).hostname.endsWith('.liquiditymapper.com')));

  const d = upstream({ 'https://levels.liquiditymapper.com/v1/btc/liquidation-history.json': 403 });
  const refused = await ask(d.up, 'get_levels');
  assert.equal(refused.status, 'membership_refused');

  const broken = new Upstream(async url => { throw new Error(`could not reach ${url}`); }, () => NOW);
  broken.setPass(pass(10));
  const out = await ask(broken, 'get_levels');
  assert.deepEqual([out.isError, out.status], [true, 'unreachable']);
  for (const secret of ['/v1/k/', '/v1/d/', 'v1.', 'https://']) assert.ok(!out.text.includes(secret));
});

const EDGES = [0.5, 1, 2, 5];
const day = (d: string): number => Date.parse(`${d}T00:00:00Z`);
/** A day of everyone's levels: a row every half hour, longs `l` and shorts `s` in each bucket. */
const levelsDay = (d: string, l: number[], s: number[]): unknown => ({ rows: Array.from({ length: 48 }, (_, i) => { const t = day(d) + i * 30 * MINUTE; return [t, t, t, 90_000, 7, 8, l.map(v => v * (i + 1)), s]; }) });

test('the levels at a moment: the snapshot at or before it, dollars by distance', async () => {
  const { up } = upstream({ ...link, [`${LEVELS_LINK}btc/liquidation-history.json`]: { edges: EDGES, first: day('2026-03-25'), last: NOW }, [`${LEVELS_LINK}btc/liquidation-history/2026-11-21.json`]: levelsDay('2026-11-21', [1e6, 2e6, 0, 5e6], [0, 0, 3e6, 0]) });
  const { body } = await ask(up, 'get_levels', { at: '2026-11-21T01:10Z', within_pct: 5 });
  assert.equal(body.snapshot, '2026-11-21T01:00Z');
  assert.deepEqual(body.totalUsdM, { below: 24, above: 3 });
  assert.match(body.below, /forced selling/);
  assert.equal((await ask(up, 'get_levels', { at: '2026-03-01' })).status, 'bad_request');
  assert.equal((await ask(up, 'get_levels', { at: '2026-11-01' })).status, 'bad_request');
  const past = await ask(up, 'get_levels_history', { from: '2026-11-21', to: '2026-11-22', within_pct: 1 });
  assert.equal(past.body.snapshots, 48);
  assert.deepEqual([past.body.overall.below.mostUsdM, past.body.overall.below.mostAt], [144, '2026-11-21T23:30Z']);
});

type Column = Float32Array | Float64Array | BigUint64Array;
/** A file of the chart's older history as the recorder writes it (tests/app-chart-history.test.mts). */
function chartFile(start: number, blocks: { hour: number; names: string[]; columns: Column[] }[]): ArrayBuffer {
  const out: number[] = [], u = (n: number, width: number): void => { for (let i = 0; i < width; i++) out.push(Math.floor(n / 2 ** (8 * i)) % 256); };
  out.push(0x48, 0x4c, 0x4d, 0x58); u(1, 2); u(0, 2); u(start, 8);
  for (const b of blocks) {
    const at = out.length; u(0, 4); u(b.hour, 8); u(b.names.length, 1);
    for (const name of b.names) { u(name.length, 1); for (const c of name) out.push(c.charCodeAt(0)); }
    u(b.columns.length, 1);
    for (const c of b.columns) { const w = c.BYTES_PER_ELEMENT, bytes = new Uint8Array(c.buffer, c.byteOffset, c.byteLength); u(w, 1); u(c.length, 4); for (let k = 0; k < w; k++) for (let j = k; j < bytes.length; j += w) out.push(bytes[j]!); }
    const len = out.length - at - 4; for (let i = 0; i < 4; i++) out[at + i] = Math.floor(len / 256 ** i) % 256;
  }
  return new Uint8Array(out).buffer;
}

test('the older trade history: taker flow added up by kind, and the price', async () => {
  const span = 8 * DAY, at = day('2026-11-21') + 3 * HOUR, start = Math.floor(at / span) * span, all = (1n << 60n) - 1n;
  const file = chartFile(start, [{ hour: at, names: ['binance:BTCUSDT', 'coinbase:BTC-USD'], columns: [new BigUint64Array([all, all]), new Float32Array(120).fill(10), new Float32Array(120).fill(4), new Float32Array(120).fill(90_000)] }]);
  const { up, asked, files } = upstream({ 'https://history.liquiditymapper.com/v1/data/btc/latest.json': { first: day('2026-11-03'), through: NOW - HOUR, sets: { cflow: span }, link: DATA_LINK }, [`${DATA_URL}btc/cflow/${start}.bin`]: file });
  const args = { from: at, to: at + HOUR, timeframe: '1h' };
  const flow = await ask(up, 'get_series', { metric: 'taker_flow', ...args });
  assert.deepEqual(flow.body.rows, [['2026-11-21T03:00Z', 600, 240, 600, 240, 720]]);
  assert.equal(flow.body.recordedUnder90Pct, undefined);
  const price = await ask(up, 'get_series', { metric: 'price', ...args });
  assert.deepEqual(price.body.rows, [['2026-11-21T03:00Z', 90_000, 90_000, 90_000, 90_000]]);
  assert.equal(asked.filter(a => a.auth !== null).length, 1, 'the pass is sent for the list alone');
  assert.equal((await ask(up, 'get_series', { metric: 'price', from: '2026-11-05', to: '2026-12-07' })).status, 'bad_request');
  files['https://history.liquiditymapper.com/v1/data/btc/latest.json'] = 403;
  up.setPass(null); up.setPass(pass(0));
  assert.equal((await ask(up, 'get_series', args)).status, 'membership_refused');
});

// ---- Downloads ------------------------------------------------------------------------------------------------------------------------------------

/** An hour's file of one open-interest reading (tests/history-import.test.mts). */
function oiHour(hour: number, coins: number): ArrayBuffer {
  const venue = 'bybit', rec = new Uint8Array(2 + venue.length + 33), d = new DataView(rec.buffer);
  rec[0] = 10; rec[1] = venue.length; rec.set(new TextEncoder().encode(venue), 2);
  const at = 2 + venue.length;
  d.setBigInt64(at, BigInt(hour), true); d.setBigInt64(at + 8, BigInt(hour + 5_000), true); d.setFloat64(at + 16, coins, true);
  const out = new Uint8Array(20 + rec.length), o = new DataView(out.buffer);
  out.set([0x48, 0x4c, 0x4d, 0x43, 1]); o.setBigInt64(8, BigInt(hour), true); o.setUint32(16, rec.length, true); out.set(rec, 20);
  return out.buffer;
}
const HOURS_URL = 'https://history.liquiditymapper.com/v1/data/eth/hours.json';
const D5 = day('2026-12-05'), D6 = D5 + DAY;
/** Two whole days of ETH's open interest, an hour of the first missing. */
function eth(): Record<string, Served> {
  const hours = Array.from({ length: 60 }, (_, i) => D5 + i * HOUR).filter(t => t !== D5 + 4 * HOUR && t < NOW);
  return { [HOURS_URL]: { hours, link: DATA_LINK }, ...Object.fromEntries(hours.map(t => [`${DATA_URL}eth/oi/${t}.bin`, oiHour(t, (t - D5) / HOUR)])) };
}
async function inFolder(run: (root: string) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lmf-member-'));
  try { await run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
const pause = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 5); });
const finish = async (downloads: Downloads): Promise<Record<string, unknown> & { files: string[] }> => JSON.parse((await downloads.status({ wait_seconds: 20 })).text);

test('a download: a file a day in one folder, what is there not read again, what was not recorded said', async () => {
  await inFolder(async root => {
    const { up, asked } = upstream(eth(), 100), downloads = new Downloads(up, { root, free: () => 1e12, pause });
    await downloads.start({ set: 'oi', coin: 'eth', from: '2026-12-05', to: '2026-12-06' });
    const done = await finish(downloads);
    assert.deepEqual([done.state, done.daysDone, done.files], ['done', 2, ['2026-12-05.csv.gz', '2026-12-06.csv.gz']]);
    assert.deepEqual(done.notRecorded, ['2026-12-05T04:00:00Z']);
    const folder = path.join(root, 'ETH', 'oi'), text = gunzipSync(fs.readFileSync(path.join(folder, '2026-12-06.csv.gz'))).toString('utf8').trim().split('\n');
    assert.equal(text.length, 25);
    assert.deepEqual([text[0]!.split(','), text[1], text[24]], [done.columns, '2026-12-06T00:00:00Z,bybit,24,', '2026-12-06T23:00:00Z,bybit,47,']);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['2026-12-05.csv.gz', '2026-12-06.csv.gz', 'README.txt']);
    assert.ok(asked.filter(a => a.url.endsWith('.bin')).every(a => a.auth === null));
    // Again, and a day that is settled is not read; one written too soon after its day ended would be.
    for (const f of ['2026-12-05.csv.gz', '2026-12-06.csv.gz']) fs.utimesSync(path.join(folder, f), new Date(D6 + DAY + 4 * HOUR), new Date(f.startsWith('2026-12-05') ? D6 + DAY : D6 + DAY + HOUR));
    const before = asked.length;
    await downloads.start({ set: 'oi', coin: 'ETH', from: '2026-12-05', to: '2026-12-06' });
    const again = await finish(downloads);
    assert.deepEqual([again.state, again.alreadyHere], ['done', 1]);
    assert.ok(asked.slice(before).filter(a => a.url.endsWith('.bin')).every(a => Number(/(\d+)\.bin/.exec(a.url)![1]) >= D6));
    assert.deepEqual(JSON.parse((await new Downloads(up, { root }).status({})).text).here, { 'ETH oi': '2 days, 2026-12-05 to 2026-12-06' });
  });
});

test('a download takes the next link when its own runs out, tries a server that fails again, and stops where the tier ended', async () => {
  await inFolder(async root => {
    const files = eth(), NEXT = `/v1/d/${'c'.repeat(43)}/`, { up, asked } = upstream(files, 100), downloads = new Downloads(up, { root, free: () => 1e12, pause });
    const bad = `${DATA_URL}eth/oi/${D6 + 2 * HOUR}.bin`, moved = Object.keys(files).filter(u => u.endsWith('.bin') && Number(/(\d+)\.bin/.exec(u)![1]) > D6 + 3 * HOUR);
    let tries = 0, lists = 0;
    const list = files[HOURS_URL] as object;
    files[bad] = () => ++tries < 3 ? 503 : oiHour(D6 + 2 * HOUR, 26);
    files[HOURS_URL] = () => ++lists === 1 ? list : { ...list, link: NEXT };
    for (const u of moved) { files[u.replace(DATA_LINK, NEXT)] = files[u]; files[u] = 403; }
    for (const t of [0, 1, 2, 3]) files[`${DATA_URL}eth/oi/${D6 + t * HOUR}.bin`.replace(DATA_LINK, NEXT)] = oiHour(D6 + t * HOUR, 24 + t);
    await downloads.start({ set: 'oi', coin: 'ETH', from: '2026-12-06', to: '2026-12-06' });
    assert.equal((await finish(downloads)).state, 'done');
    assert.equal(gunzipSync(fs.readFileSync(path.join(root, 'ETH', 'oi', '2026-12-06.csv.gz'))).toString('utf8').trim().split('\n').length, 25);
    assert.ok(tries >= 1 && asked.filter(a => a.url === HOURS_URL).length >= 2);
    // The membership ends: the list is refused, and the half-written day is not left behind.
    for (const u of Object.keys(files)) if (u.endsWith('.bin')) files[u] = 403;
    lists = 0; files[HOURS_URL] = () => ++lists === 1 ? list : 403;
    await downloads.start({ set: 'oi', coin: 'ETH', from: '2026-12-05', to: '2026-12-05' });
    const ended = await finish(downloads);
    assert.deepEqual([ended.state, ended.status], ['failed', 'inner_circle_required']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'ETH', 'oi')).sort(), ['2026-12-06.csv.gz', 'README.txt']);
    assert.ok(!JSON.stringify(ended).includes('/v1/d/'));
  });
});

test('a download is refused or ended where it must be', async () => {
  await inFolder(async root => {
    const files = eth(), { up } = upstream(files, 100);
    let free = 1e12;
    const downloads = new Downloads(up, { root, free: () => free, pause }), refused = async (args: Record<string, unknown>) => (await answerMember(up, downloads, 'download_data', args)).text;
    assert.match(await refused({ set: 'book', coin: 'ETH' }), /BTC only/);
    assert.match(await refused({ set: 'oi', coin: '../x' }), /coin must be one of/);
    assert.match(await refused({ set: '..', coin: 'ETH' }), /set must be one of/);
    assert.match(await refused({ set: 'oi', coin: 'ETH', from: '2026-11-01', to: '2026-11-02' }), /is held from 2026-12-05 to 2026-12-06/);
    free = FREE_BYTES - 1;
    assert.match(await refused({ set: 'oi', coin: 'ETH' }), /disk_full/);
    assert.deepEqual(fs.readdirSync(path.join(root, 'ETH', 'oi')), []);
    free = 1e12;
    // One at a time; stopped, nothing half written stays.
    let open = (): void => {};
    const gate = new Promise<void>(resolve => { open = resolve; }), held = new Upstream(async (url, init) => { if (url.endsWith('.bin')) await Promise.race([gate, new Promise((_, no) => { init!.signal!.addEventListener('abort', () => no(new Error('aborted'))); })]); return site(files).fetch(url, init); }, () => NOW);
    held.setPass(pass(100));
    const slow = new Downloads(held, { root, free: () => free, pause });
    await slow.start({ set: 'oi', coin: 'ETH' });
    assert.match((await answerMember(held, slow, 'download_data', { set: 'oi', coin: 'ETH' })).text, /a download is running/);
    const cancelled = JSON.parse((await slow.cancel()).text);
    assert.equal(cancelled.state, 'cancelled');
    assert.deepEqual(fs.readdirSync(path.join(root, 'ETH', 'oi')), ['README.txt']);
    open();
  });
});

test('a download taken back while it starts never begins; one cancelled then neither', async () => {
  await inFolder(async root => {
    for (const how of ['disconnect', 'cancel'] as const) {
      let open = (): void => {};
      const files = eth(), gate = new Promise<void>(resolve => { open = resolve; }), up = new Upstream(async (url, init) => { if (url === HOURS_URL) await gate; return site(files).fetch(url, init); }, () => NOW);
      up.setPass(pass(100));
      const downloads = new Downloads(up, { root, free: () => 1e12, pause }), starts = answerMember(up, downloads, 'download_data', { set: 'oi', coin: 'ETH' });
      if (how === 'cancel') assert.equal(JSON.parse((await downloads.cancel()).text).state, 'cancelled'); else { up.setPass(null); downloads.stop(); }
      open();
      assert.equal((await starts).status, 'stopped');
      assert.deepEqual(fs.readdirSync(root), []);
    }
  });
});

test('another pass starts afresh: nothing got with the one before is used', async () => {
  const path1 = 'https://plus.liquiditymapper.com/v1/link', { up, asked } = upstream({ ...link, [`${LEVELS_LINK}btc/x.json`]: { a: 1 } });
  await up.levels('btc/x.json', HOUR); await up.levels('btc/x.json', HOUR);
  assert.equal(asked.length, 2);
  up.setPass(pass(10, 'other'));
  await up.levels('btc/x.json', HOUR);
  assert.deepEqual(asked.slice(2).map(a => a.url), [path1, `${LEVELS_LINK}btc/x.json`]);
});

test('the thread itself starts, answers and stops', async () => {
  await inFolder(async root => {
    process.env.HLM_DOWNLOADS = root;
    const member = new Membership();
    try {
      member.connect(pass(100), Date.now() + HOUR);
      const out = await member.call('get_download', {}, DOWNLOAD_LEVEL);
      assert.deepEqual(JSON.parse(out.text), { state: 'none', folder: root, here: {}, note: 'no download has been started since the recorder itself started' });
    } finally { member.close(); delete process.env.HLM_DOWNLOADS; }
  });
});
