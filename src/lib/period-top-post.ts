// The most-viewed post of each dashboard period — what the chart's tooltip
// names under a week ("Most viewed: <title>"). Built server-side in
// getContentReport over the same filtered items as the chart's numbers, so
// it never names a post the chart didn't count.

/** One period's top post, as the report ships it (kept small: ~1 per period). */
export interface PeriodTopPost {
  id: string;
  /** One line, trimmed to TITLE_MAX characters. */
  title: string;
  views: number;
  /** Views worked out from likes (view-estimator.ts): the tooltip marks them "~". */
  viewsEstimated: boolean;
  /** The account's handle, without "@"; null when the post has no account. */
  handle: string | null;
}

/** Long enough for any tooltip (it clamps to two lines), short enough that a
 *  258-character tweet doesn't ride along in every report. */
export const TITLE_MAX = 120;

/** A title as one line: real titles carry newlines (captions, threads). */
export function oneLineTitle(title: string | null | undefined): string {
  const flat = (title ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return "Untitled";
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…` : flat;
}

export interface TopPostInput {
  id: string;
  title: string | null;
  views: number | null;
  viewsEstimated: boolean | null;
  handle: string | null;
  /** The period this post counts in, or null (outside the range). */
  periodLabel: string | null;
}

/**
 * Per period label, its most-viewed post. Posts with no views yet are never
 * the "most viewed" — a period where nothing has views has no entry. Ties go
 * to the lower id, so the answer doesn't change between two loads.
 */
export function topPostByPeriod(items: Iterable<TopPostInput>): Record<string, PeriodTopPost> {
  const out: Record<string, PeriodTopPost> = {};
  for (const it of items) {
    const views = it.views ?? 0;
    if (!it.periodLabel || views <= 0) continue;
    const cur = out[it.periodLabel];
    if (cur && (cur.views > views || (cur.views === views && cur.id < it.id))) continue;
    out[it.periodLabel] = {
      id: it.id,
      title: oneLineTitle(it.title),
      views,
      viewsEstimated: Boolean(it.viewsEstimated),
      handle: it.handle,
    };
  }
  return out;
}
