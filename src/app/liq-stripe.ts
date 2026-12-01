/**
 * The liquidation stripe right of the live edge, apart from the pane that places it (panes/heat-pane.ts `#paintLiquidationLevels`): its lanes
 * painted from the source and, under a split, from the right set (`stripePlan`), each lane's rows kept from frame to frame by its set's key,
 * and what was painted, which is all the pane registers for its hover box and captions (`StripePainted`); and the words of the note under
 * the legend (`stripeNote`). The tests paint it on a recording context, so what they check is what the map draws.
 */
import { laneRows, leftSet, paintLiqStripe, stripeLanes, type Lane, type LaneRows, type LiqLevelsSource, type LiqSet } from './liq-levels.ts';
import { splitLanes, type StripePlan } from './liq-split.ts';
import { groupTitle, narrowView, type LiqPair, type LiqView } from './liq-view.ts';
import { groupNoteParts, liqNote, liqWhy, ofGroup } from './liq-words.ts';
import { fitText } from './text-fit.ts';
import { PLATE_H } from './map-top.ts';
import { t } from './i18n.ts';
import type { View } from './view.ts';

/** Each lane's rows as last painted (the levels', the take profits', a split's right set's), kept while their keys hold (`laneRows`). */
export interface StripeHeld { levels: LaneRows | null; takes: LaneRows | null; right: LaneRows | null }
/** The colours the stripe is painted in (the pane's palette). */
export interface StripeColors { candleUp: string; candleDown: string; text: string; muted: string; bg: string }
/**
 * A caption over a lane: its words (none for a lane that only says it is out of date: the one lane of no split, which the column's button names),
 * whether its sample is dashed (take profits), and whether what the lane draws is out of date (older than `OLD_MS`: a line under the words).
 */
export interface LaneCaption { lane: Lane; words: string; dashed: boolean; old: boolean }
/**
 * What the stripe painted this frame: the left set's lanes (the levels' and the take profits'), with the group each reading names and the set
 * the levels' lane was painted from where it is not the source (the profitable traders beside everyone else: `leftSet`); a split's right
 * lane with the set it was painted from; the captions under a split; and, without one, the take profits' lane for their own caption.
 */
export interface StripePainted {
  lanes: { levels: Lane; takes: Lane | null; whose: string | null; takesWhose: string | null; set: LiqSet | null } | null;
  right: { lane: Lane; set: LiqSet; whose: string | null } | null;
  captions: LaneCaption[] | null;
  takesLane: Lane | null;
}

/** The left lane's set: the source's own, or under a split drawn as two lanes the left column's (`leftSet`). */
const leftLaneSet = (src: LiqLevelsSource, plan: StripePlan, pair: LiqPair | null): LiqSet => plan.two && pair ? leftSet(src, pair) : src;
/** Whether the stripe stands this frame: the left set ready, or (a split of traders) the right set drawn on its own. */
export function stripeStands(src: LiqLevelsSource, plan: StripePlan, pair: LiqPair | null = null): boolean {
  const right = plan.two ? src.right : null, left = leftLaneSet(src, plan, pair);
  return (!!left.levels && left.state === 'ready') || (plan.standalone && !!right?.levels && right.state === 'ready');
}

/**
 * Paints the stripe from the live edge `x0` to the plot's right edge `pw` and says what it painted, or null where nothing stands or the live
 * edge leaves no room. The take profits are a lane of their own by the live edge, dashed, never added to the levels (they sit on the other side
 * of the price), except where the liquidation column draws their curve (`takesInColumn`: the lane is asked for then by its own switch,
 * `takesLane`); the levels' lane is the one beside the liquidation column, whose curve sums them. A split drawn as two lanes: the left set's
 * lane, then the right set's beside the column, in the column's order. `held` keeps each lane's rows from frame to frame (updated in place).
 */
