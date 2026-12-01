/**
 * Where Liquidation levels reads its file, and its setting (kept apart so the store and the toolbar can read them without loading the
 * feature's code).
 */

/**
 * What the levels show (one choice for the whole page: the map's stripe and column, the phone's Liq tab, the Depth pane's history): three
 * kinds, each a switch of its own (the liquidation levels, the stop orders, the take-profit orders), at least one of them on, and whose
 * liquidations (every position, HyperTracker's profitable traders', or everyone else's: `LiqGroup`). The curve adds up the liquidations and
 * the stops that are on; take profits are drawn beside it, or, on alone, as a curve of their own. Everything but liquidations of all traders
 * is Plus.
 */
export type LiqPart = 'liq' | 'stops' | 'takes';

/**
 * The service's live levels (2026-11-24): MarketLens's stream read every 5 minutes, with HyperTracker's groups and margin modes. A live file's
 * `asOf` is its `createdAt` (HyperTracker's lies 35 minutes before it), it says it is powered by both, and it is asked for again each minute
 * (a 304 while unchanged) instead of when HyperTracker's next snapshot can be there (`liq-schedule.ts`).
 */
export const LIVE_ATTRIBUTION = 'Powered by MarketLens and HyperTracker';
export const LIVE_ASK_MS = 60_000;
export const isLive = (l: { asOf: number; createdAt: number }): boolean => l.asOf === l.createdAt;
/**
 * Whose levels: every position (`all`); HyperTracker's profitable traders (`profitable`, +PnL: its four cohorts with a positive all-time perp
 * profit, the service's own files); or everyone else (`losing`, −PnL, Discord request of 2026-11-26): everyone's levels less the profitable
 * traders', worked out on the page bin by bin from the same snapshot's two files (`subtractLevels` in liq-levels.ts, `subtractParts` in
 * liq-history.ts), never from two snapshots and never drawn as everyone's where the profitable part is missing. In HyperTracker's snapshots
 * every position carries a PnL cohort (8 to 11 profitable, 12 to 15 not: none without one, checked 2026-11-26), so there it is exactly its
 * four cohorts with a negative all-time perp profit; in the live levels a wallet that opened since HyperTracker's newest snapshot counts here
 * too, as it counts outside the profitable traders. No file of its own is asked for.
 */
export type LiqGroup = 'all' | 'profitable' | 'losing';
/**
 * The liquidation column split in two (Plus, 2026-11-19): not at all; liquidations beside stops (`kinds`, on one dollar scale); everyone's
 * levels beside the profitable traders' (`groups`, each on its own scale); or the profitable traders' beside everyone else's (`pnl`,
 * 2026-11-27, Karl: "the profitable cohort side by side with the non-profitable cohort"), the two parts of everyone, on one dollar scale:
 * over 511 recorded snapshots the smaller part's largest bucket within ±20 % was never under a quarter of the larger's (median 0.72); or all
 * three (`cohorts`, 2026-11-27, Karl: "everyone and the profitable cohort and the not profitable cohort"), in the map's column only, on one
 * dollar scale (the two parts add up to everyone's bars).
 */
export type LiqSplit = 'none' | 'kinds' | 'groups' | 'pnl' | 'cohorts';
export const LIQ_PARTS: readonly LiqPart[] = ['liq', 'stops', 'takes'];
export const LIQ_GROUPS: readonly LiqGroup[] = ['all', 'profitable', 'losing'];
export const LIQ_SPLITS: readonly LiqSplit[] = ['none', 'kinds', 'groups', 'pnl', 'cohorts'];
/** A split of traders: everyone beside the +PnL traders, the +PnL traders beside everyone else, or all three (`cohorts`, 2026-11-27). */
export type TraderSplit = 'groups' | 'pnl' | 'cohorts';
/** Whether a split sets traders beside traders (each column a group of its own: Traders has no single choice under it), not kinds. */
export const traderSplit = (split: LiqSplit): split is TraderSplit => split === 'groups' || split === 'pnl' || split === 'cohorts';

/**
 * The Chart deck's Liquidation levels: whether they are drawn on the map, whether their own column stands beside the profile column, and what
 * they show (`liq`, `stops`, `takes`: at least one on; `group`; `split`). `fixed` uses fixed price references on the map stripe.
 */
export interface LiqLevelSettings { on: boolean; column: boolean; liq: boolean; stops: boolean; takes: boolean; group: LiqGroup; split: LiqSplit; fixed?: boolean }

/**
 * Whether a split can stand with these kinds: liquidations beside stops needs both on, a split of traders needs liquidations or stops (take
 * profits alone are never split). Any other split is none.
 */
export function splitFor(split: LiqSplit, kinds: { liq: boolean; stops: boolean }): LiqSplit {
  if (split === 'kinds') return kinds.liq && kinds.stops ? 'kinds' : 'none';
  if (traderSplit(split)) return kinds.liq || kinds.stops ? split : 'none';
  return 'none';
}

