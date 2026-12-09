import test from 'node:test';
import assert from 'node:assert/strict';
import { DEPTH_DEFAULT, LENS_KINDS, LENS_MAX, LIQ_DEFAULT, MAX_BANDS, PRESET_BANDS, SOURCE_PRESETS, bandEditText, bandText, bandsOf, cleanBands, parseBands, presetMenu, presetReadable, readDepthSettings, watchedBand, type DepthPreset } from '../src/app/depth-settings.ts';

test('the default is five doubling bands from ±0.31 % to ±5 %, drawn in full on a linear scale with the table', () => {
  const s = readDepthSettings(undefined);
  assert.deepEqual(s, DEPTH_DEFAULT);
  assert.deepEqual(readDepthSettings(undefined, 'book'), DEPTH_DEFAULT);
  assert.deepEqual(bandsOf(s).map(bandText), ['0.31', '0.63', '1.25', '2.5', '5']);
  assert.deepEqual(PRESET_BANDS.near.map(bandText), ['0.13', '0.25', '0.5', '1', '2']);
  assert.deepEqual(PRESET_BANDS.wide.map(bandText), ['1.25', '2.5', '5', '10', '20']);
  for (const preset of SOURCE_PRESETS.book) if (preset !== 'custom') {
    const bands = PRESET_BANDS[preset];
    for (let i = 1; i < bands.length; i++) assert.ok(Math.abs(bands[i]! / bands[i - 1]! - 2) < 1e-12, `${preset}: each band doubles the last`);
  }
  assert.equal(watchedBand(s), 4, 'nothing brought forward: the widest is watched');
});

test('the liquidation levels open on Standard, Karl\'s ±1, 5, 10, 15, 20, 25 %, and every preset of theirs has six bands within the history\'s ±25 %', () => {
  const s = readDepthSettings(undefined, 'liq');
  assert.deepEqual(s, LIQ_DEFAULT);
  assert.equal(s.preset, 'standard');
  assert.deepEqual(bandsOf(s).map(bandText), ['1', '5', '10', '15', '20', '25']);
  assert.deepEqual(s.custom, [...PRESET_BANDS.standard], 'Custom starts from the bands drawn');
  assert.equal(watchedBand(s), 5, 'the sixth band, ±25 %, is the widest');
  assert.deepEqual(PRESET_BANDS.narrow.map(bandText), ['1', '1.5', '2', '3', '4', '5']);
  assert.deepEqual(PRESET_BANDS.medium.map(bandText), ['1', '2', '3', '5', '7.5', '10']);
  assert.deepEqual(PRESET_BANDS.log.map(bandText), ['1.25', '2.5', '5', '10', '20', '25']);
  for (const preset of SOURCE_PRESETS.liq) if (preset !== 'custom') {
    const bands = PRESET_BANDS[preset];
    assert.equal(bands.length, MAX_BANDS, `${preset} uses all six bands`);
    assert.deepEqual(cleanBands([...bands]), [...bands], `${preset}: ascending, without repeats, within the limits`);
    assert.ok(bands[bands.length - 1]! <= 0.25 + 1e-12, `${preset} stays within the recorded ±25 %`);
    assert.equal(SOURCE_PRESETS.book.includes(preset), false, `${preset} is not the order book's`);
  }
  assert.equal(readDepthSettings({ preset: 'standard', focus: 5 }, 'liq').focus, 5, 'the sixth band can be brought forward');
});

