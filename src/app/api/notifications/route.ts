import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guards";
import { and, count, desc, eq, gte, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  notifications,
  productionItems,
  users,
} from "@/lib/db/schema";
import { toNotificationItem } from "@/lib/notifications/to-item";
import { badgeWindowStart } from "@/lib/notifications/unread";
import { getStatusSinceMany } from "@/lib/production/status-since-query";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const session = guard.session;

  const userId = session.user.id;
  const url = new URL(request.url);
  const limitParam = Number(url.searchParams.get("limit") || DEFAULT_LIMIT);
  const limit = Math.min(Math.max(1, limitParam), MAX_LIMIT);
  const unreadOnly = url.searchParams.get("unread") === "1";

  const where = unreadOnly
    ? and(eq(notifications.userId, userId), isNull(notifications.readAt))
    : eq(notifications.userId, userId);

  const rows = await db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      contentItemId: notifications.contentItemId,
      commentId: notifications.commentId,
      actorUserId: notifications.actorUserId,
      payload: notifications.payload,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      itemTitle: productionItems.title,
      itemBrand: productionItems.brand,
      itemPostType: productionItems.postType,
      itemStatus: productionItems.status,
      actorName: users.name,
      actorEmail: users.email,
      actorAvatarUrl: users.avatarUrl,
    })
    .from(notifications)
    .leftJoin(
      productionItems,
      eq(productionItems.id, notifications.contentItemId)
    )
    .leftJoin(users, eq(users.id, notifications.actorUserId))
    .where(where)
    .orderBy(desc(notifications.createdAt))
    .limit(limit);

  // The badge: unread from the last 14 days only (src/lib/notifications/unread.ts).
  const [{ value: unreadCount }] = await db
    .select({ value: count() })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        gte(notifications.createdAt, badgeWindowStart()),
      )
    );

  // Where each post stands now ("now Published", "still in Review · 3d").
  const since = await getStatusSinceMany(
    rows.flatMap((r) => (r.contentItemId ? [r.contentItemId] : [])),
  );

  return NextResponse.json({
    items: rows.map((r) =>
      toNotificationItem({
        ...r,
        itemStatusSince: r.contentItemId ? (since.get(r.contentItemId) ?? null) : null,
      }),
    ),
    unreadCount: Number(unreadCount),
  });
}
