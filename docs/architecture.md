# Architecture

LiquidityMapperFast ships as a static web app with an optional local Node.js recorder, built from four small modules under the MIT
licence so other tools can reuse the core pieces without pulling in the full page. The three TypeScript runtime modules have zero npm
or Node runtime dependencies; the optional Rust/WASM kernel crate uses `wasm-bindgen` to export flat typed-array functions.

## Layers

| Layer | Entry point | Runtime | What it does |
| --- | --- | --- | --- |
| **Data plane** | `src/shared/index.ts` | Browser, Web Worker, Node `>=22.13` | `BookConnector`, `Engine` (deterministic `step(now)` loop), exchange connectors (`venues.ts`, `bybit-full-book.ts`), `ValuedBook` valuation and touch splitting, distance merging (`mergeByDistance`), minute depth/footprint/flow/absorption recorders with pluggable `*Store` interfaces, fill-to-order rebuilding (`OrderBuilder`), trade coverage and gap recovery, and internal v2 binary framing (`wire.ts`). Zero npm/Node dependencies and no imports outside `src/shared/`. |
| **Compute kernels** | `crates/hlm-kernels/` (`src/app/wasm/`) | Rust (`rlib`) + WebAssembly (`cdylib`) | Stateless pure functions over flat typed arrays (`spread_levels`, `raster_columns`, `blur_rows`, `merge_by_distance`). JavaScript owns all state, validation and I/O; `src/shared/merge.ts` runs the exact same merge in JavaScript when WASM is not installed. |
| **Heatmap renderer** | `src/app/heatmap/index.ts` | Browser canvas | `heatRenderer(canvas)` draws an interleaved `[bid, ask]` `Float32Array` grid (row 0 = lowest price) over viewport `Bounds`, using WebGL2 (`HeatGL`) or a matching 2D-canvas fallback (`HeatCanvas`), plus pure colour ramps (`ramp.ts`), contrast windows (`window.ts`) and coin-unit scaling (`coins.ts`). Free of app state, theme chrome and i18n. |
| **Script interpreter** | `src/app/script/lang/index.ts` | Browser, Web Worker, Node | Clean-room, zero-`eval` indicator VM: prototype-less objects, per-step and allocation budgets, constant-time rolling windows up to 100,000 bars, and incremental live-bar evaluation (`createRunner`). `reference.ts` stays outside the execution barrel because it formats human-readable docs. |

Pure chart arithmetic (`src/app/tpo/model.ts`, `src/app/vwap/vwap.ts`, `src/app/keylevels/levels.ts`, `src/app/range/oi-summary.ts`, etc.)
and `src/app/source.ts` depend on plain data shapes in `src/app/types.ts` and `src/app/footprint/types.ts` rather than the page's store
or canvas panes. `tests/layer-boundaries.test.mts` enforces these import boundaries on every `npm test`.

### Library build

`npm run build:lib` (`tsconfig.lib.json`) compiles the three TypeScript entry points with `.d.ts` declaration files into `build/lib/`
(the root package stays `"private": true`).

## App chrome and local server

- **`src/app/`** (outside the modules above) is the opinionated single-page workbench: layout, docking, phone/tablet sheets, themes,
  twelve language packs (`src/app/i18n/`), built-in Guide (`src/app/guide/`), screenshot annotator (`src/app/screenshot/`), drawing
  tools, alerts, WebMCP page tools (`src/app/agent/`), and the optional Plus client UI (`src/app/plus/`).
  - `src/app/panes/heat-pane.ts` is the main chart host; as overlays change, keep pure calculation separate from pane drawing (following
    the measure registration pattern in `src/app/measures/measure.ts`) and keep `HeatRenderer` free of pane state.