test('each source reads its own presets: a returning visitor\'s Wide stays Wide on the levels, and a preset of the levels is no preset of the order book', () => {
  // Every save since 2026-11-05 wrote the levels' bands down, Wide unless another was picked: read as it is (no revision of the defaults).
  const kept = readDepthSettings({ preset: 'wide', focus: 4, custom: [0.01, 0.025, 0.05, 0.1, 0.2] }, 'liq');
  assert.deepEqual([kept.preset, kept.focus, kept.custom], ['wide', 4, [0.01, 0.025, 0.05, 0.1, 0.2]]);
  for (const legacy of ['near', 'balanced', 'wide'] as const) assert.equal(readDepthSettings({ preset: legacy }, 'liq').preset, legacy);
  for (const own of ['narrow', 'medium', 'standard', 'log', 'custom'] as const) assert.equal(readDepthSettings({ preset: own }, 'liq').preset, own);
  assert.equal(readDepthSettings({ preset: 'huge' }, 'liq').preset, 'standard', 'one it does not know: the levels\' default');
  // The order book never offered the levels' presets: one in its save (a layout written by hand) reads as the book's default, and so does the focus.
  for (const liq of ['narrow', 'medium', 'standard', 'log'] as const) {
    const read = readDepthSettings({ preset: liq, focus: 5 }, 'book');
    assert.deepEqual([read.preset, read.focus], ['balanced', null], liq);
  }
  assert.equal(presetReadable('book', 'wide'), true);
  assert.equal(presetReadable('book', 'log'), false);
  assert.equal(presetReadable('liq', 'wide'), true);
  assert.equal(presetReadable('liq', 'nope'), false);
});

test('each source\'s Bands menu: its own presets by reach, then Custom; a levels preset from before 2026-12-03 listed by reach while it is chosen', () => {
  assert.deepEqual(presetMenu('book', 'balanced'), ['near', 'balanced', 'wide', 'custom']);
  assert.deepEqual(presetMenu('book', 'custom'), ['near', 'balanced', 'wide', 'custom']);
  assert.deepEqual(presetMenu('book', 'standard'), ['near', 'balanced', 'wide', 'custom'], 'never a levels preset in the book\'s menu');
  assert.deepEqual(presetMenu('liq', 'standard'), ['narrow', 'medium', 'standard', 'log', 'custom']);
  assert.deepEqual(presetMenu('liq', 'custom'), ['narrow', 'medium', 'standard', 'log', 'custom']);
  assert.deepEqual(presetMenu('liq', 'wide'), ['narrow', 'medium', 'wide', 'standard', 'log', 'custom'], 'Wide (±20 %) after Medium (±10 %)');
  assert.deepEqual(presetMenu('liq', 'balanced'), ['narrow', 'balanced', 'medium', 'standard', 'log', 'custom'], 'Balanced (±5 %) after Narrow (±5 %)');
  assert.deepEqual(presetMenu('liq', 'near'), ['near', 'narrow', 'medium', 'standard', 'log', 'custom']);
  const reach = (p: DepthPreset): number => p === 'custom' ? Infinity : PRESET_BANDS[p][PRESET_BANDS[p].length - 1]!;
  for (const source of ['book', 'liq'] as const) for (const current of [...SOURCE_PRESETS[source], 'near', 'balanced', 'wide'] as const) {
    const menu = presetMenu(source, current);
    for (let i = 1; i < menu.length; i++) assert.ok(reach(menu[i]!) >= reach(menu[i - 1]!), `${source} ${current}: by reach, ${menu.join(', ')}`);
  }
});

test('a save or a layout from anywhere: every field checked, anything else its default', () => {
  // A save's or a layout's own Units (the pane's choice before the page had one, issue 9) is read no more: the page's units decide.
  assert.deepEqual(readDepthSettings({ preset: 'wide', scale: 'detail', units: 'coin', table: false, focus: 2, custom: [0.001, 0.01] }),
    { preset: 'wide', scale: 'detail', table: false, focus: 2, custom: [0.001, 0.01], lens: true, lensKind: 'log', lensStrength: 0.1 });
  assert.equal('units' in readDepthSettings({ units: 'coin' }), false, 'no units of its own');
  assert.equal('units' in DEPTH_DEFAULT, false);
  const bad = readDepthSettings({ preset: 'huge', scale: 'log', units: 'eur', table: 'yes', focus: 1.5, custom: [0.01, 0.005] });
  assert.deepEqual(bad, DEPTH_DEFAULT, 'nothing it does not know survives');
  assert.equal(readDepthSettings({ preset: 'custom', custom: [0.01, 0.02], focus: 2 }).focus, null, 'a band past the list is not brought forward');
  assert.equal(readDepthSettings({ preset: 'custom', custom: [0.01, 0.02], focus: 1 }).focus, 1);
  assert.deepEqual(bandsOf(readDepthSettings({ preset: 'custom', custom: [0.01, 0.02] })), [0.01, 0.02]);
  assert.equal(watchedBand(readDepthSettings({ focus: 1 })), 1);
});

