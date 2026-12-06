// A notification about a comment links to THAT comment, not the top of the post
// (mentions-land M1, 2026-12). Mentions are how the team talks on a post (124 of
// 221 comments in 30 days carried one), and every way in — the mention email, the
// comment email, the bell, /notifications — used to land on the post's header,
// leaving the comment somewhere down a long Activity feed. The link now ends in
// `#comment-<id>`; the post page's feed scrolls to that row and flashes it.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PREFIX = "comment-";

/** Usage marks the post page fires when it arrives on a `#comment-…` link. */
export const COMMENT_LINK_LANDED_MARK = "content:comment-link:landed";
export const COMMENT_LINK_MISSING_MARK = "content:comment-link:missing";

/** The URL fragment (no `#`) for a comment. */
export function commentHash(commentId: string): string {
  return `${PREFIX}${commentId}`;
}

/**
 * Path to a post, pointed at one comment when the notification is about one.
 * Assignments and wins carry no comment, so they keep landing on the post.
 */
export function postPath(
  brand: string,
  contentItemId: string,
  commentId?: string | null,
): string {
  const base = `/${brand}/content/${contentItemId}`;
  return commentId && UUID_RE.test(commentId) ? `${base}#${commentHash(commentId)}` : base;
}

/** The comment id a `location.hash` points at, or null (anything else, or junk). */
export function commentIdFromHash(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const h = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!h.startsWith(PREFIX)) return null;
  const id = h.slice(PREFIX.length);
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}
