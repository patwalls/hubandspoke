import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentEvents, users } from "@/lib/db/schema";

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
