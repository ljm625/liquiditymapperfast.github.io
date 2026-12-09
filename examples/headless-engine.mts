/**
 * Minimal headless example: run the multi-exchange `Engine` outside a browser with a custom
 * `BookConnector` (deterministic offline mode by default), or pass `--live [seconds]` to read
 * public BTC feeds straight from the exchanges in Node.js >=22.13.
 *
 *   npm run build:tools
 *   node build/tools/examples/headless-engine.mjs
 *   node build/tools/examples/headless-engine.mjs --live 10
 */
import {
  BookConnector,
  COLUMN_MS,
  Engine,
  SAMPLE_MS,
  type BrowserVenue,
  type TradeEvent,
} from '../src/shared/index.ts';

/** Custom connector driven programmatically (e.g. a private venue, simulator, or replay feed). */
class SyntheticBook extends BookConnector {
  readonly id = 'demo';
  readonly name = 'Demo Venue';
  readonly symbol = 'BTCUSDT';
  readonly quote = 'USDT';
  readonly marketType = 'perpetual' as const;

  override start(): void { this.state = 'connecting'; }
  override stop(): void { this.state = 'stopped'; }
  protected url(): string { return 'ws://127.0.0.1:0'; }
  protected open(): void { /* driven directly via pushBook/pushTrade */ }
  onMessage(text: string): void {
    const msg = JSON.parse(text) as { bids: [number, number][]; asks: [number, number][] };
    this.replace(this.bids, msg.bids);
    this.replace(this.asks, msg.asks);
    this.touch();
  }

  pushBook(bids: [number, number][], asks: [number, number][], at: number): void {
    this.onMessage(JSON.stringify({ bids, asks }));
    this.lastUpdate = at;
  }

  pushTrade(trade: Omit<TradeEvent, 'instrumentId'>): void {
    this.emitTrade(trade);
  }
}

function runOffline(): void {
  const base = Math.floor(Date.UTC(2026, 0, 1, 12, 0, 0) / COLUMN_MS) * COLUMN_MS;
  let now = base;
  let connector: SyntheticBook | null = null;

  const venue: BrowserVenue = {
    id: 'demo',
    name: 'Demo Venue',
    kind: 'perp',
    recommended: true,
    listed: true,
    probe: null,
    make: () => {
      connector = new SyntheticBook();
      return { book: connector, feeds: [] };
    },
  };

  const engine = new Engine({
    venues: [venue],
    now: () => now,
    ping: async () => true,
    get: async () => { throw new Error('offline example'); },
  });

  let levelFrames = 0;
  engine.onLevels = books => { if (books.length > 0) levelFrames += 1; };
  engine.select(['demo']);

  // Step once per second across the full minute (TradeCoverage splits spans across gaps > 2.5 s)
  // while updating the synthetic book every SAMPLE_MS (5 s) and injecting two fills of one order.
  for (let sec = 0; sec < COLUMN_MS / 1_000; sec++) {
    now = base + sec * 1_000;
    if ((sec * 1_000) % SAMPLE_MS === 0) {
      const sampleIndex = (sec * 1_000) / SAMPLE_MS;
      connector!.pushBook(
        [[90_000, 1.5 + sampleIndex * 0.2], [89_980, 3.0]],
        [[90_020, 1.2], [90_040, 2.5]],
        now,
      );
    }
    if (sec === 10) {
      connector!.pushTrade({ tradeId: 't1', order: 'ord-1', side: 'buy', price: 90_020, amount: 0.4, notionalUsd: 36_008, t: now });
      connector!.pushTrade({ tradeId: 't2', order: 'ord-1', side: 'buy', price: 90_020, amount: 0.2, notionalUsd: 18_004, t: now });
    }
    engine.step(now);
  }

  // Drain completed market orders at the end of the minute.
  now = base + COLUMN_MS;
  engine.step(now);

  const id = 'demo:BTCUSDT';
  const columns = engine.columns([id], base, base + COLUMN_MS, COLUMN_MS);
  const coverage = engine.coverage([id], 'trades', base, base + COLUMN_MS);
  const prints = engine.prints(base, base + COLUMN_MS);
  const inst = columns.instruments[0];

  console.log(JSON.stringify({
    mode: 'offline',
    instrument: id,
    levelFrames,
    gridStep: inst?.step ?? null,
    samples: inst?.samples ?? [],
    bins: inst?.bins.length ?? 0,
    rebuiltLargeOrders: prints.length,
    coverageSeconds: coverage.instruments[0]?.seconds ?? [],
    coverageHeld: coverage.instruments[0]?.held ?? [],
  }, null, 2));
  engine.stop();
}

async function runLive(seconds: number): Promise<void> {
  const engine = new Engine();
  engine.onLevels = (books, asOf) => {
    const summary = books.map(b => ({
      id: b.instrumentId,
      bids: b.bids.usd.length,
      asks: b.asks.usd.length,
      bestBid: b.bids.hi[0] ?? null,
      bestAsk: b.asks.lo[0] ?? null,
    }));
    console.log(JSON.stringify({ asOf: new Date(asOf).toISOString(), venues: summary.length, sample: summary.slice(0, 3) }));
  };
  engine.select(['binance', 'hyperliquid']);
  engine.start();
  await new Promise(resolve => setTimeout(resolve, Math.max(1, seconds) * 1_000));
  engine.stop();
}

if (process.argv.includes('--live')) {
  const idx = process.argv.indexOf('--live');
  await runLive(Number(process.argv[idx + 1] ?? 10));
} else {
  runOffline();
}
