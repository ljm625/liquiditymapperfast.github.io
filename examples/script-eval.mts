/**
 * Evaluate an indicator script outside the browser using the clean-room, zero-`eval`,
 * step-budgeted interpreter (`src/app/script/lang/index.ts`).
 *
 *   npm run build:tools
 *   node build/tools/examples/script-eval.mjs
 */
import { analyze, createRunner, newestOf, runScript, type BarInputs } from '../src/app/script/lang/index.ts';

const source = `
len = option(default = 3, type = number, label = "EMA length", min = 1, max = 50)
delta = nz(vbuy) - nz(vsell)
cvd = nz(cvd[1]) + delta
line(ema($price.close, len), title = "EMA")
histogram(delta, title = "Delta")
line(cvd, title = "CVD")
`;

const analysis = analyze(source);

const base = Date.UTC(2026, 0, 1, 12, 0, 0);
const tf = 60_000;
const n = 5;
const closes = [90_000, 90_050, 90_030, 90_120, 90_180];
const inputs: BarInputs = {
  tf,
  time: Float64Array.from({ length: n }, (_, i) => base + i * tf),
  open: Float64Array.from(closes, c => c - 15),
  high: Float64Array.from(closes, c => c + 25),
  low: Float64Array.from(closes, c => c - 25),
  close: Float64Array.from(closes),
  volume: Float64Array.of(12, 18, 9, 24, 30),
  sources: {
    '': {
      vbuy: Float64Array.of(600_000, 950_000, 320_000, 1_400_000, 1_800_000),
      vsell: Float64Array.of(480_000, 670_000, 490_000, 760_000, 900_000),
      lbuy: new Float64Array(n).fill(NaN),
      lsell: new Float64Array(n).fill(NaN),
      recorded: new Float64Array(n).fill(1),
      markets: 2,
    },
  },
  forming: true,
};

const full = runScript('demo', source, { len: 3 }, inputs);
if (!full.ok) throw new Error(`Run failed: ${full.error.code}`);

// Incremental runner keeps state across closed candles and re-runs only the forming bar.
const runner = createRunner('demo', source, { len: 3 });
runner.run(inputs);
const updated: BarInputs = {
  ...inputs,
  high: Float64Array.of(90_025, 90_075, 90_055, 90_145, 90_250),
  close: Float64Array.of(90_000, 90_050, 90_030, 90_120, 90_250),
};
const live = runner.run(updated);
if (!live.ok) throw new Error(`Live update failed: ${live.error.code}`);

console.log(JSON.stringify({
  options: analysis.declared.map(d => ({ name: d.name, default: d.value })),
  plots: full.plots.map(p => ({ title: p.title, kind: p.kind, last: newestOf(p)[0] })),
  updatedEmaLast: newestOf(live.plots[0]!)[0],
  warnings: analysis.warnings,
}, null, 2));
