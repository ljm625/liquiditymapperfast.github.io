// Normal local development entrypoint: use public exchange feeds and keep
// paid HyperTracker access disabled unless the caller opts in separately.
import { NODE_TOO_OLD, loadsSqlite } from '../src/server/node-support.mts';

// Said in words before the server's first import of node:sqlite, which an older Node refuses with ERR_UNKNOWN_BUILTIN_MODULE.
if (!loadsSqlite(process.versions.node)) { console.error(NODE_TOO_OLD(process.version)); process.exit(1); }
process.env.ENABLE_LIVE_FEEDS = 'true';
process.env.CANDLE_INTERVAL ??= '1m';
// Keep provider-backed UI available without an account or paid requests.
process.env.HYPERTRACKER_MODE ??= 'mock';
await import('../src/server/main.mjs');
