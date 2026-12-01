import type { Hub } from '../hub.ts';
import type { Store } from '../store.ts';
import { PALETTES, rgb, type Palette, paletteOf } from '../theme.ts';
import { t } from '../i18n.ts';
import { helpButton } from '../help.ts';
import { el } from '../dom.ts';
import { replaying } from '../replay/clock.ts';
import { price as fmtPrice } from '../format.ts';
import { amount, inCoins } from '../units.ts';
import { currentCoin, switchCoin } from '../coin.ts';
import { BTC } from '../../shared/coins.ts';
import { niceStep } from '../view.ts';
import { measureInfoBox, paintInfoBox } from '../infobox.ts';
import { binsIn, dollarPriceOf, levelsInCoins, liqProfile, partsSaid, standingBelow, standingSaid, TAKE_DASH, type LiqLevels, type LiqProfile, type LiqSet, type LiqStanding } from '../liq-levels.ts';
import { curveOf, groupName, groupTitle, heldBack, kindName, kindTitle, liveAsk, narrowView, plusOn, takesBeside, viewKey, type LiqPair, type LiqView } from '../liq-view.ts';
import { liqNote, liqRatioWords, liqWhy, narrowFor, narrowNote, ordersAbsent, sideTitle, snapshotGap, splitName } from '../liq-words.ts';
import { LADDER_GAP, LADDER_STRIP_W, ladderColumns, ladderColumnsFit, stripAlpha } from '../liq-split.ts';
import { probeBoxLines, probeColumnsLines, probeWrap, type ProbeFacts } from '../liq-box.ts';
import { groupStep, keptSplitNote, lastOnTip } from '../levels-control.ts';
import { traderSplit, type LiqSplit } from '../liq-url.ts';
import { chipState, paidCell, paidChip, phoneColumns, phoneSplit, pressWhat, pressWho, WHAT_CHIPS, WHO_CELLS, type ChipPress, type WhatChip, type WhoCell } from '../liq-chips.ts';
import { togglePlus } from '../plus/panel.ts';
import { PLUS_NAME } from '../plus/name.ts';
import { pixelRatio, sharpens } from '../pixel-ratio.ts';

/** How far either side of the price the ladder reaches: the chips under the summary. */
const RANGES = [0.01, 0.025, 0.05, 0.1] as const;
const RANGE_KEY = 'hlm-liq-range';
/** The price axis on the right, the room above and below the outermost row, and the height a row aims for (px). */
const AXIS = 60, PAD = 12, ROW_PX = 4;
/** The room held sideways between the kinds and the range for them to share a row: the verdict's numbers change its width a little. */
const ROW_ROOM = 20;
/** What gives way, in turn, where the kinds and the range would not share that row (`#fitRow`). */
const FIT_STEPS = ['compact', 'crowded', 'stacked'] as const;
/** The foot's smaller sizes, in turn, while its line takes two (`#fitFoot`). */
const FOOT_STEPS = ['smaller', 'smallest'] as const;
/** The least the ladder needs to be drawn at all (px, either way). */
const MIN_PAINT = 80;
/** The fewest ms between two drawings: the price ticks many times a second, the levels change every half hour. */
const PAINT_MS = 200;
/** How far from the price the milestones are marked, as fractions: those that fit the range and stand apart. */
const MILESTONES = [0.0025, 0.005, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1];
const NUM_FONT = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
const SANS = 'ui-sans-serif, system-ui, sans-serif';

