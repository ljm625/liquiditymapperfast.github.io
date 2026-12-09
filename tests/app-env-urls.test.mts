import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build as viteBuild } from 'vite';
import { isAllowedServiceUrl, isLoopbackHost, resolveConfiguredUrl, resolveLoopbackUrl } from '../src/app/env-url.ts';
import { DEFAULT_HISTORY_BASE, HISTORY_BASE, historyUrl } from '../src/app/history-url.ts';
import { DEFAULT_LIQ_LEVELS_URL, LIQ_LEVELS_URL, liqLevelsUrl, plusUrls } from '../src/app/liq-url.ts';
import { historyUrls } from '../src/app/liq-history.ts';
import { PLUS_API, plusApi } from '../src/app/plus/config.ts';
import { resolveDepthSource } from '../src/app/depth-setup.ts';

const FALLBACK = 'https://default.example/v1';

test('resolveConfiguredUrl keeps fallback when unset and disables on empty or off', () => {
  assert.equal(resolveConfiguredUrl(undefined, FALLBACK), FALLBACK);
  assert.equal(resolveConfiguredUrl('', FALLBACK), '');
  assert.equal(resolveConfiguredUrl('   ', FALLBACK), '');
  assert.equal(resolveConfiguredUrl('off', FALLBACK), '');
  assert.equal(resolveConfiguredUrl('OFF', FALLBACK), '');
});

test('resolveConfiguredUrl accepts https and loopback http (including IPv6 [::1]), strips trailing slashes when asked', () => {
  assert.equal(resolveConfiguredUrl('https://history.example/v1///', FALLBACK, { stripTrailingSlash: true }), 'https://history.example/v1');
  assert.equal(resolveConfiguredUrl('https://levels.example/v1/btc/liquidations.json/', FALLBACK, { stripTrailingSlash: true }), 'https://levels.example/v1/btc/liquidations.json');
  assert.equal(resolveConfiguredUrl('http://127.0.0.1:8791/v1/', FALLBACK, { stripTrailingSlash: true }), 'http://127.0.0.1:8791/v1');
  assert.equal(resolveConfiguredUrl('http://localhost:8790/v1/btc/liquidations.json', FALLBACK), 'http://localhost:8790/v1/btc/liquidations.json');
  assert.equal(resolveConfiguredUrl('http://[::1]:8791/v1/', FALLBACK, { stripTrailingSlash: true }), 'http://[::1]:8791/v1');
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('example.com'), false);
});

test('resolveConfiguredUrl rejects unsafe, remote http, credential-bearing, bare ?/# delimiters, and malformed inputs', () => {
  for (const bad of [
    'http://remote.example/v1',
    'javascript:alert(1)',
    'data:text/plain,hi',
    'https://user:pass@remote.example/v1',
    'https://user@remote.example/v1',
    'https://remote.example/v1?',
    'https://remote.example/v1#',
    'https://remote.example/v1?x=1',
    'https://remote.example/v1#frag',
    'http://127.0.0.1:8791/v1?',
    'http://[::1]:8791/v1#',
    'not a url',
    123,
    null,
  ]) {
    assert.equal(resolveConfiguredUrl(bad, FALLBACK), '', `expected empty for ${String(bad)}`);
  }
  assert.equal(isAllowedServiceUrl(new URL('https://ok.example/path')), true);
  assert.equal(isAllowedServiceUrl(new URL('http://[::1]:8790/path')), true);
  assert.equal(isAllowedServiceUrl(new URL('http://evil.example/path')), false);
});

test('runtime loopback query overrides share strict validation across history, levels, and plus', () => {
  assert.equal(HISTORY_BASE, DEFAULT_HISTORY_BASE);
  assert.equal(LIQ_LEVELS_URL, DEFAULT_LIQ_LEVELS_URL);

  assert.equal(historyUrl('BTC', '?history=https://evil.example/v1'), `${DEFAULT_HISTORY_BASE}/btc`);
  assert.equal(historyUrl('BTC', '?history=http://127.0.0.1:8791/v1///'), 'http://127.0.0.1:8791/v1/btc');
  assert.equal(historyUrl('BTC', '?history=http://[::1]:8791/v1/'), 'http://[::1]:8791/v1/btc');
  assert.equal(historyUrl('BTC', '?history=http://user:pw@127.0.0.1:8791/v1'), `${DEFAULT_HISTORY_BASE}/btc`);
  assert.equal(historyUrl('BTC', '?history=http://127.0.0.1:8791/v1?q=1'), `${DEFAULT_HISTORY_BASE}/btc`);
  assert.equal(historyUrl('BTC', '?history=http://127.0.0.1:8791/v1?'), `${DEFAULT_HISTORY_BASE}/btc`);
  assert.equal(historyUrl('BTC', '?history=http://127.0.0.1:8791/v1#'), `${DEFAULT_HISTORY_BASE}/btc`);
  assert.equal(historyUrl('BTC', '?history=off'), '');

  assert.equal(liqLevelsUrl('?levels=https://evil.example/v1/btc/liquidations.json', 'localhost'), DEFAULT_LIQ_LEVELS_URL);
  assert.equal(liqLevelsUrl('?levels=http://localhost:8790/v1/btc/liquidations.json///', 'localhost'), 'http://localhost:8790/v1/btc/liquidations.json');
  assert.equal(liqLevelsUrl('?levels=http://[::1]:8790/v1/btc/liquidations.json', 'localhost'), 'http://[::1]:8790/v1/btc/liquidations.json');
  assert.equal(liqLevelsUrl('?levels=http://user@localhost:8790/v1/btc/liquidations.json', 'localhost'), DEFAULT_LIQ_LEVELS_URL);
  assert.equal(liqLevelsUrl('?levels=http://localhost:8790/v1/btc/liquidations.json?', 'localhost'), DEFAULT_LIQ_LEVELS_URL);
  assert.equal(liqLevelsUrl('?levels=http://localhost:8790/v1/btc/liquidations.json#frag', 'localhost'), DEFAULT_LIQ_LEVELS_URL);

  assert.equal(plusApi('?plus=http://localhost:8799/v1///', 'localhost'), 'http://localhost:8799/v1');
  assert.equal(plusApi('?plus=http://[::1]:8799/v1/', 'localhost'), 'http://[::1]:8799/v1');
  assert.equal(plusApi('?plus=http://user:pw@localhost:8799/v1', 'localhost'), PLUS_API);
  assert.equal(plusApi('?plus=http://localhost:8799/v1?', 'localhost'), PLUS_API);
  assert.equal(plusApi('?plus=http://localhost:8799/v1#', 'localhost'), PLUS_API);

  assert.equal(resolveLoopbackUrl('http://127.0.0.1:8790/v1?x=1'), null);
  assert.equal(plusUrls('https://levels.example/v1/btc/liquidations.json/')?.triggers, 'https://levels.example/v1/plus/btc/triggers.json');
  assert.equal(historyUrls('https://levels.example/v1/btc/liquidations.json/')?.index, 'https://levels.example/v1/btc/liquidation-history.json');
});

