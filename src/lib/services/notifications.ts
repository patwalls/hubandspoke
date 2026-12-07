import { and, desc, eq, gt, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  contentComments,
  notifications,
  productionItems,
  users,
  type NotificationPayload,
} from "@/lib/db/schema";
import {
  sendAssignmentEmail,
  sendCommentEmail,
  sendMentionEmail,
} from "@/lib/email";
import { enqueue } from "@/jobs/enqueue";
import { postPath } from "@/lib/notifications/comment-link";
import { commentText } from "@/lib/comments/sanitize";

type EnqueueInput = {
  userId: string;
  kind: NotificationPayload["kind"];
  contentItemId?: string | null;
  commentId?: string | null;
  actorUserId?: string | null;
  payload: NotificationPayload;
  /**
   * The comment is only an @-mention (`isMentionOnly`). If this person got an
   * "assigned" notification on the same post in the last
   * ASSIGNMENT_FOLD_WINDOW_MS, the row still lands in their bell but no second
   * email goes out: the assignment email already told them. 66 of 66 bare
   * mentions in 30 days (2026-11) came ~6 s after assigning the same person.
   */
  foldIntoRecentAssignment?: boolean;
  /**
   * Bell row only, no email: the comment was posted with a handoff to this
   * person (`isHandoffNoteRecipient`), whose own "assigned" email is already
   * on its way (editor-handoffs M1).
   */
  inAppOnly?: boolean;
};

export const ASSIGNMENT_FOLD_WINDOW_MS = 10 * 60 * 1000;

/** How far back a comment can be and still be what a reply answers. */
export const REPLIED_TO_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The recipient's own latest comment on the same post, written before this
 * one (and within REPLIED_TO_WINDOW_MS of it) — what the comment most likely
 * answers. The comment/mention email quotes it above the reply
 * (mentions-land M3). Comments are flat, so "the last thing you said here"
 * is the thread. Null when they never commented there.
 */
export async function repliedToFor(
  recipientUserId: string,
  commentId: string,
): Promise<string | null> {
  const [comment] = await db
    .select({
      contentItemId: contentComments.contentItemId,
      createdAt: contentComments.createdAt,
    })
    .from(contentComments)
    .where(eq(contentComments.id, commentId))
    .limit(1);
  if (!comment) return null;

  const [prev] = await db
    .select({ body: contentComments.body })
    .from(contentComments)
    .where(
      and(
        eq(contentComments.contentItemId, comment.contentItemId),
        eq(contentComments.userId, recipientUserId),
        lt(contentComments.createdAt, comment.createdAt),
        gt(
          contentComments.createdAt,
          new Date(comment.createdAt.getTime() - REPLIED_TO_WINDOW_MS),
        ),
      ),
    )
    .orderBy(desc(contentComments.createdAt))
    .limit(1);
  if (!prev) return null;
  const text = commentText(prev.body).trim();
  return text || null;
}

function appBaseUrl(): string {
  // NEXTAUTH_URL is the single env that's already set everywhere the app runs
  // (local, Heroku). Falling back to relative paths in email would be useless.
  return (
    process.env.NEXTAUTH_URL?.replace(/\/$/, "") || "http://localhost:3000"
  );
}

/** How a notification reached its recipient: nothing (self, deactivated),
 *  the bell only, or the bell plus a queued email. The post page reads it back
 *  on an assignment so the assigner sees the editor was told. */
export type NotificationDelivery = "none" | "bell" | "email";

// Inserts a notification row and enqueues the matching email send on the
// background job queue. Skips self-notifications and users without a
// passwordHash (uninvited contractors synced from Notion).
export async function enqueueNotification(
  input: EnqueueInput,
): Promise<NotificationDelivery> {
  if (input.actorUserId && input.actorUserId === input.userId) return "none";

  const [recipient] = await db
    .select({ passwordHash: users.passwordHash, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);
  // Deactivated accounts get no notifications (in-app or email).
  if (!recipient || recipient.deactivatedAt) return "none";

  const [inserted] = await db
    .insert(notifications)
    .values({
      userId: input.userId,
      kind: input.kind,
      contentItemId: input.contentItemId ?? null,
      commentId: input.commentId ?? null,
      actorUserId: input.actorUserId ?? null,
      payload: input.payload,
    })
    .returning({ id: notifications.id });

  if (!inserted) return "none";
  if (!recipient.passwordHash) return "bell";
  if (input.inAppOnly) return "bell";

  if (input.foldIntoRecentAssignment && input.contentItemId) {
    const [assigned] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, input.userId),
          eq(notifications.contentItemId, input.contentItemId),
          eq(notifications.kind, "assigned"),
          gt(
            notifications.createdAt,
            new Date(Date.now() - ASSIGNMENT_FOLD_WINDOW_MS),
          ),
        ),
      )
      .limit(1);
    if (assigned) return "bell";
  }

  await enqueue("notification-send", { notificationId: inserted.id });
  return "email";
}