test('bands are 0.05 % to 50 %, ascending without repeats, one to six', () => {
  assert.deepEqual(cleanBands([0.0005, 0.5]), [0.0005, 0.5]);
  for (const bad of [[], [0.0004], [0.51], [0.01, 0.01], [0.02, 0.01], [NaN], ['0.01'], Array.from({ length: MAX_BANDS + 1 }, (_, i) => (i + 1) / 100), 'x'] as unknown[])
    assert.equal(cleanBands(bad), null, JSON.stringify(bad));
});

test('typed bands: percentages in any order and separator, a % allowed; a reason when they cannot be used', () => {
  assert.deepEqual(parseBands('0.25, 0.5 1;2  5%'), { bands: [0.0025, 0.005, 0.01, 0.02, 0.05] });
  assert.deepEqual(parseBands('5, 1, 0.5'), { bands: [0.005, 0.01, 0.05] }, 'sorted');
  assert.deepEqual(parseBands('  '), { error: 'empty' });
  assert.deepEqual(parseBands('1, two'), { error: 'number' });
  assert.deepEqual(parseBands('-1'), { error: 'number' });
  assert.deepEqual(parseBands('0.01'), { error: 'range' }, '0.01 % is under the floor');
  assert.deepEqual(parseBands('60'), { error: 'range' });
  assert.deepEqual(parseBands('1 2 3 4 5 6 7'), { error: 'count' });
  assert.deepEqual(parseBands('1, 1.0'), { error: 'repeat' });
  for (const bands of [...Object.values(PRESET_BANDS), [0.00125, 0.00126], [0.003125, 0.00625], [0.0005, 0.5]]) {
    const typed = parseBands(bands.map(bandEditText).join(', '));
    assert.ok('bands' in typed && typed.bands.length === bands.length && typed.bands.every((r, i) => Math.abs(r - bands[i]!) < 1e-12), `the editor's text reads back exactly: ${bands.map(bandEditText).join(', ')}`);
  }
  assert.deepEqual(PRESET_BANDS.balanced.map(bandEditText), ['0.3125', '0.625', '1.25', '2.5', '5']);
  assert.notDeepEqual(PRESET_BANDS.balanced.map(bandText), PRESET_BANDS.balanced.map(bandEditText), 'the label rounds, the editor does not');
});

test('the lens: on by default with the Log curve at 0.1 (an older save, without it, reads as on); a kind or strength it does not know is the default', () => {
  assert.equal(DEPTH_DEFAULT.lens, true);
  assert.equal(DEPTH_DEFAULT.lensKind, 'log');
  assert.equal(DEPTH_DEFAULT.lensStrength, 0.1);
  const old = readDepthSettings({ preset: 'wide', table: true });
  assert.equal(old.lens, true, 'a save from before the lens has it on');
  const set = readDepthSettings({ lens: false, lensKind: 'width', lensStrength: 1.5 });
  assert.deepEqual([set.lens, set.lensKind, set.lensStrength], [false, 'width', 1.5]);
  for (const k of LENS_KINDS) assert.equal(readDepthSettings({ lensKind: k }).lensKind, k);
  const bad = readDepthSettings({ lens: 'yes', lensKind: 'fisheye', lensStrength: LENS_MAX + 0.5 });
  assert.deepEqual([bad.lens, bad.lensKind, bad.lensStrength], [true, 'log', 0.1]);
  assert.equal(readDepthSettings({ lensStrength: -0.1 }).lensStrength, 0.1);
  assert.equal(readDepthSettings({ lensStrength: Number.NaN }).lensStrength, 0.1);
  assert.equal(readDepthSettings({ lens: false }, 'book', { ...DEPTH_DEFAULT, lens: true }).lens, false);
  assert.equal(readDepthSettings({}, 'liq', { ...LIQ_DEFAULT, lens: false }).lens, false, 'a fallback of its own');
});
