import test from 'node:test';
import assert from 'node:assert/strict';
import { BYBIT_REFUSALS_TO_MOVE, BYBIT_REST, BybitConnector, BybitSpotConnector } from '../src/shared/venues.ts';
import { RECHECK_FIRST_MS, useBinanceRoutes } from '../src/shared/binance-routes.ts';

/** The connector's socket, faked: what it sent, and frames the test delivers. */
class FakeSocket {
  static all: FakeSocket[] = [];
  binaryType = ''; sent: unknown[] = []; closed = false;
  onopen: (() => void) | null = null; onmessage: ((event: { data: unknown }) => void) | null = null; onerror: (() => void) | null = null; onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.all.push(this); }
  send(payload: unknown): void { this.sent.push(typeof payload === 'string' ? JSON.parse(payload) as unknown : payload); }
  close(): void { this.closed = true; }
}
/** A request out: answered (an error status when not `ok`), failed as a plain error, or refused as a browser rejects one with no answer it may read. */
interface Asked { url: string; init: RequestInit | undefined; answer(body: unknown, ok?: boolean, status?: number): void; fail(): void; refuse(): void }

/** Fake socket and fetch for the duration of `run`: each snapshot request waits until the test answers it. */
async function withFakes(run: (net: { asked: Asked[]; sockets: FakeSocket[] }) => Promise<void>): Promise<void> {
  const realSocket = globalThis.WebSocket, realFetch = globalThis.fetch;
  FakeSocket.all = [];
  const asked: Asked[] = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  globalThis.fetch = ((url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    asked.push({ url, init, answer: (body, ok = true, status = ok ? 200 : 503) => resolve({ ok, status, json: async () => body } as Response), fail: () => reject(new Error('network')), refuse: () => reject(new TypeError('Failed to fetch')) });
  })) as typeof fetch;
  try { await run({ asked, sockets: FakeSocket.all }); } finally { globalThis.WebSocket = realSocket; globalThis.fetch = realFetch; FakeSocket.all = []; }
}
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
/** Until the connector asks for its snapshot (half a second after subscribing, or after a pause). */
async function untilAsked(asked: Asked[], n: number, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (asked.length < n && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked.length, n, `snapshot request ${n}`);
}
const delta = (u: number, b: [string, string][] = [], a: [string, string][] = [], symbol = 'BTCUSDT') => ({ data: JSON.stringify({ topic: `orderbook.full.${symbol}`, type: 'delta', ts: Date.now(), data: { s: symbol, u, seq: u * 10, b, a } }) });
const trade = (price = '100', symbol = 'BTCUSDT') => ({ data: JSON.stringify({ topic: `publicTrade.${symbol}`, data: [{ i: String(Math.random()), p: price, v: '1', S: 'Buy', T: Date.now(), seq: 1 }] }) });
const body = (u: number, b: [string, string][] = [['99', '1'], ['98', '2']], a: [string, string][] = [['101', '1'], ['102', '2']], symbol = 'BTCUSDT') => ({ retCode: 0, retMsg: 'OK', result: { s: symbol, u, seq: u * 10, ts: Date.now(), b, a } });
/** A frame of the socket's own book (`orderbook.1000`), read where Bybit's REST refuses the visitor. */
const book1000 = (type: 'snapshot' | 'delta', u: number, b: [string, string][] = [], a: [string, string][] = [], symbol = 'BTCUSDT') => ({ data: JSON.stringify({ topic: `orderbook.1000.${symbol}`, type, ts: Date.now(), data: { s: symbol, u, seq: u * 10, b, a } }) });
/** The topics a socket was asked to subscribe, and to leave, in order. */
const topics = (socket: FakeSocket, op: 'subscribe' | 'unsubscribe'): string[] => socket.sent.flatMap(frame => { const m = frame as { op?: string; args?: string[] }; return m.op === op ? m.args ?? [] : []; });
/** Routes on, as in the page and its worker (the server never turns them on), from nothing learnt; off again after. */
async function withRoutes(run: () => Promise<void>): Promise<void> {
  BYBIT_REST.reset(); useBinanceRoutes(true);
  try { await run(); } finally { useBinanceRoutes(false); BYBIT_REST.reset(); }
}
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

