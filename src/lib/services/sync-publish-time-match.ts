/**
 * Pairing a synced post with the row a person already published for it.
 *
 * People publish by pasting the post's link. For most platforms the link
 * carries the id the account sync gets back, so the sync finds the row. Two
 * don't: LinkedIn hands out `urn:li:share:` / `urn:li:ugcPost:` links while the
 * sync sees the `activity` id, and Facebook's `/posts/pfbid…` and `/reel/<n>`
 * links name a different id than the one the sync gets. Those posts came back
 * as a second, format-less row (≈90% of pasted LinkedIn and Facebook posts in
 * Nov 2026), so they were counted twice and the person's row went without
 * the sync's numbers.
 *
 * The fallback: a synced post with no id match pairs with the one pasted row
 * on the same account and post type published within a few minutes of it —
 * only when that pairing is the only one possible both ways. Anything less
 * certain stays a separate row, as before.
 */

/** Post types whose pasted links can't be turned into the sync's id. */
export const PUBLISH_TIME_MATCH_POST_TYPES: ReadonlySet<string> = new Set([
  "linkedin",
  "facebook_post",
]);

/** 46 of 48 LinkedIn and 42 of 48 Facebook twins were within 5 min; 15 covers 47 and 45. */
export const PUBLISH_TIME_WINDOW_MS = 15 * 60 * 1000;

export interface IncomingPost {
  /** The platform's id for the post, as the sync got it. */
  key: string;
  publishedAt: Date | null;
}

export interface PastedRow {
  id: string;
  publishedAt: Date | null;
}

/**
 * Map of incoming post key → pasted row id, for pairs that are unambiguous:
 * the post has exactly one pasted row in the window, and that row has exactly
 * one post in the window.
 */
export function pairByPublishTime(
  incoming: IncomingPost[],
  rows: PastedRow[],
  windowMs: number = PUBLISH_TIME_WINDOW_MS
): Map<string, string> {
  const near = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) <= windowMs;
  const posts = incoming.filter((p) => p.key && p.publishedAt);
  const dated = rows.filter((r) => r.publishedAt);

  const pairs = new Map<string, string>();
  for (const post of posts) {
    const candidates = dated.filter((r) => near(post.publishedAt!, r.publishedAt!));
    if (candidates.length !== 1) continue;
    const row = candidates[0];
    const rivals = posts.filter((p) => near(p.publishedAt!, row.publishedAt!));
    if (rivals.length !== 1) continue;
    pairs.set(post.key, row.id);
  }
  return pairs;
}
