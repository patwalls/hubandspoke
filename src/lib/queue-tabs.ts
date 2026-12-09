/**
 * The Queue's tabs, in order — one list shared by the Queue page's tab row
 * (components/dashboard/queue-view.tsx) and the nav's Queue menu (the
 * chevron beside the Queue section tab), so the two can't drift.
 *
 * Pure and client-safe: callers pass the brand's clippable formats
 * (getClippableFormats) and whether it has a newsletter format.
 */

export type StaticQueueSource =
  | "all"
  | "repurposed"
  | "spoke"
  | "cross_post"
  | "repost"
  | "history"
  | "newsletters";

export type QueueTabSource = StaticQueueSource | `clip:${string}`;

export interface QueueTab {
  value: QueueTabSource;
  label: string;
  /** `/[brand]/queue/<slug>`; "" for the All tab (`/[brand]/queue`). */
  slug: string;
  /** One sentence on what the tab holds (the "?" key beside the Queue heading). */
  hint: string;
}

export const CLIP_FORMAT_TAB_HINT = "AI-found clips, one tab per format";

export const STATIC_SOURCE_TABS: readonly QueueTab[] = [
  { value: "all", label: "All", slug: "", hint: "Everything in the queue" },
  // SPOKE suggestions — labeled "Suggested" since 2026-11-16 (was
  // "Repurposed"); the slug stays `repurposed` so links keep working.
  { value: "spoke", label: "Suggested", slug: "repurposed", hint: "Recommended posts, not made yet" },
  { value: "repurposed", label: "Triggered", slug: "triggered", hint: "Auto-made at a view goal: designs, videos, text" },
  // Per-clippable-format tabs get spliced in here (buildQueueTabs).
  // Every newsletter idea (post_type newsletter) — not a clippable format;
  // only on brands with a newsletter format (`showNewsletters`).
  { value: "newsletters", label: "Newsletters", slug: "newsletters", hint: "Issues to draft" },
  { value: "cross_post", label: "Cross-post", slug: "cross-post", hint: "Hot posts to share elsewhere" },
  { value: "repost", label: "Repost", slug: "repost", hint: "Past hits to post again" },
  { value: "history", label: "History", slug: "history", hint: "What left in the last 30 days" },
];

/** Every tab for a brand: the static ones with one tab per clippable format
 *  spliced in after "Triggered", Newsletters only when the brand has one. */
export function buildQueueTabs(
  clippableFormats: readonly { id: string; name: string; slug: string }[],
  showNewsletters: boolean,
): QueueTab[] {
  const formatTabs: QueueTab[] = clippableFormats.map((f) => ({
    value: `clip:${f.id}`,
    label: f.name,
    slug: f.slug,
    hint: CLIP_FORMAT_TAB_HINT,
  }));
  return [
    ...STATIC_SOURCE_TABS.slice(0, 3),
    ...formatTabs,
    ...STATIC_SOURCE_TABS.slice(3),
  ].filter((t) => showNewsletters || t.value !== "newsletters");
}

export function queueTabHref(brand: string, slug: string): string {
  return slug ? `/${brand}/queue/${slug}` : `/${brand}/queue`;
}

/**
 * Convert a format name to a URL-safe slug. Lowercase, alphanumerics
 * only, single hyphens as separators. Used to build per-format Queue
 * tab routes ("/queue/repackage-section-w-hook", "/queue/x-quotables")
 * and to look the format back up by slug at request time
 * (re-exported from lib/db/formats.ts; lives here so client components
 * can link to a format's tab).
 *
 * If two formats on the same brand slugify to the same string the
 * route's lookup returns the first by created_at — operators should
 * rename one.
 */
export function formatNameToSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A clippable format's own Queue tab (format page → "Its Queue tab").
 *  Null when the format has no tab: not clippable, or a name that
 *  slugifies to nothing. */
export function formatQueueTabHref(
  brand: string,
  format: { name: string | null | undefined; isClippableFormat: boolean },
): string | null {
  if (!format.isClippableFormat || !format.name) return null;
  const slug = formatNameToSlug(format.name);
  return slug ? queueTabHref(brand, slug) : null;
}

/**
 * The Queue tabs that ⌘K search offers for a typed query
 * (queue-tabs-from-anywhere M2): "cross" → Cross-post, "queue" → every tab,
 * "queue rep" → Repost and Repackage…. A tab matches when every word of the
 * query is found in "queue <label>"; the All tab is left out (search's own
 * "Queue" row already goes there). Order follows the Queue's tab row.
 */
export function matchQueueTabs<T extends { label: string; href: string }>(
  tabs: readonly T[],
  query: string,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return tabs.filter((t) => {
    if (t.label === "All") return false;
    const hay = `queue ${t.label.toLowerCase()}`;
    return words.every((w) => hay.includes(w));
  });
}
