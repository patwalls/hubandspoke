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

/**
 * A pasted link the sync can never turn into its own id: LinkedIn
 * `urn:li:share:` / `urn:li:ugcPost:` (also as a `/posts/…-ugcPost-<n>` slug) and
 * lnkd.in short links; Facebook
 * `/posts/pfbid…`, `/reel/<n>`, `photo?fbid=` and share links. Structural URL
 * shapes only. In Nov 2026 every pasted row with a sync-made twin had one.
 */
export function isUnreadablePastedLink(
  postType: string | null | undefined,
  url: string | null | undefined
): boolean {
  if (!url) return false;
  if (postType === "linkedin") {
    return (
      /urn:li:(share|ugcPost):/i.test(url) ||
      /(^|\/\/)(www\.)?lnkd\.in\//i.test(url) ||
      // A followed lnkd.in link: /posts/<slug>-ugcPost-<n>-<x>/ (M3).
      /linkedin\.com\/posts\/[^/?#]*-(share|ugcPost)-\d+/i.test(url)
    );
  }
  if (postType === "facebook_post") {
    return (
      /\/posts\/pfbid/i.test(url) ||
      /facebook\.com\/(.+\/)?reels?\/\d+/i.test(url) ||
      /[?&]fbid=/i.test(url) ||
      /facebook\.com\/share\//i.test(url)
    );
  }
  return false;
}

export interface TwinRow {
  id: string;
  publishedAt: Date | null;
  publishedLink?: string | null;
}

/**
 * Rows the sync already doubled: map of sync-made row id → the pasted row it
 * doubles. Same rule as the live pairing (one-to-one within the window, every
 * row on either side counts as a rival), and the pasted row's link must be one
 * the sync can't read — a row whose link the sync does read was matched by id,
 * so a sync row next to it is a different post.
 */
export function pairSyncTwins(
  postType: string,
  syncRows: TwinRow[],
  pastedRows: TwinRow[],
  windowMs: number = PUBLISH_TIME_WINDOW_MS
): Map<string, string> {
  const pairs = pairByPublishTime(
    syncRows.map((r) => ({ key: r.id, publishedAt: r.publishedAt })),
    pastedRows,
    windowMs
  );
  const byId = new Map(pastedRows.map((r) => [r.id, r]));
  for (const [syncId, pastedId] of pairs) {
    if (!isUnreadablePastedLink(postType, byId.get(pastedId)?.publishedLink)) {
      pairs.delete(syncId);
    }
  }
  return pairs;
}
