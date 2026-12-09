import test from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_CHARS, MAX_BARS, MIN_ORDER_USD, mcpInstructions, mcpTools, type McpData } from '../src/server/v2/mcp-tools.mts';
import type { FlowMinutesSeries } from '../src/shared/flow.ts';
import type { Liquidation } from '../src/shared/liquidations.ts';
import type { Print } from '../src/shared/prints.ts';
import type { ValuedBook } from '../src/shared/levels.ts';
import { aggregateCandles, aggregateOi, type Candle, type CandleRow, type OiBar, type OiRow } from '../src/shared/series.ts';

const MIN = 60_000, HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 12, 0, 30);

/** A recording of the test's own: per market, a buy and a sell (USD) every minute of the last two days. */
function fakeData(fixture: { flowPerMinute?: Record<string, [number, number]>; liqRows?: Liquidation[]; printRows?: Print[]; bookRows?: ValuedBook[] } = {}): McpData {
  const markets = [
    { id: 'binance:BTCUSDT', kind: 'perp' as const, live: true },
    { id: 'binance:BTCUSDT:spot', kind: 'spot' as const, live: true },
    { id: 'binancespot:BTCUSDT', kind: 'spot' as const, live: true },   // the same trades over a second feed: counted once
    { id: 'bybit:BTCUSDT', kind: 'perp' as const, live: false },
    { id: 'coinbase:BTC-USD:spot', kind: 'spot' as const, live: true },
  ];
  const perMinute = fixture.flowPerMinute ?? { 'binance:BTCUSDT': [3, 1], 'binance:BTCUSDT:spot': [2, 1], 'binancespot:BTCUSDT': [2, 1], 'bybit:BTCUSDT': [1, 2], 'coinbase:BTC-USD:spot': [0, 0] };
  const candle = (t: number, tfMs: number): Candle => [t, 90_000 + t / HOUR % 10, 90_100, 89_900, 90_050 + (t >= NOW - HOUR ? 50 : 0), tfMs / MIN, 1];
  const candles = (_id: string, tfMs: number, from: number, to: number): Candle[] => { const out: Candle[] = []; for (let t = Math.ceil(from / tfMs) * tfMs; t < to && t <= NOW; t += tfMs) out.push(candle(t, tfMs)); return out; };
  const oiBars = (id: string, tfMs: number, from: number, to: number): OiBar[] => { const out: OiBar[] = []; const base = id === 'bybit:BTCUSDT' ? 50_000 : 100_000; for (let t = Math.ceil(from / tfMs) * tfMs; t < to && t <= NOW; t += tfMs) { const v = base + (t - (NOW - 48 * HOUR)) / MIN; out.push([t, v, v, v, v]); } return out; };
  return {
    now: () => NOW,
    coin: 'BTC',
    keepMs: 7 * 24 * HOUR,
    markets: () => markets,
    recordedMinutes: (id, from, to) => id === 'bybit:BTCUSDT' ? (to - from) / MIN / 2 : (to - from) / MIN,
    firstMinute: id => id === 'bybit:BTCUSDT' ? NOW - 3 * HOUR : NOW - 2 * 24 * HOUR,
    candleMarkets: () => ['binance:BTCUSDT'],
    candles,
    candlesPaced: async (id, tfMs, from, to) => candles(id, tfMs, from, to),
    oiMarkets: () => ['binance:BTCUSDT', 'bybit:BTCUSDT'],
    oiBars,
    oiBarsPaced: async (id, tfMs, from, to) => oiBars(id, tfMs, from, to),
    flowMinutes: (ids, from, to) => {
      const t0 = Math.floor(Math.max(from, NOW - 48 * HOUR) / MIN) * MIN, n = Math.max(0, Math.ceil((Math.min(to, NOW) - t0) / MIN));
      const instruments: FlowMinutesSeries[] = ids.map(id => {
        const [b, s] = perMinute[id] ?? [0, 0];
        return { id, t0, buy: new Float32Array(n).fill(b), sell: new Float32Array(n).fill(s), px: new Float32Array(n), lo: new Float32Array(n), hi: new Float32Array(n) };
      });
      return { from, to, instruments };
    },
    liquidations: async (from, to, minUsd, limit) => (fixture.liqRows ?? []).filter(l => l.t >= from && l.t < to && l.usd >= minUsd).sort((a, b) => b.usd - a.usd).slice(0, limit).sort((a, b) => a.t - b.t),
    prints: async (from, to, minUsd, limit) => (fixture.printRows ?? []).filter(p => p.t >= from && p.t < to && p.usd >= minUsd).sort((a, b) => b.usd - a.usd).slice(0, limit).sort((a, b) => a.t - b.t),
    books: () => fixture.bookRows ?? [],
  };
}
const run = async (data: McpData, name: string, args: Record<string, unknown> = {}) => {
  const tool = mcpTools(data).find(t => t.name === name)!;
  const out = await tool.run(args);
  return { ...out, body: JSON.parse(out.text) };
};
const liq = (t: number, side: 'long' | 'short', usd: number, id = 'bybit:BTCUSDT'): Liquidation => ({ t, id, side, price: 90_000, usd, reported: 90_000, kind: 'fill' });
const side = (lo: number[], usd: number[]) => ({ lo: Float64Array.from(lo), hi: Float64Array.from(lo.map(p => p + 10)), usd: Float64Array.from(usd) });