test('Bybit connector: the socket goes live on trades while the book loads; the book is drawn once seeded on its anchor', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    assert.deepEqual(sockets[0]!.sent[0], { op: 'subscribe', args: ['orderbook.full.BTCUSDT', 'publicTrade.BTCUSDT', 'allLiquidation.BTCUSDT', 'tickers.BTCUSDT'] });
    sockets[0]!.onmessage?.(trade());
    assert.equal(c.state, 'live', 'a trade makes the socket live');
    assert.equal(c.valued(Date.now()), null, 'but no book is drawn yet');
    assert.equal(c.bookDetail(), 'loading the full book');
    sockets[0]!.onmessage?.(delta(10, [['99', '5']])); sockets[0]!.onmessage?.(delta(11, [], [['103', '1']]));
    await untilAsked(asked, 1);
    assert.equal(asked[0]!.url, 'https://api.bybit.com/v5/market/full_orderbook?category=linear&symbol=BTCUSDT');
    assert.equal(asked[0]!.init?.credentials, 'omit', 'no credentials are sent');
    asked[0]!.answer(body(10));
    await settle();
    const book = c.valued(Date.now());
    assert.ok(book, 'seeded: drawn');
    assert.equal(c.bookDetail(), null);
    assert.ok(book.epoch && book.epoch > 0, 'the valued book carries its coverage epoch');
    // Delta 11 was applied after the anchor: the ask at 103 is past the snapshot's frontier (102), so it is left out.
    assert.deepEqual([...book.bids.usd].slice(0, 2), [99, 196], 'delta 10 is the anchor: its 99 x5 is not applied twice; the snapshot\'s 99 x1 stands');
    c.stop();
  });
});

test('Bybit connector: a gap withdraws the book and asks for a snapshot on the same socket; three in a minute drop the socket', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(delta(10));
    await untilAsked(asked, 1);
    asked[0]!.answer(body(10)); await settle();
    assert.ok(c.valued(Date.now()));
    sockets[0]!.onmessage?.(delta(12));
    assert.equal(c.valued(Date.now()), null, 'withdrawn at once');
    assert.equal(c.failures, 0); assert.equal(sockets[0]!.closed, false, 'the socket (and its trades) stays');
    assert.match(String(c.bookDetail()), /re-synchronising \(sequence gap 10 -> 12\)/);
    await untilAsked(asked, 2);
    asked[1]!.answer(body(12)); await settle();
    assert.ok(c.valued(Date.now()), 'seeded again on the gap delta');
    sockets[0]!.onmessage?.(delta(14)); await untilAsked(asked, 3); asked[2]!.answer(body(14)); await settle();
    sockets[0]!.onmessage?.(delta(16));
    assert.equal(c.failures, 1, 'the third resynchronisation within a minute drops the socket'); assert.equal(sockets[0]!.closed, true);
    assert.match(c.lastFailure ?? '', /three times in a minute/);
    c.stop();
  });
});

test('Bybit connector: a snapshot that fails or does not anchor is asked for again after a pause; an old connection\'s answer is not taken', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(delta(10));
    await untilAsked(asked, 1);
    asked[0]!.fail(); await settle();
    assert.equal(c.failures, 0, 'a failed snapshot does not drop the socket');
    assert.match(String(c.bookDetail()), /snapshot failed: network/);
    await untilAsked(asked, 2);
    asked[1]!.answer(body(9)); await settle();          // older than the first delta held: not anchored, asked again
    assert.equal(c.valued(Date.now()), null);
    await untilAsked(asked, 3);
    // A new connection meanwhile: the old request's answer is not this connection's book.
    c.stop(); c.start(); sockets[1]!.onopen?.();
    asked[2]!.answer(body(10)); await settle();
    assert.equal(c.valued(Date.now()), null, 'the retired connection\'s answer seeds nothing');
    sockets[1]!.onmessage?.(delta(20));
    await untilAsked(asked, 4);
    asked[3]!.answer(body(20)); await settle();
    assert.ok(c.valued(Date.now()));
    c.stop();
  });
});

