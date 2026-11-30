import { shouldEstimate } from "@/lib/services/view-estimator";

/**
 * The one-line caption under the Views number on a live post's page.
 *
 * Views on LinkedIn, Threads, Instagram photo posts, Facebook posts and
 * YouTube community posts are never reported by the platform — we estimate
 * them from likes (`view-estimator.ts`). A post with no likes yet has no
 * estimate, so its Views tile is blank; it used to say "Reported" anyway,
 * which read like the platform had reported nothing (a broken sync) when
 * the post simply has no likes to estimate from.
 */
const PLATFORM_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  threads: "Threads",
  instagram_post: "Instagram",
  facebook_post: "Facebook",
  youtube_community: "YouTube",
};

export function viewsCaption(input: {
  postType: string | null | undefined;
  views: number | null | undefined;
  viewsEstimated: boolean | null | undefined;
  likes: number | null | undefined;
  synced: boolean;
  /** 'sprout' = owner-side impressions from Sprout Social (sprout-metrics-sync). */
  viewsSource?: string | null;
  /** Unique accounts reached (Sprout only). */
  reach?: number | null;
}): string {
  const { postType, views, viewsEstimated, likes, synced } = input;
  if (views != null && input.viewsSource === "sprout") {
    return input.reach != null ? `Impressions via Sprout · ${input.reach.toLocaleString("en-US")} reached` : "Impressions via Sprout";
  }
  if (views != null) return viewsEstimated ? "Estimated from likes" : input.reach != null ? `Reported · ${input.reach.toLocaleString("en-US")} reached` : "Reported";
  if (!synced) return "Not synced yet";
  if (shouldEstimate(postType)) {
    const platform = PLATFORM_LABEL[postType ?? ""] ?? "This platform";
    return likes != null && likes > 0
      ? `${platform} doesn't report views · estimate on next sync`
      : `${platform} doesn't report views · estimated once it has likes`;
  }
  return "Not reported yet";
}