test('coverage: each market, since when, live or not, and how much of the day and week it recorded', async () => {
  const { body, isError } = await run(fakeData(), 'get_coverage');
  assert.equal(isError, undefined);
  assert.equal(body.coin, 'BTC');
  assert.equal(body.keeps, '7 days');
  const bybit = body.markets.find((m: { id: string }) => m.id === 'bybit:BTCUSDT');
  assert.deepEqual({ live: bybit.live, recorded24h: bybit.recorded24h, since: bybit.since }, { live: false, recorded24h: 0.5, since: '2026-12-04T09:00Z' });
  assert.equal(body.recordingSince, '2026-12-02T12:00Z');
  assert.deepEqual(body.openInterest, ['binance:BTCUSDT', 'bybit:BTCUSDT']);
  assert.equal(body.liquidationsFrom.bybit, 'all');
  assert.match(body.liquidationsFrom.binance, /one per market a second/);
});

test('the snapshot adds up taker flow one spot and one perpetual per exchange: Binance spot over two feeds counts once', async () => {
  const { body } = await run(fakeData(), 'get_market_snapshot');
  const flow = body.takerFlowUsd;
  assert.deepEqual(flow.markets.sort(), ['binance:BTCUSDT', 'binance:BTCUSDT:spot', 'bybit:BTCUSDT'], 'coinbase traded nothing; binancespot is the same market');
  // An hour of minutes: spot +1 a minute (Binance only), perps +2 (Binance) -1 (Bybit).
  assert.equal(flow.last1h.spotDelta, 60);
  assert.equal(flow.last1h.perpDelta, 60);
  assert.equal(flow.last1h.delta, 120);
  assert.equal(flow.last1h.bought, 60 * (2 + 3 + 1));
  assert.equal(flow.last5m.delta, 10);
});

test('the snapshot gives open interest per market with its own change, never a total across venues', async () => {
  const { body } = await run(fakeData(), 'get_market_snapshot');
  assert.equal(body.openInterestCoins.length, 2);
  const binance = body.openInterestCoins.find((o: { market: string }) => o.market === 'binance:BTCUSDT');
  // The reading an hour ago is the last one at or before then (the close of the minute that ended by then): 61 of the fake's minutes back.
  assert.equal(binance.change1h, 61);
  assert.equal(binance.change24h, 1_441);
  assert.equal(body.openInterestTotal, undefined);
  assert.equal(body.price.market, 'binance:BTCUSDT');
  assert.ok(Number.isFinite(body.price.change1hPct));
});