test('Bybit connector: run for its trades alone, it subscribes no book and reads no snapshot; spot keeps alive on its ticker', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const linear = new BybitConnector(); linear.bookRead = false;
    linear.start(); sockets[0]!.onopen?.();
    assert.deepEqual(sockets[0]!.sent[0], { op: 'subscribe', args: ['publicTrade.BTCUSDT', 'allLiquidation.BTCUSDT', 'tickers.BTCUSDT'] });
    const spot = new BybitSpotConnector(); spot.bookRead = false;
    spot.start(); sockets[1]!.onopen?.();
    assert.deepEqual(sockets[1]!.sent[0], { op: 'subscribe', args: ['publicTrade.BTCUSDT', 'tickers.BTCUSDT'] });
    sockets[1]!.onmessage?.({ data: JSON.stringify({ topic: 'tickers.BTCUSDT', type: 'snapshot', ts: Date.now(), data: { symbol: 'BTCUSDT', lastPrice: '100' } }) });
    assert.equal(spot.state, 'live', 'its ticker keeps a quiet spot socket live');
    await new Promise(resolve => setTimeout(resolve, 700));
    assert.equal(asked.length, 0, 'no snapshot is read for a book nobody reads');
    linear.stop(); spot.stop();
  });
});

test('Bybit connector: a withdrawn book whose channel went silent is dropped even while trades keep the socket alive', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(delta(10));
    await untilAsked(asked, 1);
    asked[0]!.answer(body(10)); await settle();
    sockets[0]!.onmessage?.(delta(12));                          // a gap: withdrawn, a snapshot wanted
    assert.equal(c.valued(Date.now()), null);
    const t0 = Date.now();
    c.lastUpdate = t0 + 30_500;                                     // trades and the ticker keep coming
    c.check(t0 + 31_000);
    assert.equal(c.failures, 1); assert.match(c.lastFailure ?? '', /book silent 30 s/);
    c.stop();
  });
});

test('Bybit connector: a stream that only repeats old frames is no book channel: dropped after 30 s', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(delta(10));
    await untilAsked(asked, 1);
    asked[0]!.answer(body(10)); await settle();
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) sockets[0]!.onmessage?.(delta(10));   // the same u again and again
    c.lastUpdate = t0 + 30_500;
    c.check(t0 + 31_000);
    assert.equal(c.failures, 1); assert.match(c.lastFailure ?? '', /book silent 30 s/);
    c.stop();
  });
});

test('Bybit connector: a quiet book (heartbeats, no trades) still reads its audit', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const realNow = Date.now; let clock = realNow();
    Date.now = () => clock;
    try {
      const c = new BybitConnector();
      c.start(); sockets[0]!.onopen?.();
      sockets[0]!.onmessage?.(delta(10));
      await untilAsked(asked, 1);
      asked[0]!.answer(body(10)); await settle();
      assert.ok(c.valued(clock));
      clock += 11_000;                                              // past the audit delay; no trade at all
      sockets[0]!.onmessage?.(delta(11));                           // a quiet book's empty delta
      await untilAsked(asked, 2);
      assert.equal(asked[1]!.url, asked[0]!.url, 'the audit asks for the same snapshot');
      asked[1]!.answer(body(11)); await settle();
      assert.ok(c.valued(clock), 'passed: the book stays');
      c.stop();
    } finally { Date.now = realNow; }
  });
});

test('Bybit connector: a refused subscription drops the socket; a book channel that stalls is no longer drawn and is dropped too', async () => {
  await withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({ data: JSON.stringify({ success: false, ret_msg: 'error:handler not found,topic:orderbook.full.BTCUSDT', op: 'subscribe' }) });
    assert.equal(c.failures, 1); assert.match(c.lastFailure ?? '', /subscription refused/);
    c.stop();

    const s = new BybitConnector();
    s.start(); sockets[1]!.onopen?.();
    sockets[1]!.onmessage?.(delta(10));
    await untilAsked(asked, 1);
    assert.equal(asked[0]!.url.includes('BTCUSDT'), true, 'the refused connection never asked for its snapshot (its retry was cancelled with it)');
    asked[0]!.answer(body(10)); await settle();
    assert.ok(s.valued(Date.now()));
    const t0 = Date.now();
    s.lastUpdate = t0 + 10_000;
    s.check(t0 + 10_000); assert.equal(s.state, 'live', 'no book delta for ten seconds (a quiet book gets an empty one every 5 s at most): not yet');
    // Other topics keep the socket fresh, the book takes no delta: past 30 s the book is no longer drawn and the socket is dropped.
    s.lastUpdate = t0 + 30_500;
    assert.equal(s.valued(t0 + 31_000), null, 'a stalled book is not drawn');
    s.check(t0 + 31_000);
    assert.equal(s.failures, 1); assert.match(s.lastFailure ?? '', /book silent 30 s/);
    s.stop();
  });
});

