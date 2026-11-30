/**
 * Pairing a pasted LinkedIn post with the sync's copy by the time inside their
 * ids (one-post-one-row M5).
 *
 * A pasted LinkedIn link names the post's `share` or `ugcPost` id; the sync
 * gets its `activity` id. They're different numbers for one post, but every
 * LinkedIn id carries the millisecond it was made in its top bits
 * (`id >> 22`), and LinkedIn makes a post's activity right after its
 * share/ugcPost.
 *
 * Measured on prod 2026-11-30 (179 pasted↔synced pairs on the same account,
 * each judged by a model reading the team's title against the scraped caption):
 *   - under 1 s apart: 175 of 175 the same post
 *   - 5–11 s apart:    4 of 4 the same post
 *   - nothing between 11 s and 6 min
 *   - 1 min – 1 h:     37 of 38 different posts (the 1 is a separate post on
 *                      the same founder's story, not a twin)
 * So a 60 s window, one-to-one both ways. This replaces guessing from publish
 * time, which skipped any post with another post published nearby.
 */

export const LINKEDIN_ID_TIME_WINDOW_MS = 60_000;

/** The millisecond a LinkedIn id was made, or null when it isn't one. */
export function linkedInIdTimeMs(id: string | null | undefined): number | null {
  if (!id || !/^\d{15,20}$/.test(id)) return null;
  return Number(BigInt(id) >> BigInt(22));
}

/**
 * The `share` / `ugcPost` id a pasted LinkedIn link names:
 * `/feed/update/urn:li:share:<n>`, `urn:li:ugcPost:<n>`, or a
 * `/posts/<slug>-ugcPost-<n>-<x>/` link (what lnkd.in resolves to).
 */
export function linkedInPastedPostId(url: string | null | undefined): string | null {
  if (!url) return null;
  const m =
    url.match(/urn(?::|%3A)li(?::|%3A)(?:share|ugcPost)(?::|%3A)(\d{15,20})/i) ??
    url.match(/linkedin\.com\/posts\/[^/?#]*-(?:share|ugcPost)-(\d{15,20})/i);
  return m?.[1] ?? null;
}

export interface IdTimePost {
  /** Caller's key for the post (its activity id, or a row id). */
  key: string;
  /** The sync's LinkedIn id for the post. */
  linkedInId: string | null;
}

export interface IdTimeRow {
  id: string;
  publishedLink: string | null;
}

/**
 * Map of post key → pasted row id, only for unambiguous pairs: the post has
 * exactly one pasted row within the window, and that row has exactly one post
 * within it. Every post passed counts as a rival, matched or not.
 */
export function pairByLinkedInIdTime(
  posts: IdTimePost[],
  rows: IdTimeRow[],
  windowMs: number = LINKEDIN_ID_TIME_WINDOW_MS
): Map<string, string> {
  const timedPosts = posts
    .map((p) => ({ key: p.key, t: linkedInIdTimeMs(p.linkedInId) }))
    .filter((p): p is { key: string; t: number } => p.t != null);
  const timedRows = rows
    .map((r) => ({ id: r.id, t: linkedInIdTimeMs(linkedInPastedPostId(r.publishedLink)) }))
    .filter((r): r is { id: string; t: number } => r.t != null);

  const pairs = new Map<string, string>();
  for (const post of timedPosts) {
    const candidates = timedRows.filter((r) => Math.abs(r.t - post.t) <= windowMs);
    if (candidates.length !== 1) continue;
    const row = candidates[0];
    const rivals = timedPosts.filter((p) => Math.abs(p.t - row.t) <= windowMs);
    if (rivals.length !== 1) continue;
    pairs.set(post.key, row.id);
  }
  return pairs;
}

/**
 * True when both ids carry a time and they're more than the window apart:
 * then they're different posts however close their publish times are (37 of
 * 38 pairs 1 min – 1 h apart were). Publish-time pairing never overrides it.
 */
export function linkedInIdTimesDisagree(
  linkedInId: string | null | undefined,
  pastedLink: string | null | undefined,
  windowMs: number = LINKEDIN_ID_TIME_WINDOW_MS
): boolean {
  const a = linkedInIdTimeMs(linkedInId);
  const b = linkedInIdTimeMs(linkedInPastedPostId(pastedLink));
  return a != null && b != null && Math.abs(a - b) > windowMs;
}
