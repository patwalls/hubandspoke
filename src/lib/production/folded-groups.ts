/**
 * Folded status groups on In Production (production-list-fits-your-job M1).
 *
 * One list serves different jobs: the curator publishes from Ready To Publish
 * (~16 a day) while editors work Assigned and reviewers Review, and on the
 * busiest brand the curator's group renders below a long Assigned backlog
 * they rarely touch. Clicking a group's header folds it to that one line;
 * the choice is kept per browser and per brand in localStorage (one JSON
 * map), so each person's list opens the way they left it. Pure, so the rules
 * are tested; the view does the storage I/O.
 *
 *   - nothing is folded until someone folds it (the default list is unchanged);
 *   - a folded group that holds a row the content page just marked "Next"
 *     (the post's remaining platforms after a Publish) shows itself, so the
 *     next-row hand-off is never hidden.
 */

export const FOLDED_STORAGE_KEY = "hs:production-folded";
export const FOLD_MARK = "production:fold-group";
export const UNFOLD_MARK = "production:unfold-group";

type FoldMap = Record<string, string[]>;

function parse(raw: string | null | undefined): FoldMap {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: FoldMap = {};
    for (const [brand, names] of Object.entries(v as Record<string, unknown>)) {
      if (!Array.isArray(names)) continue;
      const kept = names.filter((n): n is string => typeof n === "string" && n.length > 0);
      if (kept.length) out[brand] = Array.from(new Set(kept));
    }
    return out;
  } catch {
    return {};
  }
}

/** The status groups this browser keeps folded on `brand`'s list. */
export function foldedFor(raw: string | null | undefined, brand: string): Set<string> {
  return new Set(parse(raw)[brand] ?? []);
}

/** The stored map with `status` folded (or unfolded) on `brand`. */
export function setFolded(
  raw: string | null | undefined,
  brand: string,
  status: string,
  folded: boolean,
): string {
  const map = parse(raw);
  const names = new Set(map[brand] ?? []);
  if (folded) names.add(status);
  else names.delete(status);
  if (names.size) map[brand] = Array.from(names);
  else delete map[brand];
  return JSON.stringify(map);
}

/** Whether a group renders folded: the person folded it and it holds no
 *  "Next" row. */
export function showFolded(
  folded: ReadonlySet<string>,
  status: string,
  rowIds: readonly string[],
  nextIds: ReadonlySet<string> | undefined,
): boolean {
  if (!folded.has(status)) return false;
  if (nextIds && rowIds.some((id) => nextIds.has(id))) return false;
  return true;
}