// ---- Where Bybit's REST refuses the visitor (from the United States: CloudFront's 403 without CORS headers, so a page sees a network failure)

test('Bybit connector, where its REST refuses the visitor: three refusals in a row move it to the socket\'s book on the same socket, trades and all', async () => {
  await withRoutes(() => withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(trade()); sockets[0]!.onmessage?.(delta(10));
    await untilAsked(asked, 1); asked[0]!.refuse(); await settle();
    await untilAsked(asked, 2); asked[1]!.answer({}, false, 403); await settle();         // a 403 a page may read counts the same
    assert.deepEqual(topics(sockets[0]!, 'unsubscribe'), [], 'two refusals move nothing');
    await untilAsked(asked, BYBIT_REFUSALS_TO_MOVE, 5_000); asked[2]!.refuse(); await settle();
    assert.deepEqual(sockets[0]!.sent.slice(-2), [{ op: 'unsubscribe', args: ['orderbook.full.BTCUSDT'] }, { op: 'subscribe', args: ['orderbook.1000.BTCUSDT'] }]);
    assert.equal(c.failures, 0); assert.equal(sockets[0]!.closed, false, 'the socket, and its trades, stay');
    assert.equal(c.valued(Date.now()), null); assert.equal(c.bookDetail(), 'loading the full book');
    sockets[0]!.onmessage?.(delta(11));                                        // the full book's frames still in flight: not this book's
    sockets[0]!.onmessage?.(book1000('delta', 99, [['50', '1']]));             // a delta before the snapshot: nothing to apply it to
    sockets[0]!.onmessage?.(book1000('snapshot', 100, [['99', '1'], ['98', '2']], [['101', '1'], ['102', '2']]));
    const book = c.valued(Date.now());
    assert.ok(book, 'drawn from the socket\'s snapshot'); assert.equal(c.bookDetail(), null);
    assert.deepEqual([...book.bids.usd].slice(0, 2), [99, 196]);
    assert.ok(book.epoch && book.epoch > 0, 'with a coverage epoch of its own');
    sockets[0]!.onmessage?.(book1000('delta', 101, [['99', '0'], ['97', '3']]));
    const next = c.valued(Date.now());
    assert.deepEqual([...next!.bids.usd].slice(0, 2), [196, 291], 'a delta that follows by one is applied');
    assert.equal(next!.epoch, book.epoch, 'a delta changes no coverage');
    sockets[0]!.onmessage?.(trade('100')); assert.equal(c.state, 'live');
    await pause(700);
    assert.equal(asked.length, 3, 'no snapshot is asked for any more');
    sockets[0]!.onmessage?.(book1000('delta', 103));
    assert.equal(c.failures, 1, 'a gap drops the socket'); assert.match(c.lastFailure ?? '', /sequence gap 101 -> 103/);
    c.stop();
  }));
});