test('the snapshot sums liquidations by the side closed, and says partial when the store held more than it read', async () => {
  const rows = [liq(NOW - 10 * MIN, 'long', 1_000_000), liq(NOW - 20 * MIN, 'short', 250_000), liq(NOW - 5 * HOUR, 'long', 40_000)];
  const { body } = await run(fakeData({ liqRows: rows }), 'get_market_snapshot');
  assert.deepEqual({ longs: body.liquidations.last1h.longsClosedUsd, shorts: body.liquidations.last1h.shortsClosedUsd, n: body.liquidations.last1h.count }, { longs: 1_000_000, shorts: 250_000, n: 2 });
  assert.equal(body.liquidations.last24h.count, 3);
  assert.equal(body.liquidations.last1h.largest.usd, 1_000_000);
  assert.equal(body.liquidations.last1h.partial, undefined);
  const many = Array.from({ length: 5_000 }, (_, i) => liq(NOW - (i + 1) * 500, 'long', 200));
  assert.match((await run(fakeData({ liqRows: many }), 'get_market_snapshot')).body.liquidations.last1h.partial, /largest 5000/);
});

test('the snapshot measures each book from its own touch, the books added up', async () => {
  const book = (venue: string, bid: number): ValuedBook => ({ instrumentId: `${venue}:BTC`, venue, timestamp: NOW, coarse: false,
    bids: side([bid - 10, bid - 400, bid - 1_500], [100, 200, 400]), asks: side([bid + 10, bid + 400, bid + 1_500], [10, 20, 40]) });
  // Two books a few hundred dollars apart, each measured from its own mid: both count their near levels.
  const { body } = await run(fakeData({ bookRows: [book('a', 90_000), book('b', 90_300)] }), 'get_market_snapshot');
  assert.equal(body.book.books, 2);
  const half = body.book.withinPct.find((b: { pct: number }) => b.pct === 0.5), two = body.book.withinPct.find((b: { pct: number }) => b.pct === 2);
  assert.deepEqual([half.bidsUsd, half.asksUsd], [600, 60]);
  assert.deepEqual([two.bidsUsd, two.asksUsd], [1_400, 140]);
});

test('series: taker flow per bar with a running delta, and the bars recorded for less than 90 % listed', async () => {
  const { body } = await run(fakeData(), 'get_series', { metric: 'taker_flow', timeframe: '1h', hours: 6 });
  assert.equal(body.rows.length, 7, 'six hours and the hour under way');
  const [time, spotBought, spotSold, perpBought, perpSold] = body.rows[1];
  assert.equal(typeof time, 'string');
  assert.deepEqual([spotBought, spotSold, perpBought, perpSold], [120, 60, 240, 180]);
  assert.equal(body.rows[2][5] - body.rows[1][5], 120, 'the running delta grows by each bar\'s delta');
  // Bybit, one of three counted markets, recorded half its minutes: every bar is at 5/6.
  assert.equal(body.recordedUnder90Pct[0][1], 0.83);
});

test('series: open interest per market, prices, liquidations, and the newest bars of a long window', async () => {
  const oi = (await run(fakeData(), 'get_series', { metric: 'open_interest', timeframe: '4h', hours: 24 })).body;
  assert.deepEqual(oi.columns, ['time', 'binance:BTCUSDT', 'bybit:BTCUSDT']);
  assert.match(oi.unit, /not added across venues/);
  const price = (await run(fakeData(), 'get_series', { metric: 'price', timeframe: '15m', hours: 2 })).body;
  assert.equal(price.market, 'binance:BTCUSDT');
  assert.equal(price.rows[0].length, 6);
  const liqs = (await run(fakeData({ liqRows: [liq(NOW - 90 * MIN, 'short', 7_000)] }), 'get_series', { metric: 'liquidations', timeframe: '1h', hours: 3 })).body;
  assert.deepEqual(liqs.rows.map((r: number[]) => r[2]).filter((x: number) => x > 0), [7_000]);
  const long = (await run(fakeData(), 'get_series', { metric: 'price', timeframe: '1m', hours: 48 })).body;
  assert.ok(long.rows.length <= MAX_BARS);
  assert.match(long.note ?? '', /newest 200 bars|older rows left out/);
  assert.equal((await run(fakeData(), 'get_series', { metric: 'price', market: 'nowhere:X' })).isError, true);
});

test('every answer stays within the size an AI is given, older rows dropped and counted', async () => {
  for (const tf of ['1m', '5m', '15m']) {
    const out = await run(fakeData(), 'get_series', { metric: 'taker_flow', timeframe: tf, hours: 168 });
    assert.ok(out.text.length <= ANSWER_CHARS, `${tf}: ${out.text.length}`);
    if (out.body.droppedOldest) assert.ok(out.body.droppedOldest > 0);
  }
});