export function paintStripe(ctx: CanvasRenderingContext2D, o: { src: LiqLevelsSource; plan: StripePlan; pair: LiqPair | null; x0: number; pw: number; ph: number; view: View; colors: StripeColors; held: StripeHeld; takesInColumn?: boolean; fixed?: boolean }): StripePainted | null {
  const { src, plan, pair, x0, pw, ph, view: v, colors: p, held, fixed } = o;
  if (!stripeStands(src, plan, pair) || x0 >= pw - 8) return null;
  // The levels' lane from the left set, which is the source but under the profitable traders beside everyone else drawn as two lanes; the take
  // profits' lane is always the source's own (everyone's under a split of traders: `stripePlan` captions it so).
  const left = leftLaneSet(src, plan, pair), own = left === src;
  const levels = left.levels, leftReady = !!levels && left.state === 'ready', right = plan.two ? src.right : null, rightReady = !!right?.levels && right.state === 'ready';
  // No lane of take profits where the liquidation column draws their curve (`takesInColumn`, the pane's `#takesInColumn`; Karl, 2026-11-30).
  const takes = !o.takesInColumn && leftReady && !!src.levels && src.state === 'ready' && src.takesState === 'ready' ? src.takes : null;
  const lanes: { levels: Lane; takes: Lane | null; right: Lane | null } = plan.two ? (({ left, takes: tl, right: rl }) => ({ levels: left, takes: tl, right: rl }))(splitLanes(x0, pw, !!takes)) : { ...stripeLanes(x0, pw, !!takes), right: null };
  const painted: StripePainted = { lanes: null, right: null, captions: null, takesLane: null };
  if (levels && leftReady) {
    const rowsOf = own ? src : { key: () => left.key(), takesKey: () => '', taken: () => left.taken(), takesTaken: () => null };
    const { rows, heat, fixed: fixedLane } = held.levels = laneRows(rowsOf, 'levels', levels, v, ph, held.levels, fixed);
    // Take profits on alone are the levels: drawn as they are beside the others (dashed, buys below in the rising colour), the full width.
    const alone = levels.kind === 'takes';
    paintLiqStripe(ctx, v, lanes.levels.x0, lanes.levels.x1, ph, rows, heat, alone ? { long: p.candleUp, short: p.candleDown, text: p.text, muted: p.muted, bg: p.bg }
      : { long: p.candleDown, short: p.candleUp, text: p.text, muted: p.muted, bg: p.bg }, alone, fixedLane);
    if (takes && lanes.takes) {
      const tk = held.takes = laneRows(src, 'takes', takes, v, ph, held.takes);
      // By what the orders do: the take profits of shorts are buys (below the price, the rising colour), those of longs sells.
      paintLiqStripe(ctx, v, lanes.takes.x0, lanes.takes.x1, ph, tk.rows, tk.heat, { long: p.candleUp, short: p.candleDown, text: p.text, muted: p.muted, bg: p.bg }, true);
    }
    painted.lanes = { levels: lanes.levels, takes: lanes.takes, whose: plan.whose[0], takesWhose: plan.takesWhose, set: own ? null : left };
  }
  // The right lane, from its own set, on its own colour scale; its rows kept by the set's key, which names its view (its group) and the
  // family of its orders, so a lane of one group never shows another's rows.
  if (lanes.right && right?.levels && rightReady) {
    const rr = held.right = laneRows({ key: () => right.key(), takesKey: () => '', taken: () => right.taken(), takesTaken: () => null }, 'levels', right.levels, v, ph, held.right, fixed);
    paintLiqStripe(ctx, v, lanes.right.x0, lanes.right.x1, ph, rr.rows, rr.heat, { long: p.candleDown, short: p.candleUp, text: p.text, muted: p.muted, bg: p.bg }, false, rr.fixed);
    painted.right = { lane: lanes.right, set: right, whose: plan.whose[1] };
  }
  if (pair) {
    // Under a split every lane painted says what it holds (`stripePlan`): whose take profits, the liquidations' and the stops' lanes (whose,
    // where not everyone's), everyone's and the profitable traders' lanes, or everyone's levels alone beside a column too narrow to split. A
    // lane with nothing painted has no caption (the note under the legend says why).
    const [leftWords, rightWords] = plan.captions, lanesOf = painted.lanes;
    painted.captions = [
      ...(lanesOf?.takes && plan.takes ? [{ lane: lanesOf.takes, words: plan.takes, dashed: true, old: src.takesOutOfDate() }] : []),
      ...(lanesOf && leftWords ? [{ lane: lanesOf.levels, words: leftWords, dashed: false, old: (lanesOf.set ?? src).outOfDate() }] : []),
      ...(painted.right && rightWords ? [{ lane: painted.right.lane, words: rightWords, dashed: false, old: painted.right.set.outOfDate() }] : []),
    ];
  } else {
    // No split: the take profits' lane has its caption (heat-pane.ts), and the levels' lane, which the column's button names, says only that it
    // is out of date where it is (Karl, 2026-11-24: the message belongs on the lanes, not only in the column's heading).
    painted.takesLane = painted.lanes?.takes ?? null;
    const left = painted.lanes;
    painted.captions = [
      ...(left?.takes ? [{ lane: left.takes, words: t('Take profits'), dashed: true, old: src.takesOutOfDate() }] : []),
      ...(left && src.outOfDate() ? [{ lane: left.levels, words: '', dashed: false, old: true }] : []),
    ];
    if (!painted.captions.length) painted.captions = null;
  }
  return painted;
}

