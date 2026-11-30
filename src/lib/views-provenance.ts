import { POST_TYPE_VIEW_MULTIPLIERS } from "@/lib/services/view-estimator";
import { platformOf } from "@/lib/platform-url";

/**
 * Where a post's view count came from, for the marker + hover next to it:
 *   sprout    → ✓  real impressions from the account's own analytics (sprout-metrics-sync)
 *   estimated → ~  likes × a per-post-type multiplier (view-estimator.ts)
 *   public    → no marker; the platform's public count via Scrape Creators
 * Newsletters and other non-social posts get no hover (`null` label).
 */
export type ViewsProvenanceKind = "sprout" | "estimated" | "public";

export function viewsProvenance(input: {
  postType: string | null | undefined;
  viewsEstimated: boolean | null | undefined;
  viewsSource?: string | null;
}): { kind: ViewsProvenanceKind; label: string | null } {
  if (input.viewsSource === "sprout") {
    return { kind: "sprout", label: "Sprout verified: impressions from the account's own analytics" };
  }
  if (input.viewsEstimated) {
    const m = POST_TYPE_VIEW_MULTIPLIERS[input.postType ?? ""];
    return { kind: "estimated", label: m ? `Estimated views: likes × ${m}` : "Estimated views (from likes)" };
  }
  return {
    kind: "public",
    label: platformOf(input.postType) ? "Public view count (via Scrape Creators)" : null,
  };
}