test('events: the largest first or in time order, a floor for large orders, the window held to what is kept', async () => {
  const rows = [liq(NOW - 3 * HOUR, 'long', 900_000), liq(NOW - 2 * HOUR, 'short', 2_000_000), liq(NOW - HOUR, 'long', 60_000)];
  const bySize = (await run(fakeData({ liqRows: rows }), 'find_events', { kind: 'liquidations' })).body;
  assert.deepEqual(bySize.events.map((e: { usd: number }) => e.usd), [2_000_000, 900_000, 60_000]);
  assert.equal(bySize.events[0].side, 'shorts closed');
  const byTime = (await run(fakeData({ liqRows: rows }), 'find_events', { kind: 'liquidations', sort: 'time', limit: 2 })).body;
  assert.deepEqual(byTime.events.map((e: { usd: number }) => e.usd), [900_000, 2_000_000]);
  assert.match(byTime.note, /largest 2/);
  const orders: Print[] = [{ t: NOW - HOUR, id: 'binance:BTCUSDT', side: 'buy', price: 90_000, usd: 3_000_000 }];
  assert.equal((await run(fakeData({ printRows: orders }), 'find_events', { kind: 'large_orders' })).body.events[0].side, 'bought');
  assert.equal((await run(fakeData(), 'find_events', { kind: 'large_orders', min_usd: MIN_ORDER_USD - 1 })).isError, true);
  for (const args of [{ hours: 0 }, { hours: 500 }, { from: '2026-12-04T13:00Z', to: '2026-12-04T12:00Z' }, { from: 'yesterday-ish' }, { limit: 51 }, { sort: 'random' }]) {
    assert.equal((await run(fakeData(), 'find_events', args)).isError, true, JSON.stringify(args));
  }
  // A window older than what is kept is cut to it, and still answered.
  assert.equal((await run(fakeData(), 'find_events', { from: '2026-11-01T00:00Z' })).isError, undefined);
});

