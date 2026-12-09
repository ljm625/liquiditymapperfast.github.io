/**
 * Encode and decode internal v2 binary frames (`levels`, `columns`, `tape`) via `src/shared/wire.ts`
 * using pure `Uint8Array` (no Node `Buffer` required). Pass `--live [port]` to read live frames
 * from a running local server on `ws://127.0.0.1:<port>/api/v2/ws`.
 *
 *   npm run build:tools
 *   node build/tools/examples/wire-roundtrip.mjs
 *   node build/tools/examples/wire-roundtrip.mjs --live 8787
 */
import {
  COLUMN_MS,
  decodeColumns,
  decodeLevels,
  decodeTape,
  encodeColumns,
  encodeLevels,
  encodeTape,
  frameType,
  packTape,
  type Column,
  type ValuedBook,
} from '../src/shared/index.ts';

function runOffline(): void {
  const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);
  const book: ValuedBook = {
    instrumentId: 'binance:BTCUSDT',
    venue: 'binance',
    timestamp: t0,
    coarse: false,
    bids: { lo: Float64Array.of(90_000, 89_980), hi: Float64Array.of(90_000, 89_980), usd: Float64Array.of(250_000, 410_000) },
    asks: { lo: Float64Array.of(90_020, 90_040), hi: Float64Array.of(90_020, 90_040), usd: Float64Array.of(180_000, 320_000) },
    step: 20,
    epoch: 1,
  };
  const levelsBytes = encodeLevels([book], t0);
  const levels = decodeLevels(levelsBytes);

  const col: Column = {
    t: t0,
    n: 12,
    bins: Int32Array.of(4499, 4500, 4501),
    bid: Float32Array.of(410_000, 250_000, 0),
    ask: Float32Array.of(0, 0, 180_000),
  };
  const colBytes = encodeColumns([{ instrumentId: book.instrumentId, step: 20, columns: [col] }], t0, t0 + COLUMN_MS, COLUMN_MS);
  const cols = decodeColumns(colBytes);

  const batch = packTape([
    { instrumentId: book.instrumentId, tradeId: 'ord-1', side: 'buy', price: 90_020, usd: 54_012, lo: 90_020, hi: 90_020, t: t0 + 500, fills: 2 },
  ], 1);
  const tapeBytes = encodeTape(batch);
  const tape = decodeTape(tapeBytes);

  console.log(JSON.stringify({
    mode: 'offline',
    levels: { type: frameType(levelsBytes), bytes: levelsBytes.byteLength, books: levels.books.length, bestBidUsd: levels.books[0]!.bids.usd[0] },
    columns: { type: frameType(colBytes), bytes: colBytes.byteLength, bins: cols.instruments[0]!.bins.length },
    tape: { type: frameType(tapeBytes), bytes: tapeBytes.byteLength, orders: tape?.usd.length ?? 0, signedUsd: tape?.usd[0] ?? null },
  }, null, 2));
}

async function runLive(port: number, timeoutMs = 15_000): Promise<void> {
  const url = `ws://127.0.0.1:${port}/api/v2/ws`;
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  let seen = 0;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for 3 levels frames from ${url} (saw ${seen})`)), timeoutMs);
    socket.onerror = () => finish(new Error(`Could not connect to ${url}`));
    socket.onclose = event => finish(new Error(`Socket closed after ${seen} levels frame(s) (code ${event.code})`));
    socket.onmessage = event => {
      if (!(event.data instanceof ArrayBuffer)) return;
      try {
        const kind = frameType(event.data);
        if (kind === 'levels') {
          const frame = decodeLevels(event.data);
          console.log(JSON.stringify({ type: kind, asOf: new Date(frame.asOf).toISOString(), books: frame.books.length }));
          if (++seen >= 3) finish();
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };
  });
}

if (process.argv.includes('--live')) {
  const idx = process.argv.indexOf('--live');
  await runLive(Number(process.argv[idx + 1] ?? 8787));
} else {
  runOffline();
}
