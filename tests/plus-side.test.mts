import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeElement, FakePage } from './fake-dom.mts';
import { SIDE_VIEWS, sideModel } from '../src/app/plus/demo/side-model.ts';
import { mountSide, sideAgain, SIDE_STEPS } from '../src/app/plus/demo/side.ts';
import { dataBase } from '../src/app/data/access.ts';

test('the sheet\'s made-up ladder: the two groups add up to everyone row by row, on one scale, inside the picture', () => {
  const m = sideModel(174), [all, up, down] = m.groups.map(g => g.rows) as [typeof m.groups[0]['rows'], typeof m.groups[0]['rows'], typeof m.groups[0]['rows']];
  all.forEach((r, i) => assert.equal(r.coins, up[i]!.coins + down[i]!.coins));
  assert.equal(m.row, Math.max(...all.map(r => r.coins)));
  for (const g of m.groups) { assert.deepEqual(g.rows.filter(r => r.marked).map(r => r.up), [true, false]); for (const r of g.rows) assert.ok(r.y0 >= -1e-9 && r.y1 <= 174 + 1e-9 && r.y1 > r.y0); }
});

test('the ladder splits in two and then three, once, and a press ends that; the next time, and with reduced motion, it starts on all three', async () => {
  const page = new FakePage(), done = page.install();
  const columns = (host: FakeElement): number => [...host.querySelectorAll('.pd-side-col')].filter(c => !c.classList.contains('out')).length;
  const key = (host: FakeElement, view: string): FakeElement => host.querySelector(`[data-view="${view}"]`)!;
  const mount = (still: boolean): { host: FakeElement; side: { destroy(): void } } => { const host = new FakeElement('DIV'); page.body.append(host); return { host, side: mountSide(host as never, { still }) }; };
  try {
    sideAgain();
    let { host, side } = mount(true);
    assert.equal(columns(host), 3);
    for (const { view, groups } of SIDE_VIEWS) { key(host, view).click(); assert.equal(columns(host), groups.length); assert.equal(key(host, view).getAttribute('aria-checked'), 'true'); }
    side.destroy(); assert.equal(host.querySelector('.pd-side'), null);
    sideAgain();
    ({ host, side } = mount(false));
    assert.equal(columns(host), 1);
    key(host, 'pnl').click();
    await new Promise(resolve => setTimeout(resolve, SIDE_STEPS[0]![0] + 60));
    assert.equal(columns(host), 2); assert.equal(key(host, 'pnl').getAttribute('aria-checked'), 'true', 'the press stands');
    side.destroy();
    ({ host, side } = mount(false));
    assert.equal(columns(host), 3, 'seen already');
    side.destroy();
  } finally { sideAgain(); done(); }
});

test('the members\' files are read from a stand-in on this computer only by a page served from it, so a link cannot send the pass elsewhere', () => {
  const search = '?history=http://127.0.0.1:8791/v1';
  assert.equal(dataBase('BTC', { search, hostname: 'liquiditymapper.com' }), '');
  assert.equal(dataBase('BTC', { search, hostname: '127.0.0.1' }), 'http://127.0.0.1:8791/v1/data/btc');
  assert.equal(dataBase('BTC', { search: '', hostname: 'liquiditymapper.com' }), 'https://history.liquiditymapper.com/v1/data/btc');
  assert.equal(dataBase('BTC', { search: '', hostname: '127.0.0.1' }), 'https://history.liquiditymapper.com/v1/data/btc');
});
