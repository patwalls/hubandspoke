import { db } from "@/lib/db";
import { contentEvents, productionItems } from "@/lib/db/schema";
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import {
  COPY_WINDOW_DAYS,
  USUAL_SAMPLE,
  USUAL_WINDOW_DAYS,
  copyTitleKey,
  pickFormatSuggestion,
  type FormatSuggestion,
} from "@/lib/format-suggestion";

/**
 * The format a post with none is offered on its page (see
 * `@/lib/format-suggestion` for the rules). Two small indexed reads, run only
 * for posts without a format. Returns null when the post has a format or no
 * rule fires.
 */
export async function getFormatSuggestion(
  item: {
    id: string;
    brand: string;
    format: string | null;
    title: string | null;
    publishedDate: string | null;
    accountId: string | null;
    postType: string | null;
  },
  brandFormatNames: ReadonlyArray<string>,
): Promise<FormatSuggestion | null> {
  if (item.format || brandFormatNames.length === 0) return null;

  const titleKey = copyTitleKey(item.title);
  const copyFormats =
    titleKey && item.publishedDate
      ? (
          await db
            .select({ format: productionItems.format })
            .from(productionItems)
            .where(
              and(
                eq(productionItems.brand, item.brand),
                ne(productionItems.id, item.id),
                isNotNull(productionItems.format),
                sql`${productionItems.publishedDate} BETWEEN ${item.publishedDate}::date - ${COPY_WINDOW_DAYS}::int AND ${item.publishedDate}::date + ${COPY_WINDOW_DAYS}::int`,
                sql`lower(regexp_replace(btrim(${productionItems.title}), '\\s+', ' ', 'g')) = ${titleKey}`,
              ),
            )
            .orderBy(desc(productionItems.updatedAt))
            .limit(5)
        ).map((r) => r.format)
      : [];

  // The formats people set BY HAND on this account + post type (a curator
  // picking a format on a synced post), newest first. Formats a post was born
  // with (clips made here) don't count: they say nothing about the posts that
  // arrive without one.
  const recentAccountFormats =
    item.accountId && item.postType
      ? (
          await db
            .select({ format: sql<string | null>`${contentEvents.payload}->>'to'` })
            .from(contentEvents)
            .innerJoin(
              productionItems,
              eq(productionItems.id, contentEvents.contentItemId),
            )
            .where(
              and(
                eq(productionItems.accountId, item.accountId),
                eq(productionItems.postType, item.postType),
                eq(contentEvents.eventType, "content_changed"),
                isNotNull(contentEvents.userId),
                sql`${contentEvents.payload}->'target'->>'field' = 'format'`,
                sql`${contentEvents.createdAt} > now() - make_interval(days => ${USUAL_WINDOW_DAYS}::int)`,
              ),
            )
            .orderBy(desc(contentEvents.createdAt))
            .limit(USUAL_SAMPLE)
        ).map((r) => r.format)
      : [];

  return pickFormatSuggestion({
    copyFormats,
    recentAccountFormats,
    brandFormatNames,
  });
}
