/**
 * The phone Liq tab's buttons (Karl, 2026-11-29: "all the options visible, immediately evident, and if you click, they immediately show
 * up"): whose levels, as a grid of six (one group of traders, or two or three side by side), and what they are (liquidations, stops, take
 * profits, and liquidations beside stops). They read and write the page's one choice (`LiqLevelSettings`) through the Levels control's own
 * presses (`pressGroup`, `pressSplit`, `pressPart`), so a button and the Levels control never disagree; every saved choice lights exactly
 * one cell (`chipState`), and what a phone draws for it is `phoneColumns`. Pure, tested in tests/app-liq-chips.test.mts.
 */
import { splitFor, traderSplit, type LiqGroup, type LiqLevelSettings, type LiqPart, type LiqSplit, type TraderSplit } from './liq-url.ts';
import { effectiveView, splitPair, type LiqChoice, type LiqView } from './liq-view.ts';
import { pressGroup, pressPart, pressSplit, shownChoice } from './levels-control.ts';

/** A cell of the grid: one group of traders (the first row), or a split of traders (the second): Everyone | +PnL, +PnL | −PnL, all three. */
export type WhoCell = LiqGroup | TraderSplit;
export const WHO_CELLS: readonly WhoCell[] = ['all', 'profitable', 'losing', 'groups', 'pnl', 'cohorts'];
export const isGroupCell = (cell: WhoCell): cell is LiqGroup => cell === 'all' || cell === 'profitable' || cell === 'losing';
/** A button of the kinds' row: a kind (a switch), or Liquidations | Stops (`kinds`, a split of the two). */
export type WhatChip = LiqPart | 'kinds';
export const WHAT_CHIPS: readonly WhatChip[] = ['liq', 'stops', 'takes', 'kinds'];

/**
 * The split a phone draws for a choice: none without Plus; Liquidations | Stops while both kinds are on (`splitFor`), else none (the split is
 * kept and comes back with the kind, as everywhere); a split of traders whatever kinds are on, take profits alone included: on the phone the
 * columns stay when liquidations and stops are both switched off, each column then its traders' take profits (Karl's way through the tab:
 * the two groups side by side, then the take profits, then liquidations off). The map's column draws take profits alone as one (`splitFor`).
 */
export function phoneSplit(s: LiqChoice, member: boolean): LiqSplit {
  if (!member) return 'none';
  const split = s.split ?? 'none';
  return traderSplit(split) ? split : splitFor(split, s);
}

/**
 * The columns a phone draws, left to right: the one view (the free view without Plus), Liquidations | Stops of the chosen traders (take
 * profits with the left one, as on the map), or a split of traders, each column a group of its own with the kinds that are on and its own
 * take profits (each group's own: under Everyone | +PnL too, where the map's column gives them to the left column alone).
 */
export function phoneColumns(s: LiqChoice, member: boolean): LiqView[] {
  const split = phoneSplit(s, member);
  if (split === 'none') return [effectiveView({ ...s, split: 'none' }, member)];
  if (split === 'kinds') { const pair = splitPair(s, true)!; return [pair.left, pair.right]; }
  const of = (group: LiqGroup): LiqView => ({ liq: s.liq, stops: s.stops, takes: s.takes, group });
  return split === 'groups' ? [of('all'), of('profitable')] : split === 'pnl' ? [of('profitable'), of('losing')] : [of('all'), of('profitable'), of('losing')];
}

/**
 * The set the summary above the columns weighs: everyone's under a split of traders (the groups add up to it), else the first column's (the
 * one view, or the liquidations of Liquidations | Stops).
 */
export function phoneSummaryView(s: LiqChoice, member: boolean): LiqView {
  const cols = phoneColumns(s, member), first = cols[0]!;
  return traderSplit(phoneSplit(s, member)) ? { liq: first.liq, stops: first.stops, takes: first.takes, group: 'all' } : first;
}
/** Everything the tab draws for a choice: its columns and its summary's set (liq-view.ts `setPhoneDrawn`: their snapshots count for the candles). */
export const phoneDrawnViews = (s: LiqChoice, member: boolean): LiqView[] => [...phoneColumns(s, member), phoneSummaryView(s, member)];

/** What the buttons show for a choice: the lit cell (what is drawn), each kind's switch, and Liquidations | Stops drawn, kept or not chosen. */
export interface ChipState {
  who: WhoCell;
  kinds: Record<LiqPart, boolean>;
  /** `kept`: chosen, not drawn while a kind it needs is off (it comes back with the kind). */
  kindsSplit: 'on' | 'kept' | 'off';
}
export function chipState(s: LiqChoice, member: boolean): ChipState {
  const shown = shownChoice(s, member), split = phoneSplit(s, member), saved = member ? s.split ?? 'none' : 'none';
  return {
    who: traderSplit(split) ? split : shown.group,
    kinds: { liq: shown.liq, stops: shown.stops, takes: shown.takes },
    kindsSplit: split === 'kinds' ? 'on' : saved === 'kinds' ? 'kept' : 'off',
  };
}

/** Whether a button is part of Plus: everything but everyone's liquidations. */
export const paidCell = (cell: WhoCell): boolean => cell !== 'all';
export const paidChip = (chip: WhatChip): boolean => chip !== 'liq';

/** What a press does: a change of the choice, the presentation of Plus (a paid button without it: nothing changes), or nothing (the last kind on). */
export type ChipPress = { change: Partial<LiqLevelSettings> } | 'plus' | 'last';

/**
 * A cell pressed: a group as the Levels control's Traders does (it ends a split of traders; Liquidations | Stops stays, both its columns
 * being that group's), or a split of traders with the kinds that are on, take profits alone included (`phoneSplit`), in place of any split.
 */
export function pressWho(s: LiqChoice, cell: WhoCell, member: boolean): ChipPress {
  if (isGroupCell(cell)) return pressGroup(s, cell, member);
  if (!member) return 'plus';
  return { change: { split: cell } };
}

/**
 * A kind pressed: its switch, as the Levels control's (one kind always stays on). Liquidations | Stops pressed: drawn, it goes (one column);
 * otherwise it comes, with both kinds on, as the Levels control's Split does, in place of a split of traders.
 */
export function pressWhat(s: LiqChoice, chip: WhatChip, member: boolean): ChipPress {
  if (chip !== 'kinds') return pressPart(s, chip, member);
  if (!member) return 'plus';
  return phoneSplit(s, member) === 'kinds' ? { change: { split: 'none' } } : pressSplit(s, 'kinds', member);
}

/**
 * What the tab keeps loaded while it shows (liq-view.ts `liveAsk`'s `warm`): every group's liquidations, stops and take profits, so a
 * button pressed draws at once instead of waiting for its file (about 60 KB compressed per snapshot, read only while the tab shows).
 */
export const WARM_VIEWS: readonly LiqView[] = Object.freeze((['all', 'profitable', 'losing'] as const).map(group => Object.freeze({ liq: true, stops: true, takes: true, group })));