test('Bybit connector: refusals followed by an answer keep the full book; a visitor Bybit serves never meets the socket\'s book or a recheck', async () => {
  await withRoutes(() => withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    c.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(delta(10));
    await untilAsked(asked, 1); asked[0]!.refuse(); await settle();
    await untilAsked(asked, 2); asked[1]!.refuse(); await settle();
    await untilAsked(asked, 3, 5_000); asked[2]!.answer(body(10)); await settle();
    assert.ok(c.valued(Date.now()), 'seeded on the third ask: the full book');
    assert.equal(BYBIT_REST.refusals, 0, 'an answer starts the count again');
    // The REST has served this visitor: refusals after that are an outage, never a move.
    for (let i = 0; i < BYBIT_REFUSALS_TO_MOVE; i++) BYBIT_REST.refused();
    assert.equal(BYBIT_REST.route.on, 'usual');
    const realNow = Date.now, t0 = realNow();
    Date.now = () => t0 + 2 * RECHECK_FIRST_MS;                               // long past any recheck
    try { sockets[0]!.onmessage?.(delta(11)); sockets[0]!.onmessage?.(trade()); c.check(); } finally { Date.now = realNow; }
    assert.equal(c.failures, 0);
    assert.ok(!asked.some(a => a.url.includes('/v5/market/time')), 'no recheck');
    assert.deepEqual(topics(sockets[0]!, 'unsubscribe'), []);
    assert.deepEqual(topics(sockets[0]!, 'subscribe'), ['orderbook.full.BTCUSDT', 'publicTrade.BTCUSDT', 'allLiquidation.BTCUSDT', 'tickers.BTCUSDT']);
    c.stop();
  }));
});

test('Bybit connector: failures that are no refusal never move it, nor do refusals while routes are off (the server)', async () => {
  // One refused or failed snapshot per connection: the count is the realm's, whatever connection asked.
  const each = async (asked: Asked[], sockets: FakeSocket[], c: BybitConnector, n: number, end: (a: Asked) => void): Promise<void> => {
    for (let i = 0; i < n; i++) {
      c.start(); const socket = sockets.at(-1)!; socket.onopen?.(); socket.onmessage?.(delta(10));
      await untilAsked(asked, i + 1); end(asked[i]!); await settle();
      c.stop();
    }
  };
  await withRoutes(() => withFakes(async ({ asked, sockets }) => {
    const c = new BybitConnector();
    await each(asked, sockets, c, BYBIT_REFUSALS_TO_MOVE + 1, a => a.fail());           // a plain error: no refusal
    assert.equal(BYBIT_REST.route.on, 'usual');
    assert.ok(sockets.every(s => topics(s, 'subscribe')[0] === 'orderbook.full.BTCUSDT'));
    // A request rejected while the socket has delivered nothing yet (a network that is down looks so): not counted either.
    c.start(); sockets.at(-1)!.onopen?.();
    await untilAsked(asked, BYBIT_REFUSALS_TO_MOVE + 2); assert.equal(c.state, 'connecting');
    asked.at(-1)!.refuse(); await settle();
    assert.equal(BYBIT_REST.refusals, 0, 'no live socket, no refusal');
    c.stop();
  }));
  await withFakes(async ({ asked, sockets }) => {
    BYBIT_REST.reset();
    try {
      const c = new BybitConnector();
      await each(asked, sockets, c, BYBIT_REFUSALS_TO_MOVE + 1, a => a.refuse());
      assert.equal(BYBIT_REST.route.on, 'usual', 'routes off: nothing moves');
      assert.ok(sockets.every(s => topics(s, 'subscribe')[0] === 'orderbook.full.BTCUSDT' && topics(s, 'unsubscribe').length === 0), 'the full book, as ever');
    } finally { BYBIT_REST.reset(); }
  });
});

