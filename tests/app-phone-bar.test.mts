import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/** The stylesheet's rules as [selector, body], comments left out (media blocks looked into). */
function rules(file: string): [string, string][] {
  const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1]!.trim(), m[2]!] as [string, string]);
}

// The bar's own rule gives every button 12 px of padding each side. A key's `padding: 0` in a selector weaker than that one lost to it, and in a
// 36 px key a 20 px drawing stood 5 px right of the middle (measured on the page, 2026-12-07; the owner's phone).
test('a phone\'s icon keys have no padding, in a selector the bar\'s own rule for buttons does not outweigh', () => {
  const all = rules('src/app/mobile.css');
  assert.ok(all.some(([s, b]) => s === 'html[data-bar="compact"] .toolbar :is(button, select)' && /padding: 0 12px/.test(b)), 'the rule they must outweigh');
  for (const key of ['more-btn', 'flip-btn', 'tape-view-btn', 'bar-collapse']) {
    const own = all.filter(([s, b]) => new RegExp(`\\.${key}(:not\\(\\[hidden\\]\\))?$`).test(s) && /padding: 0;/.test(b));
    assert.ok(own.length > 0, `${key} has no padding`);
    for (const [s] of own) assert.match(s, /^html\[data-bar="compact"\] \.toolbar \./, `${key}: as specific as the bar's rule, and after it`);
  }
  // Every rule that sizes one of them weighs more than the rule above it, or a narrower phone's width would be ignored.
  for (const [s, b] of all) if (/\.(more|flip)-btn/.test(s) && /\bwidth:/.test(b) && !s.includes('::')) assert.match(s, /\.toolbar /, s);
});

// Chrome says once, early, that the page can be installed (0.6 s after the load, the page's code there at 1.4 s: the button never showed).
test('the page catches Chrome\'s word that it can be installed before its own code arrives, and the Install button takes it', () => {
  const html = fs.readFileSync('src/app/index.html', 'utf8');
  const early = html.search(/<script>addEventListener\('beforeinstallprompt', function \(e\) \{ e\.preventDefault\(\); window\.__lmfInstall = e; \}\); addEventListener\('appinstalled', function \(\) \{ window\.__lmfInstall = null; \}\);<\/script>/);
  assert.ok(early > 0 && early < html.indexOf('</head>'), 'in the head, not deferred');
  assert.match(fs.readFileSync('src/app/install.ts', 'utf8'), /pending = \(window as Window & \{ __lmfInstall\?: InstallEvent \}\)\.__lmfInstall \?\? null;/);
});
