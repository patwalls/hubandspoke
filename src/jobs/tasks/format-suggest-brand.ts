// Worker-only: sort a brand's recent published posts with no format into its
// formats for the Formats page's "Suggest formats" review (posts-find-their-
// format M3). Enqueued (jobKey `format-suggest:<brand>`, so a second open
// while it runs doesn't stack) by POST /api/formats/suggestions when the
// review opens with unsorted posts. Structural rules first, then Haiku in
// batches of 25; picks land in format_suggestions. Idempotent: a post with a
// current suggestion is skipped, so a retry only does what's left.
// See docs/automation.md → format-suggest-brand.
import type { Task } from "graphile-worker";
import { suggestFormatsForBrand } from "@/lib/services/bulk-format-suggest";

export interface FormatSuggestBrandPayload {
  brand: string;
}

export const formatSuggestBrandTask: Task = async (rawPayload, helpers) => {
  const { brand } = rawPayload as FormatSuggestBrandPayload;
  const t0 = Date.now();
  const r = await suggestFormatsForBrand(brand, { signal: helpers.abortSignal });
  helpers.logger.info(
    `format-suggest-brand: ${brand} sorted=${r.sorted} rules=${r.structural} ai=${r.ai} none=${r.noFit} failedBatches=${r.failedBatches} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  if (r.failedBatches > 0 && r.sorted === 0) {
    throw new Error(`format-suggest-brand: every model batch failed for ${brand}`);
  }
};
