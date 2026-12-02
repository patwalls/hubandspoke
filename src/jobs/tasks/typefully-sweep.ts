import type { Task } from "graphile-worker";
import {
  adoptHandedInTypefullyDraft,
  cleanupLeftoverTypefullyDraft,
  findLeftoverTypefullyDrafts,
  findPostsAwaitingTypefullyPublish,
  findPostsNeedingTypefullyDraft,
  findPostsWithHandedInTypefullyDraft,
  syncTypefullyPublished,
} from "@/lib/services/typefully-sync";

/**
 * Every 5 min:
 *  0. Every X / LinkedIn post handed in with a Typefully draft link in a
 *     comment (a writer drafted it there) → follow that draft as the post's
 *     own, so step 1 doesn't make a second one and step 2 marks it live.
 *  1. Every Ready To Publish X / LinkedIn post on a Typefully-linked account
 *     with no draft yet → enqueue `typefully-create-draft` (job key per post).
 *  2. Every post with a draft that isn't live here yet → read the draft from
 *     Typefully; published → mark the post Published with the live link.
 *     The webhook does the same instantly; this is the safety net for when
 *     Typefully has switched the webhook off (it did twice in 2026-05).
 *  3. Every post published by hand (or killed / deleted) that still has a
 *     Typefully draft → delete the draft, unless Typefully posted it itself.
 */
export const typefullySweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  let adopted = 0;
  let failed = 0;
  const handedIn = await findPostsWithHandedInTypefullyDraft();
  for (const c of handedIn) {
    try {
      const out = await adoptHandedInTypefullyDraft(c);
      if (out.kind === "adopted") adopted++;
    } catch (err) {
      failed++;
      helpers.logger.warn(`[typefully-sweep] adopt ${c.id} failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  const toDraft = await findPostsNeedingTypefullyDraft();
  for (const id of toDraft) {
    await helpers.addJob(
      "typefully-create-draft",
      { productionItemId: id },
      { jobKey: `typefully-create-draft-${id}`, jobKeyMode: "preserve_run_at", maxAttempts: 4 },
    );
  }

  let published = 0;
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
  let removed = 0;
  const leftovers = await findLeftoverTypefullyDrafts();
  for (const id of leftovers) {
    try {
      const out = await cleanupLeftoverTypefullyDraft(id);
      if (out.kind === "deleted") removed++;
    } catch (err) {
      failed++;
      helpers.logger.warn(`[typefully-sweep] cleanup ${id} failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  helpers.logger.info(
    `typefully-sweep adopted=${adopted}/${handedIn.length} drafts=${toDraft.length} checked=${awaiting.length} published=${published} removed=${removed}/${leftovers.length} failed=${failed} (${Date.now() - start}ms)`,
  );
};
