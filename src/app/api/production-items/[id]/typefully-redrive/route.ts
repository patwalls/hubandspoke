import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { requireBrandEdit } from "@/lib/auth-guards";
import { brandOfProductionItem } from "@/lib/brand-access";
import { enqueue } from "@/jobs/enqueue";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Re-drive the most recent typefully-create-draft job for a production_item,
 * or enqueue a fresh one if no prior job exists. Surfaced as the "Re-run"
 * button in the Typefully status pill.
 *
 * Behavior:
 *   - If a queue job exists: release lock + reset attempts + bump run_at to
 *     now() so a live worker picks it up immediately.
 *   - If no queue job exists (e.g. the original enqueue call failed): enqueue
 *     a brand-new typefully-create-draft job.
 */
export async function POST(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const guard = await requireBrandEdit(await brandOfProductionItem(id));
  if (guard.response) return guard.response;

  const [item] = await db
    .select({
      id: productionItems.id,
      publishedLink: productionItems.publishedLink,
      typefullyDraftId: productionItems.typefullyDraftId,
    })
    .from(productionItems)
    .where(eq(productionItems.id, id))
    .limit(1);
  if (!item) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // Block creating a fresh draft for posts already live on the platform —
  // there's no value in drafting a post that's already published. Existing
  // drafts (typefullyDraftId set) can still be re-driven, e.g. to re-pull
  // metadata after a Typefully-side change.
  if (item.publishedLink && !item.typefullyDraftId) {
    return NextResponse.json(
      {
        error:
          "This post is already published — no Typefully draft will be created.",
      },
      { status: 400 },
    );
  }

  // A stored error is what keeps typefully-sweep from retrying the post;
  // Re-run is the person saying "try again", so clear it.
  await db
    .update(productionItems)
    .set({ typefullyError: null })
    .where(eq(productionItems.id, id));

  // graphile-worker 0.16+ stores task identifiers in `_private_tasks`, not on
  // `_private_jobs` directly. Look up the integer task_id once, then filter.
  const taskRows = (await db.execute(sql`
    SELECT id FROM graphile_worker._private_tasks WHERE identifier = 'typefully-create-draft'
  `)) as unknown as Array<{ id: number }>;
  const taskId = taskRows[0]?.id ?? null;

  const updated = taskId
    ? ((await db.execute(sql`
        UPDATE graphile_worker._private_jobs
        SET locked_at = NULL,
            locked_by = NULL,
            attempts = 0,
            run_at = now(),
            last_error = NULL
        WHERE task_id = ${taskId}
          AND payload->>'productionItemId' = ${id}
          AND id IN (
            SELECT id FROM graphile_worker._private_jobs
            WHERE task_id = ${taskId}
              AND payload->>'productionItemId' = ${id}
            ORDER BY id DESC
            LIMIT 1
          )
        RETURNING id::text
      `)) as unknown as Array<{ id: string }>)
    : [];

  if (updated[0]) {
    return NextResponse.json({
      ok: true,
      redriven: { jobId: updated[0].id, taskIdentifier: "typefully-create-draft" },
    });
  }

  // No prior job — enqueue fresh.
  await enqueue("typefully-create-draft", { productionItemId: id });
  return NextResponse.json({ ok: true, enqueued: true });
}
