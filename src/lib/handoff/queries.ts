import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipRenders, contentComments, contentEvents, productionItems, users } from "@/lib/db/schema";
import { clipEditDocSchema } from "@/lib/clip-editor/doc";
import { coverTimecode } from "@/lib/clip-editor/cover";
import { ASSIGNED, REVIEW, type HandoffPerson } from "./pick";
import { pickHandInMention, pickUsualHandInNote } from "./hand-in-mention";

const REVIEWER_WINDOW_DAYS = 30;

/** People who moved this brand's posts out of Review in 30 days, most first. */
export async function getBrandReviewers(brand: string): Promise<HandoffPerson[]> {
  const n = sql<number>`count(*)`;
  const rows = await db
    .select({ id: users.id, name: users.name, n })
    .from(contentEvents)
    .innerJoin(productionItems, eq(productionItems.id, contentEvents.contentItemId))
    .innerJoin(users, eq(users.id, contentEvents.userId))
    .where(
      and(
        eq(productionItems.brand, brand),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'from' = ${REVIEW}`,
        sql`${contentEvents.createdAt} > now() - make_interval(days => ${REVIEWER_WINDOW_DAYS})`,
      ),
    )
    .groupBy(users.id, users.name)
    .orderBy(desc(n))
    .limit(5);
  return rows.map((r) => ({ id: r.id, name: r.name ?? "Someone" }));
}

/**
 * Who makes this brand + format's posts: people who handed them in (Assigned →
 * Review) in 30 days, most first. The comment box's "Comment & assign →".
 */
export async function getFormatEditors(brand: string, format: string): Promise<HandoffPerson[]> {
  const n = sql<number>`count(*)`;
  const rows = await db
    .select({ id: users.id, name: users.name, n })
    .from(contentEvents)
    .innerJoin(productionItems, eq(productionItems.id, contentEvents.contentItemId))
    .innerJoin(users, eq(users.id, contentEvents.userId))
    .where(
      and(
        eq(productionItems.brand, brand),
        eq(productionItems.format, format),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'from' = ${ASSIGNED}`,
        sql`${contentEvents.payload}->>'to' = ${REVIEW}`,
        sql`${contentEvents.createdAt} > now() - make_interval(days => ${REVIEWER_WINDOW_DAYS})`,
      ),
    )
    .groupBy(users.id, users.name)
    .orderBy(desc(n))
    .limit(5);
  return rows.map((r) => ({ id: r.id, name: r.name ?? "Someone" }));
}

/** Who last moved this item into Review, if anyone. */
export async function getSentToReviewBy(itemId: string): Promise<HandoffPerson | null> {
  const [row] = await db
    .select({ id: users.id, name: users.name })
    .from(contentEvents)
    .innerJoin(users, eq(users.id, contentEvents.userId))
    .where(
      and(
        eq(contentEvents.contentItemId, itemId),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'to' = ${REVIEW}`,
      ),
    )
    .orderBy(desc(contentEvents.createdAt))
    .limit(1);
  return row ? { id: row.id, name: row.name ?? "Someone" } : null;
}

/** Who last moved each of these items into Review (My Work's rows, one query). */
export async function getSentToReviewByMany(
  itemIds: string[],
): Promise<Map<string, HandoffPerson>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([contentEvents.contentItemId], {
      itemId: contentEvents.contentItemId,
      id: users.id,
      name: users.name,
    })
    .from(contentEvents)
    .innerJoin(users, eq(users.id, contentEvents.userId))
    .where(
      and(
        inArray(contentEvents.contentItemId, itemIds),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'to' = ${REVIEW}`,
      ),
    )
    .orderBy(contentEvents.contentItemId, desc(contentEvents.createdAt));
  return new Map(rows.map((r) => [r.itemId, { id: r.id, name: r.name ?? "Someone" }]));
}

const HAND_IN_WINDOW_DAYS = 60;

/**
 * Who you @mention when you hand this brand's posts in: the person named in
 * your most recent hand-in note (your comment within 15 minutes of your own
 * move to Review, same post), plus the words you write every time, if you do
 * (`note`). Rules in ./hand-in-mention.ts.
 */
export async function getHandInMention(
  me: string,
  brand: string,
): Promise<(HandoffPerson & { note: string | null }) | null> {
  const notes = await db
    .select({ body: contentComments.body })
    .from(contentComments)
    .innerJoin(productionItems, eq(productionItems.id, contentComments.contentItemId))
    .where(
      and(
        eq(contentComments.userId, me),
        eq(productionItems.brand, brand),
        sql`${contentComments.createdAt} > now() - make_interval(days => ${HAND_IN_WINDOW_DAYS})`,
        sql`${contentComments.body} LIKE '%data-type="mention"%'`,
        sql`EXISTS (
          SELECT 1 FROM ${contentEvents} e
           WHERE e.content_item_id = ${contentComments.contentItemId}
             AND e.user_id = ${me}
             AND e.event_type = 'status_change'
             AND e.payload->>'to' = ${REVIEW}
             AND e.created_at BETWEEN ${contentComments.createdAt} - interval '15 minutes'
                                  AND ${contentComments.createdAt} + interval '15 minutes')`,
      ),
    )
    .orderBy(desc(contentComments.createdAt))
    .limit(10);
  const id = pickHandInMention(notes, me);
  if (!id) return null;
  const [row] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, id)).limit(1);
  return row ? { id: row.id, name: row.name ?? "Someone", note: pickUsualHandInNote(notes) } : null;
}

/**
 * Where this post's clip cover plays ("0:02"), from its latest finished
 * clip-editor export, or null when it has none / no cover was picked.
 * Feeds the hand-in note (hand-in-mention.ts mentionPrefillHtml).
 */
export async function getRenderedCoverAt(productionItemId: string): Promise<string | null> {
  const [row] = await db
    .select({ doc: clipRenders.doc })
    .from(clipRenders)
    .where(and(eq(clipRenders.productionItemId, productionItemId), eq(clipRenders.status, "done")))
    .orderBy(desc(clipRenders.createdAt))
    .limit(1);
  if (!row) return null;
  const parsed = clipEditDocSchema.safeParse(row.doc);
  return parsed.success ? coverTimecode(parsed.data) : null;
}