/**
 * A saved setting, checked, whichever form it was saved in (settings, a layout or a layouts file, a backup: all go through here). What a
 * save from before the feature lacks reads as on (new features start on). The three switches as saved, where at
 * least one is on; a save of one kind and a take-profit switch (before 2026-11-19) as that kind: `liq` liquidations, `stops` stops, `both`
 * the two, its take profits kept. A switch present in either form that is not a boolean, and anything else, a save from before the Plus
 * choices included, reads as the free view: liquidations of everyone, no take profits. Any other group value reads as everyone's (`all`).
 * The split as saved, whatever the kinds (none where it is absent or anything else): a kind it needs switched off draws the column as one
 * (`splitFor`, where the split is drawn) and keeps the split, which comes back with the kind (owner's rule, 2026-11-20: before it, every write
 * returned it to none here, so Stops off and on again lost Liquidations | Stops).
 */
export function readLiqLevels(saved: unknown): LiqLevelSettings {
  const s = saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
  const shown = { on: typeof s.on === 'boolean' ? s.on : true, column: typeof s.column === 'boolean' ? s.column : true, ...(s.fixed === true ? { fixed: true } : {}) };
  const group: LiqGroup = (LIQ_GROUPS as readonly unknown[]).includes(s.group) ? s.group as LiqGroup : 'all';
  const asked: LiqSplit = (LIQ_SPLITS as readonly unknown[]).includes(s.split) ? s.split as LiqSplit : 'none';
  const free: LiqLevelSettings = { ...shown, liq: true, stops: false, takes: false, group: 'all', split: 'none' };
  const kinds = (liq: boolean, stops: boolean, takes: boolean): LiqLevelSettings => ({ ...shown, liq, stops, takes, group, split: asked });
  // A switch that is present but not a boolean makes the whole choice malformed, in either form (Sol, review 2026-11-19: { liq: "invalid",
  // stops: true } read as stops; round 2: { kind: "stops", takes: "invalid" } still did); a missing one is off.
  if (LIQ_PARTS.some(part => part in s && typeof s[part] !== 'boolean')) return free;
  if ('liq' in s || 'stops' in s) {
    const liq = s.liq === true, stops = s.stops === true, takes = s.takes === true;
    return liq || stops || takes ? kinds(liq, stops, takes) : free;
  }
  const takes = s.takes === true;
  if (s.kind === 'liq') return kinds(true, false, takes);
  if (s.kind === 'stops') return kinds(false, true, takes);
  if (s.kind === 'both') return kinds(true, true, takes);
  return free;
}

/**
 * The levels service's public address: hlm-levels behind a Cloudflare tunnel (2026-11-01; on this site's own domain since 2026-11-22, the
 * hiverust.dev name serving the same files until older pages are gone). Empty would mean no service, and then the Chart deck has no
 * Liquidation levels button.
 */
export const LIQ_LEVELS_URL = 'https://levels.liquiditymapper.com/v1/btc/liquidations.json';

let read: { search: string; url: string } | null = null;

/**
 * The address in use: a local service may stand in while testing (`?levels=http://127.0.0.1:8790/v1/btc/liquidations.json`). Read again only
 * when the page's address changes: the map's layout asks for it with every frame.
 */
export function liqLevelsUrl(search: string = typeof location === 'undefined' ? '' : location.search): string {
  if (read?.search !== search) read = { search, url: urlFrom(search) };
  return read.url;
}

/**
 * The Plus files beside the levels file (`…/v1/btc/liquidations.json` → `…/v1/plus/btc/…`), so a local stand-in (`?levels=`) answers for
 * them too; null when the levels file's address is not of that shape.
 */
export function plusUrls(levelsUrl: string): {
  groups: string; triggers: string; triggersGroups: string; groupsDay: (day: string) => string; triggersDay: (day: string) => string; triggersGroupsDay: (day: string) => string;
  rollup: { free: string; groups: string; triggers: string; triggersGroups: string };
} | null {
  const m = /^(.*)\/v1\/([a-z0-9]+)\/liquidations\.json$/.exec(levelsUrl);
  if (!m) return null;
  const base = `${m[1]}/v1/plus/${m[2]}`;
  return {
    groups: `${base}/liquidations-groups.json`, triggers: `${base}/triggers.json`, triggersGroups: `${base}/triggers-groups.json`,
    groupsDay: day => `${base}/liquidation-history-groups/${day}.json`, triggersDay: day => `${base}/trigger-history/${day}.json`,
    triggersGroupsDay: day => `${base}/trigger-history-groups/${day}.json`,
    rollup: { free: `${base}/liquidation-history-4h.json`, groups: `${base}/liquidation-history-groups-4h.json`, triggers: `${base}/trigger-history-4h.json`, triggersGroups: `${base}/trigger-history-groups-4h.json` },
  };
}

function urlFrom(search: string): string {
  const asked = new URLSearchParams(search).get('levels');
  if (asked) {
    try {
      const url = new URL(asked);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return url.href;
    } catch { /* not a URL: the configured address stands */ }
  }
  return LIQ_LEVELS_URL;
}
