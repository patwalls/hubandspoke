import type { Task } from "graphile-worker";
import {
  findPostsAwaitingTypefullyPublish,
  findPostsNeedingTypefullyDraft,
  syncTypefullyPublished,
} from "@/lib/services/typefully-sync";

/**
 * Every 5 min:
 *  1. Every Ready To Publish X / LinkedIn post on a Typefully-linked account
 *     with no draft yet → enqueue `typefully-create-draft` (job key per post).
 *  2. Every post with a draft that isn't live here yet → read the draft from
 *     Typefully; published → mark the post Published with the live link.
 *     The webhook does the same instantly; this is the safety net for when
 *     Typefully has switched the webhook off (it did twice in 2026-05).
 */
export const typefullySweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  const toDraft = await findPostsNeedingTypefullyDraft();
  for (const id of toDraft) {
    await helpers.addJob(
      "typefully-create-draft",
      { productionItemId: id },
      { jobKey: `typefully-create-draft-${id}`, jobKeyMode: "preserve_run_at", maxAttempts: 4 },
    );
  }

  let published = 0;
  let failed = 0;
  const awaiting = await findPostsAwaitingTypefullyPublish();
  for (const id of awaiting) {
    try {
      const out = await syncTypefullyPublished(id);
      if (out.kind === "published") published++;
      if (out.kind === "failed") failed++;
    } catch (err) {
      failed++;
      helpers.logger.warn(`[typefully-sweep] check ${id} failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  helpers.logger.info(
    `typefully-sweep drafts=${toDraft.length} checked=${awaiting.length} published=${published} failed=${failed} (${Date.now() - start}ms)`,
  );
};