/** A colour of the palette at an opacity, for gradients and glows. */
function rgba(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${alpha})`;
}

const pctText = (fraction: number): string => `${Number((fraction * 100).toFixed(2))}%`;
/** A box a label keeps clear of: its top, its bottom and its right end (each starts at the left of its ladder or column). */
type Placed = { y0: number; y1: number; x1: number };

/** What a cell of the grid says: a group's name, or the groups side by side (all three in two words: three names do not fit a third of a phone). */
function cellName(cell: WhoCell): string {
  switch (cell) {
    case 'all': case 'profitable': case 'losing': return groupName(cell);
    case 'groups': return splitName('groups');
    case 'pnl': return splitName('pnl');
    case 'cohorts': return t('All three');
  }
}
/** A cell's tip: whose levels, in words (who the +PnL and −PnL traders are is in the help). */
function cellTip(cell: WhoCell): string {
  switch (cell) {
    case 'all': return t('All traders');
    case 'profitable': return t('+PnL traders: the wallets in HyperTracker\'s four cohorts with a positive all-time perp profit.');
    case 'losing': return groupTitle('losing');
    case 'groups': case 'pnl': case 'cohorts': return splitName(cell);
  }
}
/** What a button of the kinds' row says: short words (its tip has the long ones). */
function chipName(chip: WhatChip): string { return chip === 'liq' ? t('Liq') : chip === 'stops' ? t('Stops') : chip === 'takes' ? t('TP') : t('Liq | Stops'); }
function chipTip(chip: WhatChip): string { return chip === 'liq' ? t('Liquidations') : chip === 'stops' ? t('Stops') : chip === 'takes' ? t('Take profits') : t('Liquidations | Stops'); }

/** One column of the ladder as a frame draws it: its view and set, what stands of it, why nothing does, and where it goes. */
interface Col {
  view: LiqView; set: LiqSet; name: string;
  s: LiqStanding | null; why: string; prof: LiqProfile | null;
  /** Its take profits beside the curve, where shown and read (a dashed line of their own, on their own scale). */
  ts: LiqStanding | null; tprof: LiqProfile | null; takes: boolean;
  x0: number; x1: number;
}

/**
 * The phone's Liq tab (dock.ts, the tab a phone opens on since 2026-11-29): Hyperliquid's BTC liquidation levels as a ladder that fills the
 * screen, centred on the price. Each level is a bar out of the price axis, shorts above in the rising colour and longs below in the falling
 * one; behind them two mountains grow away from the price, everything that would be liquidated if price got that far (the levels' profile),
 * read at the marked distances; the largest levels are named. Above it two rows of buttons choose what is shown, all of them always in sight
 * (Karl: "all the options are visible, immediately evident, and if you click, they immediately show up"): whose (`liq-chips.ts`: a group, or
 * two or three groups side by side) and what (liquidations, stops, take profits, liquidations beside stops). Side by side, each group is a
 * column of its own on the one price axis: a strip of its levels at its right edge and their profile from there, on the columns' one dollar
 * scale (a small group reads small, and its strip still shows where its levels are), its totals within the range at its top (shorts) and
 * foot (longs). Take profits beside the others are a dashed profile of their own, from the price out to each price, on a scale of their own
 * (they are a third to a half of the liquidations' size: as bars on theirs they were a few pixels). The summary weighs the longs below against
 * the shorts above within the range chosen, and a finger on the ladder reads any price in every column: its distance, what would go on the
 * way there, what sits at that level, the take profits on the way, and (one ladder) the same distance the other way.
 * The levels are the map's (liq-levels.ts): this pane keeps them fresh while it shows, the map being covered then.
 */
export class LiqPane {
  readonly root = el('div', { class: 'pane liq' });
  #longUsd = el('b', { class: 'liq-usd long' });
  /** What the two totals are: longs and shorts, or with take profits alone, the take profits of shorts (buys below) and of longs (sells above). */
  #longLabel = el('small', { textContent: t('Longs') });
  #shortLabel = el('small', { textContent: t('Shorts') });
  #shortUsd = el('b', { class: 'liq-usd short' });
  #balanceLong = el('i', { class: 'long' });
  #balanceShort = el('i', { class: 'short' });
  #within = el('span', { class: 'liq-within' });
  #ratio = el('span', { class: 'liq-ratio' });
  /** Whose levels the verdict weighs where the columns under it are others (everyone's, over groups that add up to it). */
  #whose = el('span', { class: 'liq-whose' });
  #summary: HTMLElement;
  #ranges = el('div', { class: 'seg liq-range', role: 'group', ariaLabel: t('Range') });
  #body = el('div', { class: 'liq-body' });
  #canvas = el('canvas');
  #pulse = el('i', { class: 'liq-pulse', ariaHidden: 'true' });
  #foot = el('div', { class: 'liq-foot' });
  /** What is drawn and whose, in words, for a screen reader (the buttons say it on screen): the title and the line beside it. */
  #title = el('span', { class: 'liq-title' });
  #sub = el('span', { class: 'liq-sub' });
  /** The buttons: whose levels (a cell each) and what they are (a chip each); a press that does nothing says why under them. */
  #cells = new Map<WhoCell, HTMLButtonElement>();
  #chips = new Map<WhatChip, HTMLButtonElement>();
  #flash = el('p', { class: 'liq-flash', hidden: true });
  /** The kinds: Liq, Stops and TP switches, the Liq | Stops chip and the help. */
  #what = el('div', { class: 'liq-what', role: 'group', ariaLabel: t('Levels') });
  /** The kinds' words, each measured against its button (`#fitWhat`). */
  #labels: HTMLElement[] = [];
  #flashTimer = 0;
  /** What the buttons were last drawn from, so they are touched only when it changes. */
  #chipKey = '';
  /** The figures' lengths the summary was last measured with (`#fitSummary`). */
  #sumKey = '';
  /** The words, width and ladder height the foot was last fitted at (`#fitFoot`). */
  #footKey = '';
  #ctx: CanvasRenderingContext2D;
  #palette: Palette = PALETTES.dark!;
  #range: number = RANGES[1];
  #shown = false;
  #timer = 0;
  #paintTimer = 0;
  #lastPaint = 0;
  #w = 0;
  #h = 0;
  #dpr = 1;
  /** The price a finger reads, or null. */
  #probe: number | null = null;
  /** The price the ladder was last drawn around, and its scale, for the finger. */
  #frame: { price: number; span: number } | null = null;
  /** The range chips and the summary's verdict, a row of their own: the range stays in reach while the summary waits for its set. */
  #meta: HTMLElement;
  /** What the columns fall back to where the ladder is too narrow for the choice, said by the buttons that chose it. */
  #note = el('p', { class: 'liq-note', hidden: true });
  /** On another coin than BTC, in place of everything else: what the tab is for and the way to BTC's levels. */
  #other = el('div', { class: 'liq-other-coin', hidden: true });

  constructor(parent: HTMLElement, private store: Store, private hub: Hub) {
    try { const saved = Number(window.localStorage.getItem(RANGE_KEY)); if ((RANGES as readonly number[]).includes(saved)) this.#range = saved; } catch { /* storage unavailable */ }
    for (const r of RANGES) {
      const button = el('button', { type: 'button', textContent: `±${pctText(r)}`, onclick: () => this.#setRange(r) });
      button.dataset.range = String(r);
      this.#ranges.append(button);
    }
    this.#markRange();
    this.#flash.setAttribute('aria-live', 'polite');
    const head = el('div', { class: 'pane-head liq-head' }, this.#title, this.#sub);
    const who = el('div', { class: 'liq-who', role: 'radiogroup', ariaLabel: t('Traders') });
    for (const cell of WHO_CELLS) {
      const button = el('button', { type: 'button', class: `liq-cell${cell === 'all' || cell === 'profitable' || cell === 'losing' ? '' : ' side'}`, role: 'radio', tip: cellTip(cell) },
        el('span', { class: 'liq-btn-label', textContent: cellName(cell) }), el('span', { class: 'plus-tag locked liq-lock', textContent: PLUS_NAME, hidden: true }));
      button.dataset.cell = cell;
      button.addEventListener('click', () => this.#press(pressWho(this.store.state.liqLevels, cell, plusOn()), button));
      // Arrow keys move the choice along the six (a radio group: one tab stop), round at either end, where it can be chosen.
      button.addEventListener('keydown', event => {
        const at = chipState(this.store.state.liqLevels, plusOn()).who, next = groupStep(WHO_CELLS as never, at as never, event.key) as WhoCell | null;
        if (next === null) return;
        event.preventDefault();
        const r = pressWho(this.store.state.liqLevels, next, plusOn());
        if (typeof r === 'object') this.#press(r, button);
        this.#cells.get(next)?.focus();
      });
      who.append(button); this.#cells.set(cell, button);
    }
    const what = this.#what;
    for (const chip of WHAT_CHIPS) {
      const label = el('span', { class: 'liq-btn-label', textContent: chipName(chip) });
      const button = el('button', { type: 'button', class: 'liq-chip', tip: chipTip(chip) },
        el('i', { class: 'liq-mark', ariaHidden: 'true' }), label, el('span', { class: 'plus-tag locked liq-lock', textContent: PLUS_NAME, hidden: true }));
      this.#labels.push(label);
      button.dataset.chip = chip;
      button.addEventListener('click', () => this.#press(pressWhat(this.store.state.liqLevels, chip, plusOn()), button));
      what.append(button); this.#chips.set(chip, button);
    }
    what.append(helpButton('liqLevels'));
    this.#summary = el('div', { class: 'liq-sum' },
      el('div', { class: 'liq-side long' }, this.#longLabel, this.#longUsd),
      el('div', { class: 'liq-balance', ariaHidden: 'true' }, this.#balanceLong, this.#balanceShort),
      el('div', { class: 'liq-side short' }, this.#shortLabel, this.#shortUsd));
    this.#meta = el('div', { class: 'liq-meta' }, this.#ranges, el('span', { class: 'liq-verdict' }, this.#within, this.#whose, this.#ratio));
    this.#body.append(this.#canvas, this.#pulse);
    this.root.append(head, el('div', { class: 'liq-ctl' }, who, what, this.#note, this.#flash), this.#summary, this.#meta, this.#body, this.#foot, this.#other);
    // Until the first drawing has numbers to put in them (a reason shows meanwhile).
    this.#summary.hidden = true; this.#pulse.hidden = true;
    // Another coin than BTC has no levels to choose among, so none of the buttons: the reason and the way to BTC's levels (Karl, 2026-11-30:
    // the buttons stood live-looking over "BTC only for now"). The coin is the page's for its whole life: choosing another loads it again.
    if (currentCoin().coin !== BTC.coin) {
      this.#other.append(el('p', { textContent: t('Liquidation levels are for BTC only for now.') }),
        el('button', { type: 'button', class: 'liq-to-btc', textContent: t('Switch to BTC'), onclick: () => switchCoin(BTC.coin) }));
      this.#other.hidden = false;
      this.root.classList.add('other-coin');
    }
    parent.append(this.root);
    this.#ctx = this.#canvas.getContext('2d')!;
    this.#syncChips();
    new ResizeObserver(() => this.#resize()).observe(this.#body);
    new ResizeObserver(() => this.#fitWhat(true)).observe(this.#what);
    // The groups' row spans the whole width held sideways (and the tab's upright): a new size of it is a new size of the shared row.
    new ResizeObserver(() => this.#fitRow()).observe(who);
    void document.fonts?.ready?.then(() => { this.#fitWhat(true); this.#fitRow(); });
    sharpens({ resize: () => this.#resize(), paint: () => { if (this.#shown) this.#paint(); } });
    this.#bindTouch();
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.#shown) this.#tick(); });
  }

  setPalette(name: string): void { this.#palette = paletteOf(name); this.invalidate(); }

  /** The price the ladder was last drawn around (its axis's centre), or null while it draws nothing. */
  get framePrice(): number | null { return this.#frame?.price ?? null; }

  /** Shown while its tab is open: it keeps the levels fresh then (the map, covered, does not) and draws; hidden, it does nothing. */
  setShown(on: boolean): void {
    if (on === this.#shown) return;
    this.#shown = on;
    window.clearInterval(this.#timer); this.#timer = 0;
    if (on) { this.#syncChips(); this.#resize(); this.#tick(); this.#timer = window.setInterval(() => this.#tick(), 1000); }
  }

  /** Draw again soon (the price moved, the levels came, the choice changed); at most every PAINT_MS. The buttons follow the choice at once. */
  invalidate(): void {
    this.#syncChips();
    if (!this.#shown || this.#paintTimer) return;
    const wait = Math.max(0, PAINT_MS - (performance.now() - this.#lastPaint));
    this.#paintTimer = window.setTimeout(() => { this.#paintTimer = 0; this.#lastPaint = performance.now(); this.#paint(); }, wait);
  }

  /** A button pressed: its change applied and drawn in this frame (never after the price's pacing), the Plus panel, or why nothing changed. */
  #press(r: ChipPress, from: HTMLElement): void {
    if (r === 'plus') { togglePlus(from); return; }
    if (r === 'last') { this.#say(lastOnTip()); return; }
    const member = plusOn(), before = chipState(this.store.state.liqLevels, member).kindsSplit;
    window.clearTimeout(this.#flashTimer); this.#flash.hidden = true;
    this.store.set({ liqLevels: { ...this.store.state.liqLevels, ...r.change } });
    // A kind switched off under Liquidations | Stops: the split waits for it, and says so where the press was made.
    if (before === 'on' && chipState(this.store.state.liqLevels, member).kindsSplit === 'kept') this.#say(keptSplitNote(this.store.state.liqLevels, member));
    this.#syncChips();
    if (!this.#shown) return;
    window.clearTimeout(this.#paintTimer); this.#paintTimer = 0;
    this.#lastPaint = performance.now(); this.#paint();
  }
  #say(text: string): void {
    this.#flash.textContent = text; this.#flash.hidden = false;
    window.clearTimeout(this.#flashTimer); this.#flashTimer = window.setTimeout(() => { this.#flash.hidden = true; }, 4_000);
  }

  /** The buttons as the choice and the membership are: the lit cell, each kind's switch, a split kept while a kind it needs is off, the locks. */
  #syncChips(): void {
    const member = plusOn(), state = chipState(this.store.state.liqLevels, member);
    const key = `${member}|${state.who}|${state.kinds.liq}${state.kinds.stops}${state.kinds.takes}|${state.kindsSplit}`;
    if (key === this.#chipKey) return;
    this.#chipKey = key;
    for (const [cell, button] of this.#cells) {
      const on = state.who === cell, locked = !member && paidCell(cell);
      button.classList.toggle('on', on); button.classList.toggle('locked', locked);
      button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1;
      button.setAttribute('aria-label', locked ? t('{name}, Plus required', { name: cellName(cell) }) : cellName(cell));
      const lock = button.querySelector?.('.liq-lock') as HTMLElement | null | undefined;
      if (lock) lock.hidden = !locked;
    }
    for (const [chip, button] of this.#chips) {
      const on = chip === 'kinds' ? state.kindsSplit === 'on' : state.kinds[chip], locked = !member && paidChip(chip);
      button.classList.toggle('on', on); button.classList.toggle('kept', chip === 'kinds' && state.kindsSplit === 'kept'); button.classList.toggle('locked', locked);
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('aria-label', locked ? t('{name}, Plus required', { name: chipTip(chip) }) : chipTip(chip));
      const lock = button.querySelector?.('.liq-lock') as HTMLElement | null | undefined;
      if (lock) lock.hidden = !locked;
    }
    this.#fitWhat(false);
  }

  /**
   * The kinds' marks go where their words would not fit beside them: a narrow phone in a longer language ("Tasfiye | Stop", "清算 | ストップ"
   * were cut at 360 px with them, English fits). Measured, never by language or width: a new size (or the fonts loading) measures afresh; a
   * press only ever drops them (a lit word is bold, so wider), so they never blink on and off as the switches change.
   */
  #fitWhat(fresh: boolean): void {
    const row = this.#what;
    if (!row.clientWidth) return;
    if (fresh) row.classList.toggle('tight', false);
    else if (row.classList.contains('tight')) return;
    const cut = this.#labels.some(l => l.scrollWidth > l.clientWidth + 0.5);
    if (cut) row.classList.toggle('tight', true);
  }

  /**
   * Held sideways the kinds and the range share one row across the map and the tab (main's grid: the pane is display: contents there).
   * Where they would run into each other (at 568 px in every language; at 667 px in the longer ones, Turkish in the text-mode frame by
   * 67 px), first the kinds close up (`compact`: their marks go); then the verdict's words go (`crowded`: the summary under the range
   * gives both totals); still too little room, the range takes a row of its own (`stacked`), the kinds and the verdict whole again. The
   * verdict is the leading side's line, so it is the second to go (the kinds closing up kept it in the text-mode frame at 667 px).
   * Measured on a new size or once the fonts load, never by width or language: the verdict holds room for its words before the numbers
   * come (its `min-width`), and the room asked for leaves them some to change.
   */
  #fitRow(): void {
    const root = this.root;
    for (const step of FIT_STEPS) root.classList.toggle(step, false);
    if (document.documentElement?.dataset.layout !== 'phone-landscape' || !this.#what.getBoundingClientRect().width) return;
    const room = (): number => this.#meta.getBoundingClientRect().left - this.#what.getBoundingClientRect().right;
    for (const step of FIT_STEPS) { if (!(room() < ROW_ROOM)) return; root.classList.toggle(step, true); }
  }

  /** The words for a screen reader: what is shown (a split's name, or what the curve adds up), and whose and where. */
  #syncHead(view: LiqView, split: LiqSplit): void {
    const s = this.store.state.liqLevels, title = split !== 'none' ? splitName(split) : kindTitle(curveOf(view));
    if (this.#title.textContent !== title) this.#title.textContent = title;
    this.#title.classList.toggle('locked', heldBack(s, plusOn()));
    // Under a split, what its columns share: whose levels (liquidations beside stops of the profitable traders), or what they add up.
    const shared = split !== 'none' ? (split === 'kinds' ? (view.group !== 'all' ? groupTitle(view.group) : '') : kindTitle(curveOf(view))) : view.group !== 'all' ? groupTitle(view.group) : '';
    const sub = shared ? `${shared} · ${t('BTC · Hyperliquid')}` : t('BTC · Hyperliquid');
    if (this.#sub.textContent !== sub) this.#sub.textContent = sub;
  }

  /**
   * The levels kept fresh for the setting as it is now, the source turned to it: each second (`#tick`) and before every frame, so a frame drawn
   * for a change of the setting reads the new choice's levels, not those the last tick left (Sol, review 2026-11-19, round 3: the profitable
   * traders' caption stood over everyone's levels until the next tick). Every group's files are kept loaded besides while the tab shows (`warm`).
   */
  #ensure(): { view: LiqView; right: LiqView | null } {
    type Ask = ReturnType<typeof liveAsk>;
    const key = (a: Ask): string => `${viewKey(a.view)}|${a.right ? viewKey(a.right) : ''}|${a.also.map(viewKey).join(',')}|${a.warm.length}`;
    const ask = (a: Ask): Ask => { this.hub.liqLevels.ensure(currentCoin(), () => this.invalidate(), a.view, a.right, a.also, a.warm); return a; };
    // Asking for a Plus file reads the membership again and can find it let go in another tab: the source is then turned to the views in force
    // now (the one series and a split's right column, the map's same ask: `liveAsk`), and the frame draws those throughout (Sol, review
    // 2026-11-19, round 4).
    const asked = ask(liveAsk(this.store.state.liqLevels)), now = liveAsk(this.store.state.liqLevels);
    return key(now) === key(asked) ? asked : ask(now);
  }

  #tick(): void {
    const src = this.hub.liqLevels;
    this.#ensure();
    // The chart's price takes levels away from every set held, a split's right half's too, whether or not the left half has levels (Sol,
    // review 2026-11-19, round 2): never for another coin's price.
    if (!replaying() && src.state !== 'off' && src.state !== 'other-coin') src.observe(dollarPriceOf(this.store.state));
    this.invalidate();
  }

  #setRange(r: number): void {
    this.#range = r; this.#markRange();
    try { window.localStorage.setItem(RANGE_KEY, String(r)); } catch { /* storage unavailable */ }
    if (this.#shown) { window.clearTimeout(this.#paintTimer); this.#paintTimer = 0; this.#lastPaint = performance.now(); this.#paint(); }
  }
  #markRange(): void { for (const b of this.#ranges.children) b.classList.toggle('on', (b as HTMLElement).dataset.range === String(this.#range)); }

  #resize(): void {
    const w = this.#body.clientWidth, h = this.#body.clientHeight;
    if (!w || !h) return;
    this.#dpr = Math.min(pixelRatio(), 2); this.#w = w; this.#h = h;
    this.#canvas.width = Math.round(w * this.#dpr); this.#canvas.height = Math.round(h * this.#dpr);
    this.#canvas.style.width = `${w}px`; this.#canvas.style.height = `${h}px`;
    this.#lastPaint = 0; this.invalidate();
    this.#fitSummary(true);
    this.#fitFoot();
  }

  /** A finger on the ladder reads that price; a tap where it already reads lets go. */
  #bindTouch(): void {
    const priceAt = (e: PointerEvent): number | null => {
      const f = this.#frame; if (!f) return null;
      const y = e.clientY - this.#canvas.getBoundingClientRect().top, mid = this.#h / 2, half = this.#h / 2 - PAD;
      return f.price + (mid - y) / half * f.span;
    };
    let down: { y: number; had: boolean; moved: boolean } | null = null;
    this.#canvas.addEventListener('pointerdown', e => {
      const at = priceAt(e); if (at === null) return;
      down = { y: e.clientY, had: this.#probe !== null && Math.abs(at - this.#probe) / (this.#frame!.span || 1) < 0.04, moved: false };
      try { this.#canvas.setPointerCapture(e.pointerId); } catch { /* a pointer the browser no longer tracks */ }
      if (!down.had) { this.#probe = at; this.invalidate(); }
    });
    this.#canvas.addEventListener('pointermove', e => {
      if (!down) return;
      if (Math.abs(e.clientY - down.y) > 4) down.moved = true;
      const at = priceAt(e); if (at !== null && down.moved) { this.#probe = at; this.invalidate(); }
    });
    const up = (): void => { if (down?.had && !down.moved) { this.#probe = null; this.invalidate(); } down = null; };
    this.#canvas.addEventListener('pointerup', up); this.#canvas.addEventListener('pointercancel', up);
  }

  /**
   * The columns this frame draws (`phoneColumns`), as many as the ladder holds (`ladderColumnsFit`): three that do not fit give way to the
   * two groups everyone is made of (+PnL | −PnL: everyone's figures are their sum), two that do not to what the split falls back to as one
   * series (`narrowView`: liquidations and stops added up, or everyone's levels), said under the buttons.
   */
  #fit(cols: LiqView[], split: LiqSplit, plotW: number): { cols: LiqView[]; note: string } {
    if (ladderColumnsFit(plotW, cols.length)) return { cols, note: '' };
    const pair: Pick<LiqPair, 'split'> = { split: split === 'none' ? 'groups' : split };
    if (cols.length === 3 && ladderColumnsFit(plotW, 2)) return { cols: cols.slice(1), note: narrowNote(splitName('pnl')) };
    const first = cols[0]!, one: LiqView = split === 'kinds' ? narrowView({ split: 'kinds', left: first, right: cols[1]! }) : { liq: first.liq, stops: first.stops, takes: first.takes, group: 'all' };
    return { cols: [one], note: narrowFor(pair) };
  }

  /**
   * What a note is written from: a set's members forwarded to it, never a spread (the source is a class whose methods a spread drops: Sol,
   * review 2026-11-29, a TP-alone split with only +PnL ready threw there), with its take profits' state and the free file's attribution (the
   * live levels name both MarketLens and HyperTracker, whatever set the note is written from).
   */
  #noteSrc(set: LiqSet, view: LiqView, takes = true): Parameters<typeof liqNote>[0] {
    const src = this.hub.liqLevels;
    return {
      view: set.view, takesState: takes ? src.takesStateOf(view) : 'off',
      asOfs: () => set.asOfs(), ordersOld: () => set.ordersOld(), ordersAbsent: () => set.ordersAbsent(),
      liqOld: () => set.liqOld(), ordersOutOfDate: () => set.ordersOutOfDate(), attribution: () => src.attribution(),
    };
  }

  /** The set a column draws from: the source's own for its view, its split's right column, or a set of its own. */
  #setOf(v: LiqView, right: LiqView | null): LiqSet {
    const src = this.hub.liqLevels;
    if (viewKey(v) === viewKey(src.view)) return src;
    if (right && viewKey(v) === viewKey(right) && src.right) return src.right;
    return src.setOf(v);
  }

  #paint(): void {
    const ctx = this.#ctx, p = this.#palette, W = this.#w, H = this.#h;
    if (!this.#shown || W < MIN_PAINT || H < MIN_PAINT) return;
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.fillStyle = p.bg; ctx.fillRect(0, 0, W, H);
    const asked = this.#ensure(), src = this.hub.liqLevels, state = this.store.state, member = plusOn();
    this.#syncChips();
    const split = phoneSplit(state.liqLevels, member), fit = this.#fit(phoneColumns(state.liqLevels, member), split, W - AXIS);
    this.#syncHead(fit.cols[0]!, split);
    // What the view draws besides what the buttons say: a fallback where the columns do not fit, and take profits beside the levels, whose
    // dashed profile stands on a scale of their own (wider than the levels' though smaller: −PnL's $26M of them beside its $24M of shorts).
    const notes = [fit.note, ...(fit.cols.some(v => takesBeside(v)) ? [t('Take profits are dashed, on a scale of their own.')] : [])];
    if (fit.cols.length > 1) { this.#paintColumns(ctx, p, fit.cols, split, asked.right, W, H, notes); return; }
    this.#setNote(notes);
    const view = fit.cols[0]!, one = this.#setOf(view, asked.right), levels = one.levels;
    const why = replaying() ? t('Liquidation levels show the live market only.') : src.state === 'other-coin' ? t('Liquidation levels are for BTC only for now.')
      : !levels || one.state !== 'ready' ? liqWhy(one, one.asOfs().liq) || t('Liquidation levels are loading.') : '';
    const s = why ? null : one.standing();
    if (!s || !levels) { this.#empty(why || t('Liquidation levels are loading.')); return; }
    // The price from the chart, else from the levels.
    const live = dollarPriceOf(state), price = live > 0 ? live : src.lastPriceOf(levels);
    if (!(price > 0)) { this.#empty(t('Liquidation levels are loading.')); return; }
    this.#pulse.hidden = false;

    const span = price * this.#range, mid = H / 2, half = H / 2 - PAD, xR = W - AXIS, plotW = xR;
    const yOf = (pr: number): number => mid - (pr - price) / span * half;
    const lo = price - span, hi = price + span, step = niceStep(2 * span, Math.max(24, (H - 2 * PAD) / ROW_PX));
    const prof = liqProfile(s, step, lo, hi, price);
    // The take profits, where shown beside the curve: a dashed line of their own, on their own scale (never added to the levels).
    const ts = src.takesStateOf(view) === 'ready' ? src.takesStandingOf(view) : null, tprof = ts ? liqProfile(ts, step, lo, hi, price) : null;
    this.#frame = { price, span };
    const note = { src: this.#noteSrc(one, view), view };
    this.#paintSummary(s, levels, price, lo, hi, view, note);
    this.#paintGrid(ctx, p, price, lo, hi, span, yOf, xR, W);
    const alone = levels.kind === 'takes';
    this.#paintMountains(ctx, p, prof, step, price, yOf, xR, plotW, mid, undefined, alone);
    if (tprof) this.#paintMountains(ctx, p, tprof, step, price, yOf, xR, plotW * 0.92, mid, undefined, true, true);
    const keep = tprof && ts ? this.#paintTakesTotals(ctx, p, ts, price, lo, hi, 0, xR, H) : [];
    const placed = this.#paintMilestones(ctx, p, s, price, yOf, plotW, 0, keep, alone);
    this.#paintBars(ctx, p, prof, step, levels, yOf, xR, plotW, H, placed, undefined, 0, s, 3, 0.6, alone);
    this.#paintPrice(ctx, p, price, mid, xR, W);
    if (this.#probe !== null) {
      // The box on the side away from the finger's line, so the line and its bars stay in sight.
      const read = this.#probeReading(ctx, p, s, levels, prof, step, price, yOf, xR, W, H, one, true, ts, alone);
      if (read) paintInfoBox(ctx, probeBoxLines(read.facts), 8, read.y, { x0: 0, y0: 0, x1: xR, y1: H }, p, { gap: 0, placement: read.y < H / 2 ? 'down' : 'up', edge: read.color });
    }
  }

  /**
   * Two or three columns side by side on the one price axis (`ladderColumns`): liquidations beside stops, or groups of traders beside each
   * other. Each column is a strip of its levels at its right edge (each row's dollars as the strength of its side's colour, by the logarithm
   * against the largest row of every column: `stripAlpha`) and, from the strip's inner edge, their profile, everything that goes if price gets
   * that far, on the columns' one dollar scale: a column much smaller than another reads small, never drawn larger (Sol and the owner's rule
   * of 2026-11-21; drawn larger, +PnL's $5.4M looked the size of −PnL's $130M), while its strip still shows where its levels are. Take profits
   * beside the others are a dashed profile of their own, on their own one scale across the columns. Each column is named at its top with its
   * totals within the range (shorts at its top, longs at its foot, its take profits beside them: where its profile ends), and says why where
   * it has nothing to draw. The summary weighs everyone's (a split of traders) or the left column's (liquidations beside stops); the foot says
   * what is missing, the line under the buttons which columns, or the summary, stand on older snapshots.
   */
  /** The line under the buttons: what the view draws besides what they say (a fallback, the take profits' own scale, a column on an older snapshot). */
  #setNote(parts: readonly string[]): void {
    const text = parts.filter(Boolean).join(' · ');
    if (this.#note.textContent !== text) this.#note.textContent = text;
    this.#note.hidden = !text;
  }

  #paintColumns(ctx: CanvasRenderingContext2D, p: Palette, views: readonly LiqView[], split: LiqSplit, right: LiqView | null, W: number, H: number, notes: readonly string[] = []): void {
    const src = this.hub.liqLevels, state = this.store.state, xR = W - AXIS, mid = H / 2, half = H / 2 - PAD, n = views.length;
    const trader = traderSplit(split), names = views.map(v => split === 'kinds' ? kindName(v.liq ? 'liq' : 'stops') : groupName(v.group));
    const whyOf = (set: LiqSet): string => replaying() ? t('Liquidation levels show the live market only.') : src.state === 'other-coin' ? t('Liquidation levels are for BTC only for now.')
      : !set.levels || set.state !== 'ready' ? liqWhy(set, set.asOfs().liq) || t('Liquidation levels are loading.') : '';
    const at = ladderColumns(xR, n);
    const cols: Col[] = views.map((view, i) => {
      const set = this.#setOf(view, right), why = whyOf(set), s = why ? null : set.standing(), takes = takesBeside(view);
      const ts = s && takes && src.takesStateOf(view) === 'ready' ? src.takesStandingOf(view) : null;
      return { view, set, name: names[i]!, s, why: why || (s ? '' : t('Liquidation levels are loading.')), prof: null, ts, tprof: null, takes, x0: at[i]!.x0, x1: at[i]!.x1 };
    });
    // The summary's set: everyone's under a split of traders (the groups add up to it), the left column's under liquidations beside stops.
    const sumView: LiqView = trader ? { liq: views[0]!.liq, stops: views[0]!.stops, takes: views[0]!.takes, group: 'all' } : views[0]!;
    const sum = cols.find(c => viewKey(c.view) === viewKey(sumView))?.set ?? this.#setOf(sumView, right);
    const sumS = sum.levels && sum.state === 'ready' && !replaying() ? sum.standing() : null;
    if (cols.every(c => !c.s) && !sumS) { this.#setNote(notes); this.#empty(cols[0]!.why || t('Liquidation levels are loading.')); return; }
    const standing = cols.find(c => c.s)?.set.levels ?? sum.levels;
    const live = dollarPriceOf(state), price = live > 0 ? live : src.lastPriceOf(standing);
    if (!(price > 0)) { this.#empty(t('Liquidation levels are loading.')); return; }
    this.#pulse.hidden = false;
    const span = price * this.#range, lo = price - span, hi = price + span, step = niceStep(2 * span, Math.max(24, (H - 2 * PAD) / ROW_PX));
    const yOf = (pr: number): number => mid - (pr - price) / span * half;
    this.#frame = { price, span };
    for (const c of cols) { c.prof = c.s ? liqProfile(c.s, step, lo, hi, price) : null; c.tprof = c.ts ? liqProfile(c.ts, step, lo, hi, price) : null; }

    // The foot: what is missing (each group whose orders are not on the server). Under the buttons: the columns on older
    // snapshots than the newest, the summary's set among them (Sol, review 2026-11-29: everyone's a snapshot ahead of both groups drawn, said
    // nowhere, read as the groups adding up to it). Liquidations beside stops: the note is both kinds', as the two columns are.
    const drawn = [...new Map([...cols.map(c => c.set), ...(sumS ? [sum] : [])].map(set => [set, set] as const)).values()];
    const said = sum.ordersAbsent() ? sum.view.group : null, missing = [...new Set(drawn.filter(set => set.ordersAbsent()).map(set => set.view.group))].filter(group => group !== said);
    const gap = trader ? snapshotGap(drawn) : '';
    // Said under the buttons (the fallback, the take profits' scale, the columns on older snapshots), never again in the foot, whose one line
    // held sideways is the levels' time: the repeat pushed it out of sight.
    const last = missing.map(group => ordersAbsent(group)).join(' · ');
    this.#setNote([...notes, gap]);
    // Liquidations beside stops: the note of both kinds only while both columns stand (a stops column loading is said as its own reason).
    const both: LiqView | null = split === 'kinds' && cols.every(c => c.s) ? { ...views[0]!, stops: true } : null;
    if (sumS && sum.levels) {
      const noteSet = both ? src.setOf(both) : sum, noteView = both ?? sumView;
      this.#paintSummary(sumS, sum.levels, price, lo, hi, sumView, { src: this.#noteSrc(noteSet, noteView), view: noteView, last, who: trader ? groupName('all') : '' }, true);
    } else {
      // The summary's set not there: the summary goes, and the foot says why beside the note of each column that stands.
      this.#summaryOff();
      const late = src.candlesLate() ? ` · ${t('Hyperliquid\'s candles could not be read, so a level price has passed may still show.')}` : '';
      const notes = cols.filter(c => c.s && c.set.levels).map(c => liqNote(this.#noteSrc(c.set, c.view, false), c.view, c.set.levels!.asOf));
      this.#foot.textContent = `${[whyOf(sum), ...notes, last].filter(Boolean).join(' · ')}${late}`;
      this.#fitFoot();
    }

    // One dollar scale across the columns for the strip, the profile and, apart, the take profits.
    const maxLevel = Math.max(1, ...cols.map(c => c.prof?.maxLevel ?? 0)), maxCum = Math.max(1, ...cols.map(c => c.prof?.maxCum ?? 0)), maxTake = Math.max(1, ...cols.map(c => c.tprof?.maxCum ?? 0));
    this.#paintGrid(ctx, p, price, lo, hi, span, yOf, xR, W);
    const heads = cols.map(c => this.#paintColumnHead(ctx, p, c, price, lo, hi, H));
    cols.forEach((c, i) => {
      if (!c.s || !c.prof || !c.set.levels) { this.#reason(ctx, p, c, H); return; }
      const alone = c.set.levels.kind === 'takes', edge = c.x1 - LADDER_STRIP_W - 1, w = edge - c.x0;
      this.#paintMountains(ctx, p, c.prof, step, price, yOf, edge, w, mid, maxCum, alone, false, true);
      if (c.tprof) this.#paintMountains(ctx, p, c.tprof, step, price, yOf, edge, w * 0.94, mid, maxTake, true, true, true);
      this.#paintStrip(ctx, p, c.prof, step, yOf, c.x1 - LADDER_STRIP_W, H, maxLevel, alone);
      if (n === 2) this.#paintWalls(ctx, p, c, step, yOf, edge, H, heads[i]!, maxLevel, alone);
    });
    // The dividers, then each column's name and totals over its drawing.
    ctx.save(); ctx.strokeStyle = p.line; ctx.lineWidth = 1;
    for (const c of cols.slice(1)) { const x = Math.round(c.x0 - LADDER_GAP / 2) + 0.5; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    ctx.restore();
    for (const c of cols) this.#paintColumnHead(ctx, p, c, price, lo, hi, H, true);
    this.#paintPrice(ctx, p, price, mid, xR, W);
    if (this.#probe !== null) this.#paintColumnsProbe(ctx, p, cols, step, price, yOf, xR, W, H, split === 'kinds');
  }

  /** Why a column has nothing, centred in it. */
  #reason(ctx: CanvasRenderingContext2D, p: Palette, c: Col, H: number): void {
    const hw = c.x1 - c.x0;
    ctx.save(); ctx.fillStyle = p.muted; ctx.font = `12px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lines: string[] = []; let line = '';
    for (const word of c.why.split(' ')) { const next = line ? `${line} ${word}` : word; if (line && ctx.measureText(next).width > hw - 12) { lines.push(line); line = word; } else line = next; }
    if (line) lines.push(line);
    lines.forEach((text, i) => ctx.fillText(text, c.x0 + hw / 2, H * 0.3 + i * 16));
    ctx.restore();
  }

  /**
   * A column's strip of levels: each row's dollars as the strength of its side's colour (`stripAlpha`, against the largest row of every column
   * drawn), the longs below the price in the falling colour and the shorts above in the rising one (take profits alone the other way round),
   * an empty row left blank.
   */
  #paintStrip(ctx: CanvasRenderingContext2D, p: Palette, prof: LiqProfile, step: number, yOf: (pr: number) => number, x: number, H: number, max: number, alone: boolean): void {
    const below = this.#color(p, 'long', alone), above = this.#color(p, 'short', alone);
    ctx.save();
    for (let r = 0; r < prof.long.length; r++) {
      const a = (prof.row0 + r) * step, y0 = yOf(a + step), y1 = yOf(a);
      if (y1 < 0 || y0 > H) continue;
      const long = prof.long[r]!, short = prof.short[r]!, level = Math.max(long, short), alpha = stripAlpha(level, max);
      if (!(alpha > 0)) continue;
      ctx.globalAlpha = alpha; ctx.fillStyle = long >= short ? below : above;
      ctx.fillRect(x, y0, LADDER_STRIP_W, Math.max(1, y1 - y0 - 0.5));
    }
    ctx.restore();
  }

  /**
   * In two columns, each side's largest level named beside the strip (its dollars in the page's units, a diamond where one position holds at
   * least half of it), where it is a fifth of the largest row of the columns or more and clear of the column's name and totals. Three columns
   * have no room for them: a finger reads any level.
   */
  #paintWalls(ctx: CanvasRenderingContext2D, p: Palette, c: Col, step: number, yOf: (pr: number) => number, edge: number, H: number, keep: Placed[], max: number, alone: boolean): void {
    const prof = c.prof!, levels = c.set.levels!, said = c.s && inCoins() ? standingSaid(c.s, true) : null;
    ctx.save(); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.font = `700 11.5px ${SANS}`;
    for (const side of ['long', 'short'] as const) {
      let best = -1, v = 0;
      for (let r = 0; r < prof.long.length; r++) { const x = side === 'long' ? prof.long[r]! : prof.short[r]!; if (x > v) { v = x; best = r; } }
      if (best < 0 || v < max * 0.2) continue;
      const a = (prof.row0 + best) * step, y = (yOf(a) + yOf(a + step)) / 2, color = this.#color(p, side, alone);
      const one = binsIn(levels, side, a, a + step).top >= v * 0.5;
      const text = `${one ? '◆ ' : ''}${amount(said ? Math.max(0, standingBelow(said, side, a + step) - standingBelow(said, side, a)) : v)}`;
      const w = ctx.measureText(text).width + 14, x = Math.max(c.x0 + 2, edge - w - 3), top = y - 10;
      if (top < 0 || top + 20 > H || keep.some(b => top < b.y1 && top + 20 > b.y0 && x < b.x1 + 4)) continue;
      ctx.fillStyle = p.panel; ctx.globalAlpha = 0.95; this.#pill(ctx, x, top, w, 20, 10); ctx.fill();
      ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 1.2; this.#pill(ctx, x + 0.5, top + 0.5, w - 1, 19, 9.5); ctx.stroke();
      ctx.fillStyle = color; ctx.fillText(text, x + 7, y + 0.5);
      keep.push({ y0: top, y1: top + 20, x1: x + w });
    }
    ctx.restore();
  }

  /**
   * A column's name at its top-left and its totals within the range in the page's units, where its profile ends: the shorts above at its top
   * (the rising colour) and the longs below at its foot (the falling one), its take profits' totals beside them (theirs the other way round:
   * sells above, buys below), and the line saying its orders are missing. Measured first (the boxes its largest levels keep clear of) and
   * painted after its drawing (`paint`), so nothing is drawn over a name.
   */
  #paintColumnHead(ctx: CanvasRenderingContext2D, p: Palette, c: Col, price: number, lo: number, hi: number, H: number, paint = false): Placed[] {
    const x = c.x0 + 4, room = c.x1 - c.x0 - LADDER_STRIP_W - 8, keep: Placed[] = [];
    ctx.save(); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = `700 12.5px ${SANS}`;
    const nameW = Math.min(room, ctx.measureText(c.name).width + 12);
    if (paint) {
      ctx.globalAlpha = 0.94; ctx.fillStyle = p.panel; this.#pill(ctx, x, 4, nameW, 20, 4); ctx.fill();
      ctx.globalAlpha = 1; ctx.strokeStyle = p.line; ctx.lineWidth = 1; this.#pill(ctx, x + 0.5, 4.5, nameW - 1, 19, 4); ctx.stroke();
      ctx.fillStyle = p.text; ctx.fillText(c.name, x + 6, 14.5, nameW - 12);
    }
    keep.push({ y0: 2, y1: 26, x1: c.x1 });
    let y = 36;
    if (c.s) {
      const said = standingSaid(c.s, inCoins());
      const shorts = Math.max(0, standingBelow(said, 'short', hi) - standingBelow(said, 'short', price)), longs = Math.max(0, standingBelow(said, 'long', price) - standingBelow(said, 'long', lo));
      const alone = c.set.levels?.kind === 'takes', upColor = this.#color(p, 'short', alone), downColor = this.#color(p, 'long', alone);
      const tSaid = c.ts ? standingSaid(c.ts, inCoins()) : null;
      const tUp = tSaid ? Math.max(0, standingBelow(tSaid, 'short', hi) - standingBelow(tSaid, 'short', price)) : 0, tDown = tSaid ? Math.max(0, standingBelow(tSaid, 'long', price) - standingBelow(tSaid, 'long', lo)) : 0;
      const rows: { text: string; color: string; y: number; small: boolean }[] = [{ text: amount(shorts), color: upColor, y, small: false }];
      if (tSaid) rows.push({ text: `${t('TP')} ${amount(tUp)}`, color: p.candleDown, y: y + 16, small: true });
      const footY = H - 11;
      rows.push({ text: amount(longs), color: downColor, y: footY, small: false });
      if (tSaid) rows.push({ text: `${t('TP')} ${amount(tDown)}`, color: p.candleUp, y: footY - 16, small: true });
      for (const r of rows) {
        ctx.font = r.small ? `650 10.5px ${SANS}` : `750 13px ${SANS}`;
        const w = Math.min(room, ctx.measureText(r.text).width + 10);
        if (paint) {
          ctx.globalAlpha = p.dark ? 0.8 : 0.88; ctx.fillStyle = p.bg; this.#pill(ctx, x - 2, r.y - 8.5, w, 17, 4); ctx.fill();
          ctx.globalAlpha = 1; ctx.fillStyle = r.color; ctx.fillText(r.text, x + 3, r.y + 0.5, room - 6);
        }
        keep.push({ y0: r.y - 9, y1: r.y + 9, x1: c.x1 });
      }
      if (tSaid) y += 16;
      // Its group's stops and take profits not on the server: said under its top total (never anything of another group's in their place).
      if (c.set.ordersAbsent()) {
        ctx.font = `10.5px ${SANS}`;
        const lines: string[] = []; let line = '';
        for (const word of ordersAbsent(c.set.view.group).split(' ')) { const next = line ? `${line} ${word}` : word; if (line && ctx.measureText(next).width > room - 4) { lines.push(line); line = word; } else line = next; }
        if (line) lines.push(line);
        lines.splice(3);
        if (paint) { ctx.fillStyle = p.muted; lines.forEach((text, i) => ctx.fillText(text, x, y + 16 + i * 13)); }
        keep.push({ y0: y + 8, y1: y + 22 + (lines.length - 1) * 13, x1: x + Math.max(...lines.map(l => ctx.measureText(l).width)) });
      }
    }
    ctx.restore();
    return keep;
  }

  /** The single ladder's take-profit totals within the range (beside the summary, which weighs the levels): sells above at its top, buys below at its foot. */
  #paintTakesTotals(ctx: CanvasRenderingContext2D, p: Palette, ts: LiqStanding, price: number, lo: number, hi: number, x0: number, xR: number, H: number): Placed[] {
    const said = standingSaid(ts, inCoins()), keep: Placed[] = [];
    const up = Math.max(0, standingBelow(said, 'short', hi) - standingBelow(said, 'short', price)), down = Math.max(0, standingBelow(said, 'long', price) - standingBelow(said, 'long', lo));
    ctx.save(); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.font = `650 10.5px ${SANS}`;
    for (const [text, color, y] of [[`${t('Take profits')} ${amount(up)}`, p.candleDown, 12], [`${t('Take profits')} ${amount(down)}`, p.candleUp, H - 12]] as const) {
      const w = Math.min(xR - x0 - 8, ctx.measureText(text).width + 12);
      ctx.globalAlpha = p.dark ? 0.82 : 0.9; ctx.fillStyle = p.bg; this.#pill(ctx, x0 + 4, y - 9, w, 18, 9); ctx.fill();
      ctx.globalAlpha = 0.9; ctx.strokeStyle = rgba(color, 0.6); ctx.lineWidth = 1; ctx.setLineDash(TAKE_DASH as number[]); this.#pill(ctx, x0 + 4.5, y - 8.5, w - 1, 17, 8.5); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 1; ctx.fillStyle = color; ctx.fillText(text, x0 + 10, y + 0.5, w - 12);
      keep.push({ y0: y - 10, y1: y + 10, x1: x0 + 4 + w });
    }
    ctx.restore();
    return keep;
  }

  /**
   * The finger over two or three columns: the line and the price's tag once, by the first column that reads, and one compact table under the
   * side and the distance, a row per column (`probeColumnsLines`): what goes on the way to the finger's price, what sits at that level, and
   * the take profits on the way where they are shown (Sol, review 2026-11-29: a box per column, or every figure under one another, did not
   * fit a phone's ladder).
   */
  #paintColumnsProbe(ctx: CanvasRenderingContext2D, p: Palette, cols: readonly Col[], step: number, price: number, yOf: (pr: number) => number, xR: number, W: number, H: number, byKind: boolean): void {
    let decorated = false;
    const reads = cols.map(c => {
      if (!c.s || !c.prof || !c.set.levels) return null;
      const read = this.#probeReading(ctx, p, c.s, c.set.levels, c.prof, step, price, yOf, xR, W, H, c.set, !decorated, c.ts, c.set.levels.kind === 'takes');
      if (read) decorated = true;
      return read;
    });
    const first = reads.find(r => r);
    if (!first) return;
    const facts = cols.map((c, i) => ({ name: c.name, facts: reads[i]?.facts ?? null })), wrapAt = probeWrap(xR);
    let lines = probeColumnsLines(facts, byKind);
    for (let detail = 1; detail <= 2; detail++) {
      const size = measureInfoBox(ctx, lines, wrapAt);
      if (size.w <= xR - 4 && size.h <= H - 4) break;
      lines = probeColumnsLines(facts, byKind, detail);
    }
    paintInfoBox(ctx, lines, 8, first.y, { x0: 0, y0: 0, x1: xR, y1: H }, p, { gap: 0, placement: first.y < H / 2 ? 'down' : 'up', edge: first.color, wrapAt });
  }

  /**
   * The summary: the longs that would go below and the shorts above within the range, weighed against each other. The figures and the verdict
   * in the page's units (app/units.ts: in coins each bin over its own price); the balance bar by the dollars, as the ladder's bars are.
   */
  #paintSummary(s: LiqStanding, levels: LiqLevels, price: number, lo: number, hi: number, view: LiqView, note?: { src: Parameters<typeof liqNote>[0]; view: LiqView; last?: string; who?: string }, compact = false): void {
    this.#summary.hidden = false; this.#summary.classList.toggle('compact', compact);
    const within = (st: LiqStanding): [number, number] => [Math.max(0, standingBelow(st, 'long', price) - standingBelow(st, 'long', lo)), Math.max(0, standingBelow(st, 'short', hi) - standingBelow(st, 'short', price))];
    const [usdLongs, usdShorts] = within(s), [longs, shorts] = inCoins() ? within(standingSaid(s, true)) : [usdLongs, usdShorts];
    this.#longUsd.textContent = amount(longs); this.#shortUsd.textContent = amount(shorts);
    const total = usdLongs + usdShorts, share = total > 0 ? usdLongs / total : 0.5;
    this.#balanceLong.style.flexGrow = String(share); this.#balanceShort.style.flexGrow = String(1 - share);
    // Whose it weighs where that is not what the columns under it say (everyone's above columns of groups: they add up to it); the range is the
    // lit chip beside it, so only the price it is measured from is said.
    const span = t('Within ±{pct} of {price}', { pct: pctText(this.#range), price: fmtPrice(price) });
    this.#within.textContent = note?.who ? `${note.who} · ${span}` : span;
    if (this.#whose.textContent !== (note?.who ?? '')) this.#whose.textContent = note?.who ?? '';
    // Take profits alone: their own names, the order sides' colours (the buys below in the rising colour), bids against asks.
    // Take profits alone: the orders they are, bids below and asks above (a side's full name, "Take profits of shorts", wrapped the line and moved the ladder).
    const alone = levels.kind === 'takes', below = alone ? t('Bids') : t('Longs'), above = alone ? t('Asks') : t('Shorts');
    if (this.#longLabel.textContent !== below) this.#longLabel.textContent = below;
    if (this.#shortLabel.textContent !== above) this.#shortLabel.textContent = above;
    this.#summary.classList.toggle('takes', alone);
    const verdict = liqRatioWords(longs, shorts, alone);
    this.#ratio.textContent = verdict.text;
    this.#ratio.className = verdict.side ? `liq-ratio ${verdict.side}` : 'liq-ratio';
    const src = this.hub.liqLevels, late = src.candlesLate() ? ` · ${t('Hyperliquid\'s candles could not be read, so a level price has passed may still show.')}` : '';
    // The short note (`liqNote`'s `short`): the buttons above say whose levels and which kinds.
    const said = note ? liqNote(note.src, note.view, levels.asOf, undefined, true) : liqNote(src, view, levels.asOf, undefined, true);
    this.#foot.textContent = `${said}${note?.last ? ` · ${note.last}` : ''}${late}`;
    this.#fitFoot();
    this.#fitSummary(false);
  }

  /**
   * The summary's side names ("Longs", "Shorts") go where the amounts would not fit beside them with the balance between (the tab's
   * column held sideways: 234 px at 568, where "$125.5M" ran into "$20M"); a screen reader still reads them, and the sides keep their
   * colours and places. A new size measures afresh; new figures only ever drop them, so they never blink as the amounts change.
   */
  #fitSummary(fresh: boolean): void {
    const sum = this.#summary;
    if (fresh) { sum.classList.toggle('tight', false); this.#sumKey = ''; }
    else if (sum.classList.contains('tight')) return;
    const key = `${this.#longUsd.textContent?.length}|${this.#shortUsd.textContent?.length}|${this.#longLabel.textContent}`;
    if (key === this.#sumKey || sum.hidden || !sum.clientWidth) return;
    this.#sumKey = key;
    // Each side, not the row (a side's box shrinks with the row and its words spill into the balance and the other side, inside the row),
    // and by its words' boxes, not its scroll width: the shorts' side is set to its end, so its words spill to the left, which a scroll
    // width never counts (squeezed to 30 px, it said 30 while its words ran 76 px out).
    const spills = (side: HTMLElement | null): boolean => {
      if (!side) return false;
      const r = side.getBoundingClientRect();
      return [...side.children].some(word => { const b = word.getBoundingClientRect(); return b.left < r.left - 1 || b.right > r.right + 1; });
    };
    if ([this.#longUsd.parentElement, this.#shortUsd.parentElement].some(spills)) sum.classList.toggle('tight', true);
  }

  /**
   * The foot on one line where it can be (Karl, 2026-11-29: "make this text smaller so that it occupies just about one row not two"): a step
   * smaller at a time (`FOOT_STEPS`) while its words lay out on two lines, counted from the lines of its text (the line clamp keeps the box
   * the same height either way). Where even the smallest takes two, it wraps there. Measured again only for new words, width or ladder height.
   */
  #fitFoot(): void {
    // The ladder's height is part of the key: the landscape row stacks after the foot is fitted, and a second line then may starve the ladder.
    const foot = this.#foot, text = foot.textContent ?? '', key = `${text}|${foot.clientWidth}|${this.#body.clientHeight}`;
    if (key === this.#footKey) return;
    this.#footKey = key;
    for (const step of FOOT_STEPS) foot.classList.toggle(step, false);
    foot.classList.toggle('wrap', false);
    if (!text || !foot.clientWidth || typeof document.createRange !== 'function') return;
    const lines = (): number => {
      const range = document.createRange();
      range.selectNodeContents(foot);
      return new Set([...range.getClientRects()].map(box => Math.round(box.top))).size;
    };
    for (const step of FOOT_STEPS) { if (lines() <= 1) return; foot.classList.toggle(step, true); }
    // Even the smallest takes two: two lines, held sideways too, where the foot is otherwise one (the credit is not cut), unless that second
    // line leaves the ladder too short to be drawn at all (Light in Japanese at 568 x 320: 75 px): one line then, cut at its end.
    if (lines() > 1) {
      foot.classList.toggle('wrap', true);
      if (this.#body.clientHeight < MIN_PAINT) foot.classList.toggle('wrap', false);
    }
  }

  /** The summary gone (its set not there): its figures and verdict, never the range chips. */
  #summaryOff(): void { this.#summary.hidden = true; this.#within.textContent = ''; this.#whose.textContent = ''; this.#ratio.textContent = ''; }

  /** Nothing to draw: the reason, in the middle, and no summary. */
  #empty(why: string): void {
    const ctx = this.#ctx, p = this.#palette, W = this.#w, H = this.#h;
    this.#summaryOff(); this.#pulse.hidden = true; this.#frame = null;
    this.#foot.textContent = '';
    ctx.fillStyle = p.muted; ctx.font = `13px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const words = why.split(' '), lines: string[] = [];
    let line = '';
    for (const word of words) { const next = line ? `${line} ${word}` : word; if (line && ctx.measureText(next).width > W - 48) { lines.push(line); line = word; } else line = next; }
    if (line) lines.push(line);
    lines.forEach((text, i) => ctx.fillText(text, W / 2, H / 2 + (i - (lines.length - 1) / 2) * 18));
  }

  /** The price axis: nice prices every so often, and faint lines across. */
  #paintGrid(ctx: CanvasRenderingContext2D, p: Palette, price: number, lo: number, hi: number, span: number, yOf: (pr: number) => number, xR: number, W: number): void {
    const labelStep = niceStep(2 * span, 8);
    ctx.font = NUM_FONT; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillStyle = p.panel; ctx.fillRect(xR, 0, W - xR, this.#h);
    ctx.strokeStyle = p.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(xR + 0.5, 0); ctx.lineTo(xR + 0.5, this.#h); ctx.stroke();
    for (let q = Math.ceil(lo / labelStep) * labelStep; q <= hi; q += labelStep) {
      const y = Math.round(yOf(q)) + 0.5;
      if (Math.abs(y - yOf(price)) < 14) continue;
      ctx.globalAlpha = 0.35; ctx.strokeStyle = p.line; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(xR, y); ctx.stroke();
      ctx.globalAlpha = 1; ctx.fillStyle = p.muted; ctx.fillText(fmtPrice(q), W - 6, y);
    }
  }

  /**
   * The two mountains: from the price outward, everything that would be liquidated if price got that far (shorts above, longs below), as
   * a filled shape brightening away from the axis and a glowing edge. `alone`: take profits, their edge alone, dashed, never filled, in the
   * colours of what they do; `beside`: take profits beside the levels (a line of their own over the levels' mountains, a little thinner).
   */
  #paintMountains(ctx: CanvasRenderingContext2D, p: Palette, prof: LiqProfile, step: number, price: number, yOf: (pr: number) => number, xR: number, plotW: number, mid: number, scale?: number, alone = this.#takesAlone(), beside = false, narrow = false): void {
    const maxCum = Math.max(scale ?? prof.maxCum, 1), xOf = (cum: number): number => xR - Math.min(1, cum / maxCum) * plotW * 0.94;
    for (const side of ['short', 'long'] as const) {
      const color = this.#color(p, side, alone), cum = side === 'short' ? prof.cumShort : prof.cumLong;
      const points: [number, number][] = [[xR, mid]];
      const n = cum.length;
      if (side === 'short') {
        for (let r = 0; r < n; r++) { const top = (prof.row0 + r + 1) * step; if (top > price && cum[r]! >= 0) points.push([xOf(cum[r]!), yOf(top)]); }
      } else {
        for (let r = n - 1; r >= 0; r--) { const bottom = (prof.row0 + r) * step; if (bottom < price && cum[r]! >= 0) points.push([xOf(cum[r]!), yOf(bottom)]); }
      }
      if (points.length < 2) continue;
      const last = points[points.length - 1]!;
      ctx.save();
      const fill = ctx.createLinearGradient(xR, 0, xR - plotW, 0);
      fill.addColorStop(0, rgba(color, 0.03)); fill.addColorStop(0.55, rgba(color, p.dark ? 0.16 : 0.12)); fill.addColorStop(1, rgba(color, p.dark ? 0.34 : 0.26));
      ctx.beginPath(); ctx.moveTo(xR, mid);
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.lineTo(xR, last[1]); ctx.closePath();
      // Take profits: their edge alone, dashed, never filled (the map's column draws them so too).
      if (!alone) { ctx.fillStyle = fill; ctx.fill(); }
      if (alone) ctx.setLineDash(TAKE_DASH as number[]);
      ctx.beginPath(); ctx.moveTo(points[0]![0], points[0]![1]);
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.strokeStyle = rgba(color, 0.95); ctx.lineWidth = beside ? 1.8 : 1.6; ctx.lineJoin = 'round';
      // No glow in a narrow column (Sol, review 2026-11-29): its edge is all it needs.
      ctx.shadowColor = rgba(color, p.dark ? 0.75 : 0.45); ctx.shadowBlur = narrow ? 0 : beside ? 4 : 8;
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Whether the levels are take profits on alone (drawn as take profits, the buys below the price in the rising colour). */
  #takesAlone(): boolean { return this.hub.liqLevels.levels?.kind === 'takes'; }
  /** A side's colour: the longs' (below the price) the falling colour, the shorts' the rising one; take profits the other way round. */
  #color(p: Palette, side: 'long' | 'short', alone = this.#takesAlone()): string { return (side === 'long') !== alone ? p.candleDown : p.candleUp; }

  /**
   * The milestones: at round distances from the price, a faint line and what would be liquidated getting there, shorts above and longs
   * below, on the left where the mountains reach. Returns the boxes it took, for the level labels to keep clear of, after `keepOut`'s (the
   * take profits' totals): a milestone that would lie under one of those is left out.
   */
  #paintMilestones(ctx: CanvasRenderingContext2D, p: Palette, usdStanding: LiqStanding, price: number, yOf: (pr: number) => number, plotW: number, x0 = 0, keepOut: Placed[] = [], alone = this.#takesAlone()): Placed[] {
    // What each milestone says, in the page's units (app/units.ts: in coins each bin over its own price).
    const s = standingSaid(usdStanding, inCoins());
    const placed: Placed[] = [...keepOut], used: number[] = [];
    ctx.save(); ctx.font = `600 10.5px ${SANS}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    for (const d of MILESTONES) {
      // Within an eighth of the range of the price there is rarely anything to say, and the labels would crowd the middle.
      if (d < this.#range / 8) continue;
      if (d > this.#range + 1e-9) break;
      const yUp = yOf(price * (1 + d)), yDown = yOf(price * (1 - d));
      if (Math.abs(yDown - yUp) / 2 < 22 || used.some(u => Math.abs(u - yUp) < 22)) continue;
      used.push(yUp);
      for (const side of ['short', 'long'] as const) {
        const y = side === 'short' ? yUp : yDown, color = this.#color(p, side, alone);
        if (keepOut.some(b => y - 9 < b.y1 && y + 9 > b.y0 && x0 + 6 < b.x1 + 4)) continue;
        const gone = side === 'short' ? standingBelow(s, 'short', price * (1 + d)) - standingBelow(s, 'short', price) : standingBelow(s, 'long', price) - standingBelow(s, 'long', price * (1 - d));
        ctx.globalAlpha = 0.5; ctx.strokeStyle = color; ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, Math.round(y) + 0.5); ctx.lineTo(plotW, Math.round(y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
        const tag = `${side === 'short' ? '+' : '−'}${pctText(d)}`, value = amount(Math.max(0, gone));
        ctx.font = `600 10.5px ${SANS}`; const wTag = ctx.measureText(tag).width;
        ctx.font = `700 11.5px ${SANS}`; const wVal = ctx.measureText(value).width;
        const w = wTag + wVal + 18, x = x0 + 6, top = y - 9;
        ctx.globalAlpha = p.dark ? 0.82 : 0.9; ctx.fillStyle = p.bg; this.#pill(ctx, x, top, w, 18, 9); ctx.fill();
        ctx.globalAlpha = 0.9; ctx.strokeStyle = rgba(color, 0.55); ctx.lineWidth = 1; this.#pill(ctx, x + 0.5, top + 0.5, w - 1, 17, 8.5); ctx.stroke();
        ctx.globalAlpha = 1; ctx.font = `600 10.5px ${SANS}`; ctx.fillStyle = p.muted; ctx.fillText(tag, x + 7, y);
        ctx.font = `700 11.5px ${SANS}`; ctx.fillStyle = color; ctx.fillText(value, x + 11 + wTag, y);
        placed.push({ y0: top, y1: top + 18, x1: x + w });
      }
    }
    ctx.restore();
    return placed;
  }

  /**
   * The levels: a bar per row out of the price axis (or a column's right edge), the strongest brighter at their tips; the largest few each side
   * named (`top`: three on the one ladder, fewer in narrow columns). The bars and which are named go by the dollars, `scale` the largest the
   * columns' one scale draws full (`reach` of the width); a name says its level in the page's units (app/units.ts: in coins from `standing`,
   * each bin over its own price).
   */
  #paintBars(ctx: CanvasRenderingContext2D, p: Palette, prof: LiqProfile, step: number, levels: LiqLevels, yOf: (pr: number) => number, xR: number, plotW: number, H: number, placed: Placed[],
    scale?: number, x0 = 0, standing: LiqStanding | null = null, top = 3, reachShare = 0.6, alone = this.#takesAlone()): void {
    const said = standing && inCoins() ? standingSaid(standing, true) : null;
    const maxLevel = Math.max(scale ?? prof.maxLevel, 1), reach = plotW * reachShare;
    const lenOf = (v: number): number => Math.max(1.5, Math.min(1, Math.pow(v / maxLevel, 0.75)) * reach);
    const grads = {
      long: this.#barGradient(ctx, this.#color(p, 'long', alone), xR, reach), short: this.#barGradient(ctx, this.#color(p, 'short', alone), xR, reach),
    };
    const best: Record<'long' | 'short', { r: number; v: number }[]> = { long: [], short: [] };
    ctx.save();
    for (let r = 0; r < prof.long.length; r++) {
      const a = (prof.row0 + r) * step, y0 = yOf(a + step), y1 = yOf(a);
      if (y1 < 0 || y0 > H) continue;
      const h = Math.max(1, y1 - y0 - 1);
      for (const side of ['long', 'short'] as const) {
        const v = side === 'long' ? prof.long[r]! : prof.short[r]!;
        if (v <= 0) continue;
        const len = lenOf(v);
        if (alone) {
          // Take profits on alone: dashed, as their curve.
          ctx.globalAlpha = 0.95; ctx.strokeStyle = this.#color(p, side, alone); ctx.lineWidth = h; ctx.setLineDash(TAKE_DASH as number[]); ctx.lineDashOffset = 0;
          ctx.beginPath(); ctx.moveTo(xR, y0 + h / 2); ctx.lineTo(xR - Math.max(3, len), y0 + h / 2); ctx.stroke(); ctx.setLineDash([]);
        } else {
          ctx.fillStyle = grads[side]; ctx.globalAlpha = 1;
          this.#pill(ctx, xR - len, y0, len, h, Math.min(2, h / 2)); ctx.fill();
        }
        best[side].push({ r, v });
      }
    }
    // The largest levels, named beside their bars' tips (and marked when one position holds at least half of the level).
    ctx.textBaseline = 'middle';
    for (const side of ['long', 'short'] as const) {
      const color = this.#color(p, side, alone);
      const topN = best[side].sort((a, b) => b.v - a.v).slice(0, top).filter(b => b.v >= maxLevel * 0.2);
      for (const { r, v } of topN) {
        const a = (prof.row0 + r) * step, y = (yOf(a) + yOf(a + step)) / 2, len = lenOf(v);
        const one = binsIn(levels, side, a, a + step).top >= v * 0.5;
        const text = `${one ? '◆ ' : ''}${amount(said ? Math.max(0, standingBelow(said, side, a + step) - standingBelow(said, side, a)) : v)}`;
        ctx.font = `700 11.5px ${SANS}`;
        const w = ctx.measureText(text).width + 14, x = Math.max(x0 + 4, xR - len - w - 6), boxTop = y - 10;
        if (x + w > xR + 2 || placed.some(b => boxTop < b.y1 && boxTop + 20 > b.y0 && x < b.x1 + 4)) continue;
        ctx.shadowColor = rgba(color, p.dark ? 0.6 : 0.35); ctx.shadowBlur = 10;
        ctx.fillStyle = p.panel; ctx.globalAlpha = 0.95; this.#pill(ctx, x, boxTop, w, 20, 10); ctx.fill();
        ctx.shadowBlur = 0; ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 1.2; this.#pill(ctx, x + 0.5, boxTop + 0.5, w - 1, 19, 9.5); ctx.stroke();
        ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.fillText(text, x + 7, y + 0.5);
        placed.push({ y0: boxTop, y1: boxTop + 20, x1: x + w });
      }
    }
    ctx.restore();
  }

  #barGradient(ctx: CanvasRenderingContext2D, color: string, xR: number, reach: number): CanvasGradient {
    const g = ctx.createLinearGradient(xR, 0, xR - reach, 0);
    g.addColorStop(0, rgba(color, 0.55)); g.addColorStop(0.6, rgba(color, 0.85)); g.addColorStop(1, rgba(color, 1));
    return g;
  }

  /** The price: a line across, its tag on the axis, and the pulse that says it is live. */
  #paintPrice(ctx: CanvasRenderingContext2D, p: Palette, price: number, mid: number, xR: number, W: number): void {
    ctx.save();
    ctx.strokeStyle = rgba(p.text, 0.65); ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(xR, Math.round(mid) + 0.5); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = p.text; this.#pill(ctx, xR + 3, mid - 10, W - xR - 6, 20, 4); ctx.fill();
    ctx.fillStyle = p.bg; ctx.font = `700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(fmtPrice(price), xR + (W - xR) / 2, mid + 0.5);
    ctx.restore();
    this.#pulse.style.transform = `translate(${xR - 2}px, ${mid}px)`;
  }

  /**
   * What a finger reads at its price in one set: the way there, the level itself, the take profits on the way there (`ts`, beside the curve),
   * and the same distance the other way, as the figures of its box (`probeBoxLines`) and its edge colour at the finger's height (null off the
   * ladder). Draws the line across and the price's tag on the axis where `decorate`.
   */
  #probeReading(ctx: CanvasRenderingContext2D, p: Palette, s: LiqStanding, levels: LiqLevels, prof: LiqProfile, step: number, price: number, yOf: (pr: number) => number, xR: number, W: number, H: number,
    set: Pick<LiqSet, 'partStandings'> = this.hub.liqLevels, decorate = true, ts: LiqStanding | null = null, alone = this.#takesAlone()): { facts: ProbeFacts; color: string; y: number } | null {
    const at = this.#probe!, y = yOf(at);
    if (y < 0 || y > H) return null;
    const side = at >= price ? 'short' : 'long', color = this.#color(p, side, alone), d = Math.abs(at - price);
    // What the box says, in the page's units (app/units.ts: in coins the standing, the levels and the parts each bin over its own price).
    const coins = inCoins(), cs = standingSaid(s, coins);
    const way = side === 'short' ? standingBelow(cs, 'short', at) - standingBelow(cs, 'short', price) : standingBelow(cs, 'long', price) - standingBelow(cs, 'long', at);
    const other = side === 'short' ? standingBelow(cs, 'long', price) - standingBelow(cs, 'long', price - d) : standingBelow(cs, 'short', price + d) - standingBelow(cs, 'short', price);
    const r = Math.floor(at / step) - prof.row0, a = (prof.row0 + r) * step;
    const level = r < 0 || r >= prof.long.length ? 0 : !coins ? (side === 'long' ? prof.long[r]! : prof.short[r]!) : Math.max(0, standingBelow(cs, side, a + step) - standingBelow(cs, side, a));
    // The take profits on the way there: above the price the sells of longs, below the buys of shorts (their sides held swapped, as drawn).
    const tcs = ts ? standingSaid(ts, coins) : null;
    const takes = tcs ? Math.max(0, side === 'short' ? standingBelow(tcs, 'short', at) - standingBelow(tcs, 'short', price) : standingBelow(tcs, 'long', price) - standingBelow(tcs, 'long', at)) : null;
    // The largest one is the one with the most dollars, said in the page's units (`binsIn`'s `said`).
    const { positions, top } = binsIn(levels, side, a, a + step, coins ? levelsInCoins(levels) : levels);
    // The line across and the price's tag on the axis, once a frame (`decorate`: the first column that reads draws them).
    if (decorate) {
      ctx.save();
      ctx.strokeStyle = p.ui; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(xR, Math.round(y) + 0.5); ctx.stroke();
      ctx.fillStyle = p.ui; this.#pill(ctx, xR + 3, y - 10, W - xR - 6, 20, 4); ctx.fill();
      ctx.fillStyle = p.bg; ctx.font = `700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(fmtPrice(at), xR + (W - xR) / 2, y + 0.5);
      ctx.restore();
    }
    // What it says is `probeBoxLines`'s from these figures; Liq + stops gives each total with its two parts under it.
    const held = levels.kind === 'both' ? set.partStandings() : null, parts = held ? partsSaid(held, coins) : null;
    return { facts: { kind: levels.kind, side, at, price, way, other, level, lo: a, hi: a + step, positions, top, parts, takes }, color, y };
  }

  #pill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), Math.max(0, Math.min(r, w / 2, h / 2)));
    else ctx.rect(x, y, w, h);
  }
}

