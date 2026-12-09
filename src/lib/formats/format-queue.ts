// format-opens-its-queue M2 + M3: a format's page says where its waiting
// ideas sit in the Queue, and how many, in one line beside "← Formats".
//
// The Queue buckets an Idea row by its source and post type
// (components/dashboard/queue-view.tsx → tabCounts / inSelectedTab); this
// mirrors that so the link lands on the tab that actually holds the rows:
//   - a clip idea (repurposed + source_clip_idea_id) of a clippable format
//     → the format's own tab (M1)
//   - a newsletter idea (post_type newsletter) → Newsletters, this format
//   - any other repurposed idea — non-clip derivatives' view-goal rows, and a
//     clip format's own view-goal rows (no clip idea) → Triggered, this format
//   - originals, cross-posts, reposts, and youtube_long rows (Notion owns
//     those; the Queue never shows them) → no tab here.
// Production shapes read 2026-12-09: clip formats hold rows in their own tab
// AND in Triggered (163 + 17 + 13 view-goal reel/short/X rows), non-clip
// derivatives only in Triggered, newsletter formats only in Newsletters.
//
// Counts follow the Queue's default "Last 30 days" view (lib/queue-age.ts):
// `waiting` is what the link shows on arrival, `older` the rest. A tab with
// only older ideas links to the Older view.

import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { isNotionAuthoritative } from "@/lib/platform";
import { isRecentIdea } from "@/lib/queue-age";
import { formatQueueTabHref, queueTabHref } from "@/lib/queue-tabs";

export type FormatQueueTabKind = "clip" | "triggered" | "newsletters";

export interface FormatQueueLink {
  kind: FormatQueueTabKind;
  /** "Its Queue tab" / "Triggered" / "Newsletters". */
  label: string;
  href: string;
  /** Ideas the link shows on arrival (the Queue's "Last 30 days"). */
  waiting: number;
  /** Ideas older than that (the Queue's Older view). */
  older: number;
}

export interface FormatQueueRow {
  sourceType: string | null;
  postType: string | null;
  sourceClipIdeaId: string | null;
  /** First edit when there was one, else insert time (the Queue's age). */
  agedAt: string | null;
}

const TAB_ORDER: FormatQueueTabKind[] = ["clip", "triggered", "newsletters"];

/** Which Queue tab an Idea row of this format sits in; null = none we link. */
export function queueTabForRow(
  row: Omit<FormatQueueRow, "agedAt">,
  isClippableFormat: boolean,
): FormatQueueTabKind | null {
  if (isNotionAuthoritative(row.postType)) return null;
  if (row.postType === "newsletter") return "newsletters";
  if (row.sourceType !== "repurposed") return null;
  if (row.sourceClipIdeaId && isClippableFormat) return "clip";
  return "triggered";
}

/** The links for a format's page, in tab order. A clippable format always
 *  gets its own tab's link (M1), even with nothing waiting; Triggered and
 *  Newsletters appear only when they hold one of its ideas. */
export function formatQueueLinks(
  brand: string,
  format: { name: string; isClippableFormat: boolean },
  rows: readonly FormatQueueRow[],
  now: number,
): FormatQueueLink[] {
  const counts = new Map<FormatQueueTabKind, { waiting: number; older: number }>();
  for (const row of rows) {
    const kind = queueTabForRow(row, format.isClippableFormat);
    if (!kind) continue;
    const c = counts.get(kind) ?? { waiting: 0, older: 0 };
    if (isRecentIdea(row.agedAt, now)) c.waiting += 1;
    else c.older += 1;
    counts.set(kind, c);
  }

  const links: FormatQueueLink[] = [];
  for (const kind of TAB_ORDER) {
    const c = counts.get(kind) ?? { waiting: 0, older: 0 };
    const onlyOlder = c.waiting === 0 && c.older > 0;
    let href: string | null;
    if (kind === "clip") {
      href = formatQueueTabHref(brand, format);
    } else {
      if (c.waiting === 0 && c.older === 0) continue;
      const params = new URLSearchParams({ format: format.name });
      href = `${queueTabHref(brand, kind)}?${params.toString()}`;
    }
    if (!href) continue;
    if (onlyOlder) href += `${href.includes("?") ? "&" : "?"}age=older`;
    links.push({
      kind,
      label: kind === "clip" ? "Its Queue tab" : kind === "triggered" ? "Triggered" : "Newsletters",
      href,
      waiting: c.waiting,
      older: c.older,
    });
  }
  return links;
}

/** The format's Idea rows, aged the way the Queue ages them. */
export async function loadFormatQueueRows(format: {
  brand: string;
  name: string;
}): Promise<FormatQueueRow[]> {
  const rows = await db
    .select({
      sourceType: productionItems.sourceType,
      postType: productionItems.postType,
      sourceClipIdeaId: productionItems.sourceClipIdeaId,
      createdAt: productionItems.createdAt,
      // Spelled out with table names: drizzle leaves columns unqualified in
      // a select's sql, so a bare "id" here would mean content_events.id.
      firstEditAt: sql<string | null>`(select min(ce.created_at) from content_events ce where ce.content_item_id = "production_items"."id" and ce.event_type = 'content_changed')`,
    })
    .from(productionItems)
    .where(
      and(
        eq(productionItems.brand, format.brand),
        eq(productionItems.format, format.name),
        eq(productionItems.status, "Idea"),
        isNull(productionItems.deletedAt),
      ),
    );
  return rows.map((r) => ({
    sourceType: r.sourceType,
    postType: r.postType,
    sourceClipIdeaId: r.sourceClipIdeaId,
    agedAt: r.firstEditAt ? new Date(r.firstEditAt).toISOString() : r.createdAt.toISOString(),
  }));
}

export async function formatQueue(format: {
  brand: string;
  name: string;
  isClippableFormat: boolean | null;
}): Promise<FormatQueueLink[]> {
  const rows = await loadFormatQueueRows(format);
  return formatQueueLinks(
    format.brand,
    { name: format.name, isClippableFormat: format.isClippableFormat === true },
    rows,
    Date.now(),
  );
}
