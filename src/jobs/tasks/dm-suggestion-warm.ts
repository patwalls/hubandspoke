// Worker-only: pick the Attach-DM-keyword dialog's suggested destination for a
// post before anyone clicks Attach. Enqueued (jobKey `dm-suggestion-warm:<id>`)
// by POST /api/production-items/[id]/suggested-dm-destination/warm when an
// Instagram post without a keyword is opened; the pick (an LLM call, 4–12 s)
// is stored in dm_destination_suggestions, so the dialog answers at once.
// Idempotent: a stored suggestion whose inputs still match is left alone.
// See docs/automation.md → dm-suggestion-warm.
import type { Task } from "graphile-worker";
import { warmDmSuggestion } from "@/lib/services/dm-destination-suggestion";

export interface DmSuggestionWarmPayload {
  productionItemId: string;
}

export const dmSuggestionWarmTask: Task = async (rawPayload, helpers) => {
  const { productionItemId } = rawPayload as DmSuggestionWarmPayload;
  const t0 = Date.now();
  const result = await warmDmSuggestion(productionItemId);
  helpers.logger.info(
    `dm-suggestion-warm: ${productionItemId} ${result} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
};