/**
 * The note under the legend while the levels are on (before the candles' warning): what they are, whose, when they stood and what is missing
 * (`liqNote`), or why nothing stands (`liqWhy`). Under a split of liquidations beside stops it says both, and when their orders stood.
 * Beside the profitable traders' lane (Sol, review 2026-11-19) it is composed from both sets drawn: everyone's note, its "as of" and, where
 * their lane has nothing, its reason named by group; then the profitable traders' own times and status (`groupNoteParts`), named too. Where
 * both groups' times agree and nothing is missing, it says what it said before.
 */
export function stripeNote(src: LiqLevelsSource, view: LiqView, pair: LiqPair | null, plan: StripePlan): string {
  const levels = src.levels, both = pair?.split === 'kinds' ? narrowView(pair) : null, ready = !!levels && src.state === 'ready', right = plan.two ? src.right : null;
  const why = (): string => liqWhy(src, src.asOfs().liq) || t('Liquidation levels are loading.');
  if (plan.standalone && right) {
    // The left lane from a set of its own (the +PnL traders beside everyone else): its own times and status too, named, as the right lane's.
    const all = groupTitle(view.group), head = levels && ready ? liqNote(src, view, levels.asOf, all) : ofGroup(all, why()), left = pair ? leftSet(src, pair) : src;
    const times = ready ? src.asOfs() : { liq: null, orders: null };
    return [head, ...(left !== src ? groupNoteParts(left, times) : []), ...groupNoteParts(right, times)].join(' · ');
  }
  const said = both ? { ...src.setOf(both), takesState: src.takesState, attribution: () => src.attribution() } : src;
  return levels && ready ? liqNote(said, both ?? view, levels.asOf) : why();
}

/**
 * The note's lines in `room` px (`measure` the width of words): whole parts (" · " between them) on each line as far as they go, then the
 * next line, at most `most` lines (the last holding the rest); a part wider than the room alone ends in "…". Two groups' times can need
 * more than the two lines the note used to have (the second line was cut short).
 */
export function noteLines(measure: (words: string) => number, note: string, room: number, most = 4): string[] {
  const lines: string[] = [];
  let line = '';
  for (const part of note.split(' · ')) {
    const next = line ? `${line} · ${part}` : part;
    if (!line || measure(next) <= room) line = next; else { lines.push(line); line = part; }
  }
  if (line) lines.push(line);
  if (lines.length > most) lines.splice(most - 1, lines.length, lines.slice(most - 1).join(' · '));
  return lines.map(l => fitText(measure, l, room));
}

/**
 * How many lines the note under the legend may take on a plot `ph` tall whose note starts at `under`: what leaves room below it for the
 * stripe's captions (three at most, `PLATE_H` + 2 px each), two at least (as the note always had) and four at most (Sol, review 2026-11-19: on
 * a 138 px phone map a four-line note pushed the last caption under the time axis). The "depth recorded from" note, which took a line here
 * until 2026-11-26, is the legend's last row, so `under` already counts it.
 */
export function noteMostLines(ph: number, under: number): number {
  return Math.max(2, Math.min(4, Math.floor((ph - under - 3 - 3 * (PLATE_H + 2)) / 13)));
}

/**
 * The note under the legend laid out in `room` px: its lines (`noteLines`, at most `noteMostLines`) and their top, `under` the legend. Never
 * down to `foot`, what stands at the map's foot (the volume strip's names, `stripNamesTop`, or the plot's bottom): there it takes fewer lines,
 * one at least (a phone held sideways, 844 x 207, 2026-11-19: on its 138 px plot the second line ran under "Binance 15m candles"). Lines are
 * 13 px apart and 12 px tall; where even the first reaches the foot, the strip leaves the name under it out (`StripDraw.clear`).
 */
export function layNote(measure: (words: string) => number, note: string, room: number, o: { ph: number; under: number; foot: number }): { lines: string[]; top: number } {
  const top = o.under, most = noteMostLines(o.ph, o.under), fit = Math.max(1, Math.floor((o.foot - top + 1) / 13));
  return { lines: noteLines(measure, note, room, Math.min(most, fit)), top };
}
