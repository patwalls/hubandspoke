import type { Task } from "graphile-worker";
import { createTypefullyDraftForPost } from "@/lib/services/typefully-sync";

export interface TypefullyCreateDraftPayload {
  productionItemId: string;
}

/**
 * Make the Typefully draft for one X / LinkedIn post: the draft's text, the
 * post's video or images, and (X) the reply-CTA as post 2 of the thread.
 * Enqueued by `typefully-sweep` for every Ready To Publish post on a
 * Typefully-linked account, and by the status pill's Re-run.
 *
 * Soft-skips (returns) when the post is gone, already has a draft, isn't
 * X/LinkedIn, is already live, or its account has no Typefully social set.
 * Typefully / media errors land on `typefully_error` and throw (retried).
 */
export const typefullyCreateDraftTask: Task = async (rawPayload, helpers) => {
  const { productionItemId } = rawPayload as TypefullyCreateDraftPayload;
  const out = await createTypefullyDraftForPost(productionItemId, {
    signal: helpers.abortSignal,
    log: (m) => helpers.logger.info(m),
  });
  helpers.logger.info(
    out.kind === "created"
      ? `[typefully] item ${productionItemId} draft=${out.draftId} media=${out.mediaCount}`
      : `[typefully] item ${productionItemId} skip: ${out.reason}`,
  );
};
