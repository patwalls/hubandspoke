/**
 * Why does a person open a different row than the one marked Next?
 * (publish-one-trip M7 follow-up.) After Publish lands on In Production with
 * the next row marked, about half the landings are followed by a row other
 * than the marked one. This names the row they chose relative to the marked
 * row(s) in the same list, so the next change to Next's order rests on
 * evidence instead of a guess:
 *
 *   production:next-row:skipped:same-post  — a sibling of Next (cross-posts
 *       share one title), i.e. the right post, the wrong platform first
 *   production:next-row:skipped:same-type  — another post on Next's platform,
 *       i.e. they publish one platform across posts
 *   production:next-row:skipped:other      — neither
 *
 * Returns null when nothing is marked Next in these rows, or the opened row
 * is itself marked Next (that is `production:next-row:open`).
 */
export interface SkipRow {
  id: string;
  title: string | null;
  postType: string | null;
}

export type NextRowSkipMark =
  | "production:next-row:skipped:same-post"
  | "production:next-row:skipped:same-type"
  | "production:next-row:skipped:other";

export function nextRowSkipMark(
  opened: SkipRow,
  rows: readonly SkipRow[],
  nextIds: ReadonlySet<string> | undefined,
): NextRowSkipMark | null {
  if (!nextIds || nextIds.size === 0 || nextIds.has(opened.id)) return null;
  const marked = rows.filter((r) => nextIds.has(r.id));
  if (marked.length === 0) return null;
  const title = opened.title?.trim();
  if (title && marked.some((r) => r.title?.trim() === title)) {
    return "production:next-row:skipped:same-post";
  }
  if (opened.postType && marked.some((r) => r.postType === opened.postType)) {
    return "production:next-row:skipped:same-type";
  }
  return "production:next-row:skipped:other";
}
