// Who owns `production_items.views` when two sources disagree.
//
// SC can't see views on LinkedIn / Facebook / IG feed / Threads / YT community
// posts, so those rows carry a likes-multiplier estimate (view-estimator.ts).
// sprout-metrics-sync overwrites them with Sprout's owner-side impressions and
// stamps views_source='sprout'. The hourly SC paths (performance-decay,
// account-content-sync) must then stop writing their estimate over the real
// number — but likes/comments from SC still flow, and real SC view counts
// (reels, TikTok, YouTube) are unaffected because Sprout never claims those.
//
// Done in SQL (CASE on the row's own views_source) so callers don't need an
// extra SELECT before every update.

import { sql, type SQL } from "drizzle-orm";
import { productionItems } from "@/lib/db/schema";

export const SPROUT_VIEWS_SOURCE = "sprout";

/**
 * The `.set()` fragment for a views write. Estimated views become a CASE that
 * keeps a Sprout-sourced value; real views are written as-is; null writes
 * nothing.
 */
export function viewsPatch(derived: { views: number | null; estimated: boolean }):
  | Record<string, never>
  | { views: number | SQL; viewsEstimated: boolean | SQL } {
  if (derived.views == null) return {};
  if (!derived.estimated) return { views: derived.views, viewsEstimated: false };
  return {
    views: sql`CASE WHEN ${productionItems.viewsSource} = ${SPROUT_VIEWS_SOURCE} THEN ${productionItems.views} ELSE ${derived.views}::integer END`,
    viewsEstimated: sql`CASE WHEN ${productionItems.viewsSource} = ${SPROUT_VIEWS_SOURCE} THEN false ELSE true END`,
  };
}