/**
 * Tell the editor of a post that it beat its account's usual
 * (wins-reach-makers M3). Called by the winner-notes cron right after it
 * writes the post's "why it won" note — notes are written once per post, so
 * this fires once per win; the existence check makes a retried run safe too.
 *
 * In-app only (the bell): the weekday morning My Work email already lists the
 * wins a person edited, so no email is queued here. production_items has no
 * producer column, so the editor is the one maker we can name.
 */
export async function notifyEditorOfWin(
  contentItemId: string,
  win: { lift: number; note: string },
): Promise<boolean> {
  const [item] = await db
    .select({ editorUserId: productionItems.editorUserId, title: productionItems.title })
    .from(productionItems)
    .where(eq(productionItems.id, contentItemId))
    .limit(1);
  if (!item?.editorUserId) return false;

  const [editor] = await db
    .select({ deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, item.editorUserId))
    .limit(1);
  if (!editor || editor.deactivatedAt) return false;

  const [already] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, item.editorUserId),
        eq(notifications.contentItemId, contentItemId),
        eq(notifications.kind, "win"),
      ),
    )
    .limit(1);
  if (already) return false;

  await db.insert(notifications).values({
    userId: item.editorUserId,
    kind: "win",
    contentItemId,
    payload: { kind: "win", title: item.title, lift: win.lift, note: win.note },
  });
  return true;
}

/**
 * Reconstruct the email payload from a notification row and send it. Exported
 * so the `notification-send` Graphile Worker task can re-deliver after a
 * retry without stashing PII in the queue payload.
 *
 * Idempotent: skips if `emailedAt` is already set.
 */
export async function sendEmailForNotification(
  notificationId: string,
): Promise<void> {
  const [row] = await db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      contentItemId: notifications.contentItemId,
      commentId: notifications.commentId,
      actorUserId: notifications.actorUserId,
      payload: notifications.payload,
      emailedAt: notifications.emailedAt,
    })
    .from(notifications)
    .where(eq(notifications.id, notificationId))
    .limit(1);
  if (!row || row.emailedAt) return;

  const [recipient] = await db
    .select({ email: users.email, name: users.name, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, row.userId))
    .limit(1);
  // Deactivated after the notification was queued → drop it, don't email.
  if (!recipient || recipient.deactivatedAt) return;

  let brand = "starter-story";
  if (row.contentItemId) {
    const [item] = await db
      .select({ brand: productionItems.brand })
      .from(productionItems)
      .where(eq(productionItems.id, row.contentItemId))
      .limit(1);
    if (item) brand = item.brand;
  }

  // A comment / mention email opens on its comment (mentions-land M1).
  const url = row.contentItemId
    ? `${appBaseUrl()}${postPath(brand, row.contentItemId, row.commentId)}`
    : appBaseUrl();

  let assignerName: string | null = null;
  if (row.actorUserId) {
    const [actor] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, row.actorUserId))
      .limit(1);
    assignerName = actor?.name || actor?.email || null;
  }

  const payload = row.payload as NotificationPayload;
  const repliedTo =
    (payload.kind === "comment" || payload.kind === "mention") && row.commentId
      ? await repliedToFor(row.userId, row.commentId)
      : null;
  if (payload.kind === "assigned") {
    await sendAssignmentEmail({
      to: recipient.email,
      name: recipient.name,
      itemTitle: payload.title,
      assignedByName: assignerName,
      itemUrl: url,
    });
  } else if (payload.kind === "comment") {
    await sendCommentEmail({
      to: recipient.email,
      name: recipient.name,
      itemTitle: payload.title,
      commentAuthor: payload.authorName || assignerName,
      commentBody: payload.excerpt,
      itemUrl: url,
      repliedTo,
    });
  } else if (payload.kind === "mention") {
    await sendMentionEmail({
      to: recipient.email,
      name: recipient.name,
      itemTitle: payload.title,
      commentAuthor: payload.authorName || assignerName,
      commentBody: payload.excerpt,
      itemUrl: url,
      repliedTo,
    });
  }

  await db
    .update(notifications)
    .set({ emailedAt: new Date() })
    .where(eq(notifications.id, notificationId));
}

/**
 * Tell the editor a create route just assigned a new post to (cross-post,
 * repost, repurpose with an editor picked in the queue). PUT
 * /api/production-items notifies on an editor change, but a post created
 * with its editor already set never goes through it — so from 2026-11-20,
 * when the queue started passing the editor on create, 11 of 11 such
 * assignments in 9 days reached nobody and the assigner followed each one
 * with a bare @-mention by hand. Self-assignment is skipped by
 * enqueueNotification. Never throws: a failed notice must not fail the create.
 */
export async function notifyAssignedOnCreate(input: {
  editorUserId: string | null | undefined;
  actorUserId: string;
  contentItemId: string;
  title: string | null;
}): Promise<NotificationDelivery> {
  if (!input.editorUserId) return "none";
  try {
    return await enqueueNotification({
      userId: input.editorUserId,
      kind: "assigned",
      contentItemId: input.contentItemId,
      actorUserId: input.actorUserId,
      payload: { kind: "assigned", title: input.title },
    });
  } catch (err) {
    console.error("[assignment] create-time editor notify failed", err);
    return "none";
  }
}
