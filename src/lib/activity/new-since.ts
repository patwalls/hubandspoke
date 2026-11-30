/**
 * "New since your last look" on a post's Activity feed (post-page-readers M2).
 *
 * People who open a post read its Activity on nearly every visit (the M1
 * marks: content:read:activity on ~9 of 10 post opens, for curators and
 * reviewers alike), so the feed says where the part they haven't seen starts.
 * When you last looked is kept per browser in localStorage (one JSON map,
 * capped), never on the server: nothing to migrate, nothing to sync.
 *
 *   - first look at a post → nothing is "new" (no divider on a post you've
 *     never opened; the whole feed is new and a marker would say nothing);
 *   - your own comments and your own moves are never new to you;
 *   - the look is stamped when the feed loads and again when you leave, so
 *     what you did during the visit is behind the line next time.
 */

export const SEEN_STORAGE_KEY = "hs:activity-seen";
/** Posts remembered per browser; the oldest looks drop off first. */
export const SEEN_MAX_POSTS = 400;
/** Fired once per post open when the divider shows (the feed had news). */
export const NEW_SINCE_MARK = "content:read:new-since";
/** Fired when someone clicks the "N new" pill next to the heading. */
export const NEW_SINCE_JUMP_MARK = "content:read:new-since:jump";

type SeenMap = Record<string, string>;

function parse(raw: string | null | undefined): SeenMap {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: SeenMap = {};
    for (const [k, iso] of Object.entries(v as Record<string, unknown>)) {
      if (typeof iso === "string" && Number.isFinite(Date.parse(iso))) out[k] = iso;
    }
    return out;
  } catch {
    return {};
  }
}

/** When this browser last looked at `postId`'s feed, or null (never / unreadable). */
export function lastLookAt(raw: string | null | undefined, postId: string): string | null {
  return parse(raw)[postId] ?? null;
}

/** The stored map with `postId` stamped at `iso` (never moved backwards),
 *  trimmed to the `max` most recent looks. */
export function stampLook(
  raw: string | null | undefined,
  postId: string,
  iso: string,
  max: number = SEEN_MAX_POSTS,
): string {
  const map = parse(raw);
  const prev = map[postId];
  if (!prev || Date.parse(iso) > Date.parse(prev)) map[postId] = iso;
  const kept = Object.entries(map)
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, Math.max(1, max));
  return JSON.stringify(Object.fromEntries(kept));
}

export interface FeedEntry {
  id: string;
  kind: "comment" | "event";
  createdAt: string;
  /** Comments: written by the viewer. */
  isMine?: boolean;
  /** Events: who did it (null = the system). */
  user?: { id: string } | null;
}

/** Ids of the entries someone else added after `lastLook`. Empty on a first
 *  look (`lastLook` null) — see the header. */
export function newSinceLastLook(
  entries: readonly FeedEntry[],
  lastLook: string | null,
  viewerId: string | null,
): Set<string> {
  const out = new Set<string>();
  if (!lastLook) return out;
  const since = Date.parse(lastLook);
  if (!Number.isFinite(since)) return out;
  for (const e of entries) {
    const t = Date.parse(e.createdAt);
    if (!Number.isFinite(t) || t <= since) continue;
    if (e.kind === "comment" && e.isMine) continue;
    if (e.kind === "event" && viewerId && e.user?.id === viewerId) continue;
    out.add(e.id);
  }
  return out;
}

/** "1 new" / "4 new" — the quiet pill beside the Activity heading. */
export function newSinceLabel(count: number): string | null {
  return count > 0 ? `${count} new` : null;
}
