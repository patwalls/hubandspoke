/**
 * The Content list's sort, read from and written to the URL (`?sort=views&dir=asc`).
 *
 * The sort used to live in the table's own state, so opening a post and
 * coming back (Back, or the post's "← Content" link) reset the list to
 * newest-first while the return spot still scrolled to where you were —
 * landing you on different rows. In the URL it survives the round trip and
 * travels with a shared link. Anything unknown in the URL falls back to the
 * default (newest first) rather than sorting by a column that isn't there.
 */

export const SORT_KEYS = [
  "title",
  "publishedDate",
  "views",
  "likes",
  "comments",
  "clicks",
  "ssLeads",
  "hsLeads",
  "vsP75",
] as const;

export type SortKey = (typeof SORT_KEYS)[number];
export type SortDir = "asc" | "desc";

export interface ListSort {
  key: SortKey;
  dir: SortDir;
}

export const DEFAULT_SORT: ListSort = { key: "publishedDate", dir: "desc" };

export function parseListSort(key: string | null | undefined, dir: string | null | undefined): ListSort {
  const k = (SORT_KEYS as readonly string[]).includes(key ?? "") ? (key as SortKey) : DEFAULT_SORT.key;
  const d: SortDir = dir === "asc" || dir === "desc" ? dir : DEFAULT_SORT.dir;
  return { key: k, dir: d };
}

/** A header click: the same column flips direction, a new column starts high-to-low. */
export function nextListSort(current: ListSort, clicked: SortKey): ListSort {
  if (current.key === clicked) return { key: clicked, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key: clicked, dir: "desc" };
}
