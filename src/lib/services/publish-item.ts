import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentEvents, productionItems } from "@/lib/db/schema";
import type { ContentChangeSource } from "@/lib/db/schema";
import {
  recordContentChanges,
  type ContentChange,
} from "@/lib/services/content-revisions";
import { scheduleVelocitySnapshots } from "@/jobs/tasks/capture-velocity-snapshot";
import { validatePublishedLinkPlatform } from "@/lib/published-link-validation";
import { derivePlatformContentId } from "@/lib/platform-url";
import { findCrossAccountDuplicate } from "@/lib/services/production-items-dedup";
import { publishDuplicateAction } from "@/lib/services/publish-duplicate";
import { mergeProductionItems } from "@/lib/services/merge-production-items";

export type PublishItemResult =
  | { ok: true; item: typeof productionItems.$inferSelect }
  | {
      ok: false;
      status: number;
      error: string;
      code?: "DUPLICATE_URL";
      existingItemId?: string;
      existingAccountHandle?: string | null;
    };

/**
 * Mark a post Published with its live link — the one write behind the
 * Publish dialog (`POST /api/production-items/[id]/publish`, mode=publish)
 * and Typefully's "published" (webhook + `typefully-sweep`). In one tx:
 * status, publishedLink, publishedDate (given or today UTC), publishedAt
 * (first time only), the dedup key; then one `status_change` event and a
 * `content_changed` row per field that moved. A synced row for the same
 * live post on this account is folded in; another account's row is refused.
 *
 * Web callers bust the report caches after (`invalidateReportCaches`); it
 * needs a Next request context, so it can't live here — the worker calls
 * this too, and its writes reach the reports on their next rebuild.
 */
export async function publishItemWithLink(args: {
  id: string;
  link: string;
  actorUserId: string | null;
  source?: ContentChangeSource;
  publishedDate?: string | null;
}): Promise<PublishItemResult> {
  const { id, actorUserId } = args;
  const linkRaw = args.link.trim();
  if (!linkRaw) {
    return { ok: false, status: 400, error: "A published link is required to publish this item." };
  }
  try {
    new URL(linkRaw);
  } catch {
    return { ok: false, status: 400, error: `"${linkRaw}" is not a valid URL.` };
  }

  const [existing] = await db
    .select({
      status: productionItems.status,
      publishedLink: productionItems.publishedLink,
      publishedDate: productionItems.publishedDate,
      publishedAt: productionItems.publishedAt,
      postType: productionItems.postType,
      accountId: productionItems.accountId,
      platformContentId: productionItems.platformContentId,
    })
    .from(productionItems)
    .where(eq(productionItems.id, id))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Item not found" };

  // A TikTok link on an Instagram Reel row is refused, whichever screen sent it.
  const linkMismatch = validatePublishedLinkPlatform(linkRaw, existing.postType);
  if (linkMismatch) return { ok: false, status: 400, error: linkMismatch };

  // Store the dedup key with the link, as the generic PUT does. If the
  // account sync got there first, fold its row into this one; another
  // account's row means the link or the account is wrong.
  const contentId = derivePlatformContentId(existing.postType, linkRaw);
  const action = publishDuplicateAction(
    existing.accountId,
    await findCrossAccountDuplicate({ platformContentId: contentId, excludeId: id }),
  );
  if (action.kind === "conflict") {
    return {
      ok: false,
      status: 409,
      error: `This link is already tracked on @${action.duplicate.accountHandle ?? "another account"}. Open that item instead, or fix the link.`,
      code: "DUPLICATE_URL",
      existingItemId: action.duplicate.id,
      existingAccountHandle: action.duplicate.accountHandle,
    };
  }
  if (action.kind === "merge") {
    const merged = await mergeProductionItems(id, action.duplicateId, actorUserId, {
      forceKeeperId: id,
    });
    if (!merged.success) return { ok: false, status: 500, error: merged.message };
  }

  const updates: Record<string, unknown> = {
    status: "Published",
    publishedLink: linkRaw,
    // Publishing resolves any "needs attention" state (e.g. the Scheduled
    // tab's Mark-published action).
    scheduleNeedsAttentionAt: null,
  };
  if (action.kind !== "skip-key" && contentId !== existing.platformContentId) {
    updates.platformContentId = contentId;
  }

  const dateRaw = (args.publishedDate ?? "").trim();
  const dateStr = (() => {
    if (dateRaw) {
      const d = new Date(dateRaw);
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
  })();
  updates.publishedDate = dateStr;
  // publishedAt is THE precise publish moment; a republish keeps the first.
  if (existing.publishedAt == null) updates.publishedAt = new Date();

  const changes: ContentChange[] = [];
  if (existing.status !== "Published") {
    changes.push({
      target: { kind: "production_item_field", field: "status" },
      from: existing.status,
      to: "Published",
    });
  }
  if (existing.publishedLink !== linkRaw) {
    changes.push({
      target: { kind: "production_item_field", field: "publishedLink" },
      from: existing.publishedLink,
      to: linkRaw,
    });
  }
  if (existing.publishedDate !== dateStr) {
    changes.push({
      target: { kind: "production_item_field", field: "publishedDate" },
      from: existing.publishedDate,
      to: dateStr,
    });
  }

  const row = await db.transaction(async (tx) => {
    const [r] = await tx
      .update(productionItems)
      .set(updates)
      .where(eq(productionItems.id, id))
      .returning();
    if (changes.length > 0) {
      await recordContentChanges({
        tx,
        contentItemId: id,
        userId: actorUserId,
        source: args.source ?? { kind: "user" },
        changes,
      });
    }
    await tx.insert(contentEvents).values({
      contentItemId: id,
      userId: actorUserId,
      eventType: "status_change",
      payload: { type: "status_change", from: existing.status, to: "Published" },
    });
    return r;
  });

  if (row?.publishedAt) {
    try {
      await scheduleVelocitySnapshots(row.id, row.publishedAt);
    } catch (err) {
      console.error("[publish] scheduleVelocitySnapshots failed", err);
    }
  }
  return { ok: true, item: row };
}