test('resolveDepthSource falls back to book when the levels service is disabled', () => {
  assert.equal(resolveDepthSource('liq', DEFAULT_LIQ_LEVELS_URL), 'liq');
  assert.equal(resolveDepthSource('book', DEFAULT_LIQ_LEVELS_URL), 'book');
  assert.equal(resolveDepthSource('liq', ''), 'book');
  assert.equal(resolveDepthSource('book', ''), 'book');
});

test('Vite build statically substitutes VITE_HISTORY_BASE and VITE_LIQ_LEVELS_URL', async () => {
  const root = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-vite-env-'));
  const entry = path.join(tmpDir, 'entry.ts');
  const h = JSON.stringify(path.join(root, 'src', 'app', 'history-url.ts'));
  const l = JSON.stringify(path.join(root, 'src', 'app', 'liq-url.ts'));
  fs.writeFileSync(entry, `export { HISTORY_BASE } from ${h}; export { LIQ_LEVELS_URL } from ${l};\n`);
  const cases: { name: string; env: Record<string, string | undefined>; wantHistory: string; wantLevels: string }[] = [
    { name: 'default', env: { VITE_HISTORY_BASE: undefined, VITE_LIQ_LEVELS_URL: undefined }, wantHistory: DEFAULT_HISTORY_BASE, wantLevels: DEFAULT_LIQ_LEVELS_URL },
    { name: 'off', env: { VITE_HISTORY_BASE: 'off', VITE_LIQ_LEVELS_URL: 'off' }, wantHistory: '', wantLevels: '' },
    {
      name: 'custom',
      env: { VITE_HISTORY_BASE: 'https://hist.example/v1/', VITE_LIQ_LEVELS_URL: 'https://lv.example/v1/btc/liquidations.json/' },
      wantHistory: 'https://hist.example/v1',
      wantLevels: 'https://lv.example/v1/btc/liquidations.json',
    },
    { name: 'bare-delim', env: { VITE_HISTORY_BASE: 'https://hist.example/v1?', VITE_LIQ_LEVELS_URL: 'https://lv.example/v1/btc/liquidations.json#' }, wantHistory: '', wantLevels: '' },
  ];
  try {
    for (const c of cases) {
      const prevH = process.env.VITE_HISTORY_BASE;
      const prevL = process.env.VITE_LIQ_LEVELS_URL;
      if (c.env.VITE_HISTORY_BASE === undefined) delete process.env.VITE_HISTORY_BASE; else process.env.VITE_HISTORY_BASE = c.env.VITE_HISTORY_BASE;
      if (c.env.VITE_LIQ_LEVELS_URL === undefined) delete process.env.VITE_LIQ_LEVELS_URL; else process.env.VITE_LIQ_LEVELS_URL = c.env.VITE_LIQ_LEVELS_URL;
      try {
        const result = await viteBuild({
          configFile: false,
          root: tmpDir,
          envDir: tmpDir,
          logLevel: 'silent',
          build: {
            write: false,
            minify: false,
            lib: { entry, formats: ['es'] },
          },
        });
        const bundle = Array.isArray(result) ? result[0]! : result;
        assert.ok('output' in bundle);
        const chunk = bundle.output.find(o => o.type === 'chunk');
        assert.ok(chunk && chunk.type === 'chunk');
        const dataUrl = `data:text/javascript;base64,${Buffer.from(chunk.code, 'utf8').toString('base64')}`;
        const mod = await import(dataUrl) as { HISTORY_BASE: string; LIQ_LEVELS_URL: string };
        assert.equal(mod.HISTORY_BASE, c.wantHistory, `${c.name}: HISTORY_BASE`);
        assert.equal(mod.LIQ_LEVELS_URL, c.wantLevels, `${c.name}: LIQ_LEVELS_URL`);
      } finally {
        if (prevH === undefined) delete process.env.VITE_HISTORY_BASE; else process.env.VITE_HISTORY_BASE = prevH;
        if (prevL === undefined) delete process.env.VITE_LIQ_LEVELS_URL; else process.env.VITE_LIQ_LEVELS_URL = prevL;
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
