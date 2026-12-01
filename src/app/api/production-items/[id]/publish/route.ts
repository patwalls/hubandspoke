import { NextRequest, NextResponse } from "next/server";
import { invalidateReportCaches } from "@/lib/invalidate-report-caches";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentEvents, productionItems } from "@/lib/db/schema";
import { requireBrandEdit } from "@/lib/auth-guards";
import { brandOfProductionItem } from "@/lib/brand-access";
import { publishItemWithLink } from "@/lib/services/publish-item";
import {
  recordContentChanges,
  type ContentChange,
} from "@/lib/services/content-revisions";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/production-items/[id]/publish
 *
 * Single write site for the Published / Scheduled status transitions.
 * Today (and historically) the generic PUT /api/production-items route
 * accepted any combination of status / publishedLink / publishedDate
 * fields, so it was easy to leak a half-applied state:
 *   - status='Published' with no publishedLink
 *   - publishedLink set but status still 'Ready To Publish'
 *   - status='Published' but publishedDate null
 *
 * mode='publish' is `publishItemWithLink` (src/lib/services/publish-item.ts),
 * shared with Typefully's "published" so both write the same way.
 * This route enforces those invariants in one transaction:
 *   - mode='publish' REQUIRES a non-empty parseable link.
 *   - mode='publish' stamps publishedDate (body value or today UTC) and
 *     publishedAt (only when prior was null — preserves the original
 *     publish moment on subsequent edits, same rule the generic PUT
 *     uses at src/app/api/production-items/route.ts:634–657).
 *   - mode='schedule' flips status to 'Scheduled' and writes nothing
 *     else. Placeholder for full scheduling later.
 *
 * Mirrors the activity-feed events the PUT route emits:
 *   - one `status_change` row (contentEvents)
 *   - one `content_changed` row per field that moved
 *     (recordContentChanges).
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await requireBrandEdit(await brandOfProductionItem(id));
  if (guard.response) return guard.response;
  const actorUserId = (guard.session.user.id as string | undefined) ?? null;


  const body = (await request.json().catch(() => ({}))) as {
    mode?: unknown;
    link?: unknown;
    publishedDate?: unknown;
    expectedPublishAt?: unknown;
    noDate?: unknown;
  };

  const mode = body.mode;
  if (mode !== "publish" && mode !== "schedule") {
    return NextResponse.json(
      { error: "Body must include mode: 'publish' | 'schedule'." },
      { status: 400 },
    );
  }

  if (mode === "publish") {
    const result = await publishItemWithLink({
      id,
      link: typeof body.link === "string" ? body.link : "",
      actorUserId,
      publishedDate: typeof body.publishedDate === "string" ? body.publishedDate : null,
    });
    if (!result.ok) {
      const { ok: _ok, status, ...errBody } = result;
      return NextResponse.json(errBody, { status });
    }
    invalidateReportCaches({ brands: [result.item?.brand] });
    return NextResponse.json({ status: "ok", item: result.item });
  }

  const [existing] = await db
    .select({
      status: productionItems.status,
      publishedLink: productionItems.publishedLink,
      publishedDate: productionItems.publishedDate,
      publishedAt: productionItems.publishedAt,
      expectedPublishAt: productionItems.expectedPublishAt,
      scheduledNoDate: productionItems.scheduledNoDate,
      postType: productionItems.postType,
      accountId: productionItems.accountId,
      platformContentId: productionItems.platformContentId,
    })
    .from(productionItems)
    .where(eq(productionItems.id, id))
    .limit(1);
  if (!existing) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  // Build the field diff up front so the tx body stays small + readable.
  // `nextStatus` is the only field both modes touch.
  const updates: Record<string, unknown> = {};
  const changes: ContentChange[] = [];
  let nextStatus: "Scheduled";

  {
    nextStatus = "Scheduled";

    const noDate = body.noDate === true;

    // Optional operator-entered "expected go-live" time. Accept an ISO
    // string; null/empty clears it. Drives the schedule-reconcile matcher's
    // publish-time proximity signal. Not applicable (and ignored) when
    // noDate=true. Compare on epoch ms so re-saving the same time doesn't
    // emit a spurious change.
    let expectedNext: Date | null | undefined; // undefined = leave untouched
    if (!noDate) {
      const expRaw = body.expectedPublishAt;
      if (typeof expRaw === "string") {
        const trimmed = expRaw.trim();
        if (!trimmed) {
          expectedNext = null;
        } else {
          const d = new Date(trimmed);
          if (Number.isNaN(d.getTime())) {
            return NextResponse.json(
              { error: `"${trimmed}" is not a valid date/time.` },
              { status: 400 },
            );
          }
          expectedNext = d;
        }
      } else if (expRaw === null) {
        expectedNext = null;
      }
    } else {
      // Switching to no-date: clear any previously-set expected time.
      expectedNext = null;
    }

    const expectedChanged =
      expectedNext !== undefined &&
      (existing.expectedPublishAt?.getTime() ?? null) !==
        (expectedNext?.getTime() ?? null);

    const noDateChanged = noDate !== (existing.scheduledNoDate ?? false);
    const statusChanging = existing.status !== "Scheduled";

    if (!statusChanging && !expectedChanged && !noDateChanged) {
      // No-op — caller didn't change anything. Return the row as-is so
      // the UI's optimistic refetch doesn't need to special-case 200-but-
      // nothing-changed.
      return NextResponse.json({ status: "noop" });
    }

    if (statusChanging) {
      updates.status = "Scheduled";
      // Stamp the moment of scheduling once (first transition only) — the
      // reconcile sweep's give-up window is measured from here. A clear of
      // any prior needs-attention flag: re-scheduling restarts the clock.
      updates.scheduledAt = new Date();
      updates.scheduleNeedsAttentionAt = null;
      updates.scheduledNoDate = noDate;
      changes.push({
        target: { kind: "production_item_field", field: "status" },
        from: existing.status,
        to: "Scheduled",
      });
    } else if (noDateChanged) {
      // Re-scheduling with a different date mode — restart the clock so the
      // new sweep picks it up cleanly.
      updates.scheduledAt = new Date();
      updates.scheduleNeedsAttentionAt = null;
      updates.scheduledNoDate = noDate;
    }

    if (expectedChanged) {
      updates.expectedPublishAt = expectedNext;
    }
  }

  const inserted = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(productionItems)
      .set(updates)
      .where(eq(productionItems.id, id))
      .returning();

    if (changes.length > 0) {
      await recordContentChanges({
        tx,
        contentItemId: id,
        userId: actorUserId,
        source: { kind: "user" },
        changes,
      });
    }

    await tx.insert(contentEvents).values({
      contentItemId: id,
      userId: actorUserId,
      eventType: "status_change",
      payload: {
        type: "status_change",
        from: existing.status,
        to: nextStatus,
      },
    });

    return row;
  });
  // In Production / Content must show the new status now, not in a minute.
  invalidateReportCaches({ brands: [inserted?.brand] });

  return NextResponse.json({ status: "ok", item: inserted });
}
