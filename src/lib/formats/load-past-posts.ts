// The DB read behind "Build with AI → From past posts" (rules in ./past-posts.ts).
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { PAST_POSTS_LIMIT, PAST_POSTS_MIN, pickPastPosts, type PastPost } from "./past-posts";

const CANDIDATES = 200;

export async function loadPastPosts(args: {
  brand: string;
  postTypes: readonly string[];
  accountIds?: readonly string[];
  formatName?: string | null;
  limit?: number;
}): Promise<PastPost[]> {
  const postTypes = args.postTypes.filter(Boolean);
  if (!args.brand || args.brand === "all" || postTypes.length === 0) return [];
  const accountIds = (args.accountIds ?? []).filter(Boolean);
  const own = args.formatName?.trim();
  const rows = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      contentBody: productionItems.contentBody,
      views: productionItems.views,
      postType: productionItems.postType,
      format: productionItems.format,
      publishedDate: productionItems.publishedDate,
    })
    .from(productionItems)
    .where(
      and(
        eq(productionItems.brand, args.brand),
        eq(productionItems.status, "Published"),
        sql`${productionItems.deletedAt} is null`,
        inArray(productionItems.postType, postTypes),
        ...(accountIds.length ? [inArray(productionItems.accountId, accountIds)] : []),
        or(
          sql`coalesce(${productionItems.contentBody}, '') <> ''`,
          sql`coalesce(${productionItems.title}, '') <> ''`,
        ),
      ),
    )
    // Own posts first so a format with a few tagged posts always gets them.
    .orderBy(
      ...(own ? [desc(sql`coalesce(${productionItems.format} = ${own}, false)`)] : []),
      sql`${productionItems.views} desc nulls last`,
    )
    .limit(CANDIDATES);
  const posts = pickPastPosts(rows, own, args.limit ?? PAST_POSTS_LIMIT);
  // The format's account is new (or hasn't synced): the brand's other
  // accounts on the same post type still speak in its voice.
  if (accountIds.length && posts.length < PAST_POSTS_MIN) {
    return loadPastPosts({ ...args, accountIds: [] });
  }
  return posts;
}
