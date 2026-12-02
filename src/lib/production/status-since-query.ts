import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentEvents, productionItems, users } from "@/lib/db/schema";
import type { StatusMover } from "./status-holder";

export interface StatusSince {
  /** When the post entered `status` (ISO). */
  at: string;
  /** Who moved it there (full name; the UI shows the first name), if known. */
  by: string | null;
}

/**
 * When a post entered its current status and who moved it — the latest
 * status_change INTO that status (a no-op "Review → Review" save or an older
 * visit to the status never counts as the start). Null when the move
 * predates event recording. One indexed read; used by the post page's
 * status age (lib/production/status-age).
 */
export async function getStatusSince(
  itemId: string,
  status: string | null | undefined,
): Promise<StatusSince | null> {
  if (!status) return null;
  const [row] = await db
    .select({ at: contentEvents.createdAt, byName: users.name, byEmail: users.email })
    .from(contentEvents)
    .leftJoin(users, eq(users.id, contentEvents.userId))
    .where(
      and(
        eq(contentEvents.contentItemId, itemId),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'to' = ${status}`,
        sql`${contentEvents.payload}->>'from' IS DISTINCT FROM ${status}`,
      ),
    )
    .orderBy(desc(contentEvents.createdAt))
    .limit(1);
  if (!row) return null;
  return {
    at: row.at.toISOString(),
    by: row.byName || row.byEmail?.split("@")[0] || null,
  };
}

/**
 * Who moved this brand's posts OUT of `status` in the last 30 days, with
 * counts — the post page's "· with <name>" (lib/production/status-holder
 * decides whether one person is clear). Same shape as handoff's
 * getBrandReviewers, for any hand-off status.
 */
export async function getStatusMovers(
  brand: string | null | undefined,
  status: string | null | undefined,
): Promise<StatusMover[]> {
  if (!brand || !status) return [];
  const n = sql<number>`count(*)::int`;
  const rows = await db
    .select({ id: users.id, name: users.name, n })
    .from(contentEvents)
    .innerJoin(productionItems, eq(productionItems.id, contentEvents.contentItemId))
    .innerJoin(users, eq(users.id, contentEvents.userId))
    .where(
      and(
        eq(productionItems.brand, brand),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'from' = ${status}`,
        sql`${contentEvents.payload}->>'to' IS DISTINCT FROM ${status}`,
        sql`${contentEvents.createdAt} > now() - interval '30 days'`,
      ),
    )
    .groupBy(users.id, users.name)
    .orderBy(desc(n))
    .limit(5);
  return rows.map((r) => ({ id: r.id, name: r.name, n: Number(r.n) }));
}

/**
 * getStatusSince for many posts in one read — the header bell's
 * "now Published" / "still in Review · 3d" (lib/notifications/bell-status).
 * Same rule: the latest real move INTO each post's current status.
 * Returns id → ISO time; posts with no recorded move are absent.
 */
export async function getStatusSinceMany(
  itemIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(itemIds)];
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const rows = await db
    .selectDistinctOn([contentEvents.contentItemId], {
      id: contentEvents.contentItemId,
      at: contentEvents.createdAt,
    })
    .from(contentEvents)
    .innerJoin(productionItems, eq(productionItems.id, contentEvents.contentItemId))
    .where(
      and(
        inArray(contentEvents.contentItemId, ids),
        eq(contentEvents.eventType, "status_change"),
        sql`${contentEvents.payload}->>'to' = ${productionItems.status}`,
        sql`${contentEvents.payload}->>'from' IS DISTINCT FROM ${productionItems.status}`,
      ),
    )
    .orderBy(contentEvents.contentItemId, desc(contentEvents.createdAt));
  for (const r of rows) out.set(r.id, r.at.toISOString());
  return out;
}
