/**
 * "Open first" on a video's Derivatives tab: a pillar with 20–40 pieces made
 * from it usually has only a handful still moving (Idea, Assigned, Review…).
 * Those come first; the finished ones (Published, Killed) fold behind one
 * "N published" toggle so the curator doesn't scroll past them to find the
 * work. Pure, so the rule is tested.
 *
 * - The chosen sort (default / views / …) is kept within each group: this
 *   is a stable partition of rows that are already sorted.
 * - Short lists don't fold: fewer than FOLD_MIN_DONE finished rows, or no
 *   open row at all (an all-finished list folded is an empty table) →
 *   `null`, and the tab renders exactly as before.
 */

export const FOLD_MIN_DONE = 5;

/** localStorage key: "1" when this browser chose to show the finished rows. */
export const DERIVATIVES_SHOW_DONE_KEY = "derivatives:show-done";

const DONE_STATUSES = new Set(["Published", "Killed"]);

export function isDoneStatus(status: string | null): boolean {
  return status != null && DONE_STATUSES.has(status);
}

export interface OpenFirstSplit<T> {
  open: T[];
  done: T[];
  published: number;
  killed: number;
}

export function splitOpenFirst<T extends { status: string | null }>(
  sortedRows: readonly T[],
): OpenFirstSplit<T> | null {
  const open: T[] = [];
  const done: T[] = [];
  for (const row of sortedRows) (isDoneStatus(row.status) ? done : open).push(row);
  if (open.length === 0 || done.length < FOLD_MIN_DONE) return null;
  const published = done.filter((r) => r.status === "Published").length;
  return { open, done, published, killed: done.length - published };
}

/** The fold row's words: "23 published", "23 published · 2 killed". */
export function doneLabel(split: { published: number; killed: number }): string {
  const parts: string[] = [];
  if (split.published > 0) parts.push(`${split.published} published`);
  if (split.killed > 0) parts.push(`${split.killed} killed`);
  return parts.join(" · ");
}