test('the snapshot reads only the minutes it needs, and answers as a read of the whole day did', async () => {
  const t0 = Date.UTC(2026, 11, 4, 11, 57, 10);
  let now = t0, historyFrom = -Infinity;
  const first = Math.floor((t0 - 30 * HOUR) / MIN) * MIN, end = t0 + 3 * HOUR;
  // Minute candles whose price wanders, so each hour's open, high and low depend on exactly the minutes it holds.
  const minutes: CandleRow[] = [];
  for (let t = first; t < end; t += MIN) {
    const p = Math.round(90_000 + 400 * Math.sin(t / 7_200_000) + 37 * Math.sin(t / 420_000));
    minutes.push({ start: t, open: p, high: p + 20 + (t / MIN) % 7, low: p - 15 - (t / MIN) % 5, close: p + 3, volume: 1 });
  }
  // Open interest: one market read every minute, one every 20 minutes, one whose readings stopped three hours before the first call.
  const readings: Record<string, OiRow[]> = { dense: [], sparse: [], stopped: [] };
  for (let t = first; t < end; t += MIN) {
    const v = 100_000 + Math.round(900 * Math.sin(t / 5_000_000)) + (t / MIN) % 13;
    readings.dense!.push({ observationTimestamp: t + 17_000, base: v });
    if ((t / MIN) % 20 === 0) readings.sparse!.push({ observationTimestamp: t + 5_000, base: v / 2 });
    if (t < t0 - 3 * HOUR) readings.stopped!.push({ observationTimestamp: t + 30_000, base: v * 2 });
  }
  const read = { candles: 0, dense: 0 };
  const data: McpData = {
    ...fakeData(),
    now: () => now,
    oiMarkets: () => Object.keys(readings),
    candles: (_id, tfMs, from, to) => {
      const rows = minutes.filter(m => m.start >= from && m.start < to && m.start <= now && m.start >= historyFrom);
      read.candles += rows.length;
      return aggregateCandles(rows, tfMs);
    },
    oiBars: (id, tfMs, from, to) => {
      const rows = readings[id]!.filter(r => { const t = Number(r.observationTimestamp); return t >= from && t < to && t <= now; });
      if (id === 'dense') read.dense += rows.length;
      return aggregateOi(rows, tfMs);
    },
  };
  // The old answer: the day read whole, at every call.
  const sig = (x: number) => Number(x.toPrecision(7)), pct = (x: number) => Number(x.toFixed(2)), coins = (x: number) => Number(x.toFixed(Math.abs(x) >= 1_000 ? 1 : 3));
  const oracle = () => {
    const minute = Math.floor(now / MIN) * MIN;
    const bars = data.candles('x', HOUR, minute - 25 * HOUR, now + MIN), close = bars[bars.length - 1]![4];
    const open1h = data.candles('x', MIN, now - HOUR, now + MIN)[0]?.[1] ?? null, open24h = bars.find(b => b[0] + HOUR > now - 24 * HOUR)?.[1] ?? null;
    const day = bars.filter(b => b[0] + HOUR > now - 24 * HOUR);
    const price = { market: 'binance:BTCUSDT', last: sig(close), change1hPct: open1h ? pct((close / open1h - 1) * 100) : null, change24hPct: open24h ? pct((close / open24h - 1) * 100) : null,
      high24h: sig(Math.max(...day.map(b => b[2]))), low24h: sig(Math.min(...day.map(b => b[3]))) };
    const oi = Object.keys(readings).flatMap(id => {
      const oiBars = data.oiBars(id, MIN, now - 25 * HOUR, now + MIN), last = oiBars[oiBars.length - 1];
      if (!last) return [];
      const before = (back: number): number | null => { let value: number | null = null; for (const b of oiBars) { if (b[0] + MIN <= now - back) value = b[4]; else break; } return value; };
      const h1 = before(HOUR), h24 = before(24 * HOUR);
      return [{ market: id, now: coins(last[4]), change1h: h1 === null ? null : coins(last[4] - h1), change24h: h24 === null ? null : coins(last[4] - h24), asOf: `${new Date(last[0]).toISOString().slice(0, 16)}Z` }];
    });
    return { price, oi };
  };
  const tools = mcpTools(data), snapshot = tools.find(t => t.name === 'get_market_snapshot')!;
  const ask = async () => { read.candles = 0; read.dense = 0; return JSON.parse((await snapshot.run({})).text); };
  // Across an hour turning (12:00) and its hours settling (12:02), and on through the next hour.
  for (const dt of [0, 50_000, 3 * MIN, 4 * MIN + 1_000, 5 * MIN, 62 * MIN, 64 * MIN, 65 * MIN, 66 * MIN + 30_000, 2 * HOUR + 3 * MIN]) {
    now = t0 + dt;
    const want = oracle(), body = await ask();
    assert.deepEqual(body.price, want.price, `price at +${dt / 1000} s`);
    assert.deepEqual(body.openInterestCoins, want.oi, `open interest at +${dt / 1000} s`);
    // The first call reads the day; later ones the minutes since the hours held (and an hour that settled), with the last hour's opening
    // minutes: at most 63 + 60, never the day's 1,500. The market read every minute: three times a quarter of an hour.
    if (dt === 0) assert.ok(read.candles > 1_000, `${read.candles} minute candles read at the first call`);
    else assert.ok(read.candles <= 123, `${read.candles} minute candles read at +${dt / 1000} s`);
    assert.ok(read.dense <= 3 * 16, `${read.dense} open-interest minutes of one market read at +${dt / 1000} s`);
  }
  // A start before the history is in: the hours held come short, and are read again a minute later (the same hours are held throughout).
  const started = mcpTools(data).find(t => t.name === 'get_market_snapshot')!;
  const askStarted = async () => JSON.parse((await started.run({})).text);
  historyFrom = now - 40 * MIN;
  await askStarted();
  historyFrom = -Infinity;
  now += 30_000;
  assert.notDeepEqual((await askStarted()).price, oracle().price, 'within the minute, the short day is still the one held');
  now += 31_000;
  assert.deepEqual((await askStarted()).price, oracle().price, 'the day read again once its history is in');
});

test('the instructions say what the data is and how far to trust it', async () => {
  const text = mcpInstructions({ coin: 'BTC', keepMs: 7 * 24 * HOUR });
  for (const words of ['local recorder', 'get_coverage first', 'never added across venues', 'UTC']) assert.ok(text.includes(words), words);
});