- **`src/server/v2/`** wraps the `src/shared/` recorders in `node:sqlite` stores and serves `/api/v2/*` HTTP routes plus `/api/v2/ws`
  binary frames (`src/shared/wire.ts`, wrapped as zero-copy `Buffer`s in `src/server/v2/wire.mts`).
  - **Local programmatic access:** `src/server/request-guard.mts` blocks foreign browser `Origin` headers and unexpected `Host` values
    to protect localhost against cross-site browser requests. Non-browser local clients (`curl`, scripts, bots) omit `Origin` and can
    query `/api/v2/*` and `/api/v2/ws` directly while the local server is running.
  - **Binary wire status:** the `u32`-length-prefixed JSON header + 8-byte-aligned typed-array payload format in `src/shared/wire.ts`
    is an **internal, unversioned** protocol co-shipped by the server and page. Decoders validate frame structure, part kinds, offset
    alignment, buffer bounds, disjoint part ranges, tracker section indices, strictly increasing finite timestamps, side lengths and
    column-count sums at ingress while keeping zero-copy typed-array views for aligned `ArrayBuffer` inputs (`SharedArrayBuffer` is
    rejected with `TypeError`; callers must keep zero-copy buffers immutable while decoded views are read).
- **Legacy v1 server stack (`src/adapters/`, `src/core/`, `src/domain/`, and the non-`v2` files in `src/server/`):** retained for
  older server-only venue adapters and valuation helpers (`src/server/v2/levels.mts` reads `src/core/book-valuation.mts`; legacy
  retained-budget helpers remain wired into `src/server/http.mts` and `src/server/history.mts`). When a v1 venue needs real work, port
  it to a `BookConnector` in `src/shared/`—following `src/server/v2/full-depth.mts`—so both the browser page and the local server share
  one implementation.

## Examples

Compile tools/examples once with `npm run build:tools` (they are strictly typechecked by `npm run typecheck`):

```bash
node build/tools/examples/headless-engine.mjs          # offline custom BookConnector + Engine
node build/tools/examples/headless-engine.mjs --live 8 # live BTC feeds in Node (no browser)
node build/tools/examples/wire-roundtrip.mjs           # encode/decode v2 binary frames
node build/tools/examples/wire-roundtrip.mjs --live    # attach to ws://127.0.0.1:8787/api/v2/ws
node build/tools/examples/script-eval.mjs              # run a sandboxed indicator script
```

To use the standalone heatmap renderer in a browser app, import `heatRenderer`, `buildLut` and `colourWindow` from
`src/app/heatmap/index.ts`, create `const renderer = heatRenderer(canvas)`, mount/read `renderer.canvas` (the 2D fallback can replace
the supplied canvas if a WebGL2 context had already claimed it), size it with `renderer.resize(w, h, dpr)`, install a colour ramp with
`renderer.setLut(buildLut(dark))` before drawing in `'size'` mode, upload a flat `Float32Array` of `w * h * 2` `[bid, ask]` values
covering `bounds`, and call `draw(view, style)`.

## Self-hosting service URLs

Forks and self-hosted static builds can override or disable the optional remote services at **build time** without editing source files:

- `VITE_HISTORY_BASE`: base `https://` URL of a compatible history service (e.g. `https://history.example/v1`), or `off` / empty string
  to disable remote history and run strictly from live exchange feeds.
- `VITE_LIQ_LEVELS_URL`: `https://` URL of a compatible liquidation-levels JSON endpoint, or `off` / empty string to hide the layer
  (including the Depth pane's `Levels` source, resolving saved `Levels` layouts to `Order book`). Custom non-default origins are always
  read unauthenticated so a first-party Plus pass is never sent to another host.

Malformed, non-HTTPS (outside `localhost`, `127.0.0.1`, or `[::1]`), query/fragment-bearing (including bare `?` or `#`), or
credential-bearing values resolve to empty (`''`) rather than silently falling back to the default hosted service. Runtime query-string
overrides (`?history=`, `?levels=`, `?plus=`) stay **strictly loopback-only** on every build to prevent spoofed chart links and
cross-origin credential leaks (a loopback `?levels=` target only receives a Plus pass when paired with a loopback `?plus=` issuer). See
[deployment.md](deployment.md) for hosting details and the [terms](https://liquiditymapper.com/terms/#data-credit) for attribution when
consuming data from `liquiditymapper.com`.