test('Bybit connector: the other market follows the moved route at its next check; a connection opened after the move subscribes the socket\'s book at once', async () => {
  await withRoutes(() => withFakes(async ({ asked, sockets }) => {
    const spot = new BybitSpotConnector();
    spot.start(); sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.(trade());
    await untilAsked(asked, 1);                                                 // spot's snapshot is out
    for (let i = 0; i < BYBIT_REFUSALS_TO_MOVE; i++) BYBIT_REST.refused();      // the perpetual's refusals, meanwhile
    assert.equal(BYBIT_REST.route.on, 'other');
    spot.check();
    assert.deepEqual(sockets[0]!.sent.slice(-2), [{ op: 'unsubscribe', args: ['orderbook.full.BTCUSDT'] }, { op: 'subscribe', args: ['orderbook.1000.BTCUSDT'] }]);
    asked[0]!.refuse(); await settle();                                         // its old request ends: it starts nothing
    assert.equal(spot.bookDetail(), 'loading the full book');
    const perp = new BybitConnector();
    perp.start(); sockets[1]!.onopen?.();
    assert.deepEqual(sockets[1]!.sent[0], { op: 'subscribe', args: ['orderbook.1000.BTCUSDT', 'publicTrade.BTCUSDT', 'allLiquidation.BTCUSDT', 'tickers.BTCUSDT'] });
    sockets[1]!.onmessage?.(book1000('snapshot', 5, [['99', '1']], [['101', '1']]));
    assert.ok(perp.valued(Date.now()));
    const trades = new BybitConnector(); trades.bookRead = false;
    trades.start(); sockets[2]!.onopen?.();
    assert.deepEqual(sockets[2]!.sent[0], { op: 'subscribe', args: ['publicTrade.BTCUSDT', 'allLiquidation.BTCUSDT', 'tickers.BTCUSDT'] }, 'a connector run for its trades subscribes no book either way');
    await pause(700);
    assert.equal(asked.length, 1, 'no snapshot is asked for after the move');
    perp.stop(); perp.start(); sockets[3]!.onopen?.();
    assert.equal(topics(sockets[3]!, 'subscribe')[0], 'orderbook.1000.BTCUSDT', 'a connection that ends and starts again keeps the socket\'s book');
    spot.stop(); perp.stop(); trades.stop();
  }));
});

test('Bybit connector: on the socket\'s book a due recheck asks Bybit\'s clock; a refusal waits twice as long, an answer brings it back to the full book on the same socket', async () => {
  await withRoutes(() => withFakes(async ({ asked, sockets }) => {
    const realNow = Date.now; let clock = realNow();
    Date.now = () => clock;
    try {
      for (let i = 0; i < BYBIT_REFUSALS_TO_MOVE; i++) BYBIT_REST.refused();    // moved at `clock`: the first recheck is due 5 minutes on
      const c = new BybitConnector();
      c.start(); sockets[0]!.onopen?.();
      sockets[0]!.onmessage?.(book1000('snapshot', 5, [['99', '1']], [['101', '1']]));
      const at = (ms: number): void => { clock += ms; sockets[0]!.onmessage?.(trade()); c.check(); };   // later, with the socket fresh
      at(RECHECK_FIRST_MS - 1_000);
      assert.equal(asked.length, 0, 'not due yet');
      at(2_000);
      assert.equal(asked.length, 1); assert.equal(asked[0]!.url, 'https://api.bybit.com/v5/market/time'); assert.equal(asked[0]!.init?.credentials, 'omit');
      c.check(); assert.equal(asked.length, 1, 'one recheck at a time');
      asked[0]!.refuse(); await settle();
      assert.equal(BYBIT_REST.route.on, 'other'); assert.ok(c.valued(clock), 'refused again: the socket\'s book stays');
      at(RECHECK_FIRST_MS + 1_000);
      assert.equal(asked.length, 1, 'the next recheck waits twice as long');
      at(RECHECK_FIRST_MS);
      assert.equal(asked.length, 2);
      asked[1]!.answer({ retCode: 0, retMsg: 'OK', result: { timeSecond: '1' } }); await settle();
      assert.equal(BYBIT_REST.route.on, 'usual');
      assert.deepEqual(sockets[0]!.sent.slice(-2), [{ op: 'unsubscribe', args: ['orderbook.1000.BTCUSDT'] }, { op: 'subscribe', args: ['orderbook.full.BTCUSDT'] }]);
      assert.equal(c.valued(clock), null); assert.equal(c.bookDetail(), 'loading the full book');
      sockets[0]!.onmessage?.(book1000('delta', 6));                            // in flight from the topic it left: not this book's
      assert.equal(c.failures, 0);
      Date.now = realNow;                                                        // the snapshot is asked for by the real timers
      sockets[0]!.onmessage?.(delta(10));
      await untilAsked(asked, 3);
      assert.equal(asked[2]!.url, 'https://api.bybit.com/v5/market/full_orderbook?category=linear&symbol=BTCUSDT');
      asked[2]!.answer(body(10)); await settle();
      assert.ok(c.valued(Date.now()), 'back on the full book');
      c.stop();
    } finally { Date.now = realNow; }
  }));
});
