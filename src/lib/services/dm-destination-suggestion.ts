import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  contentDrafts,
  dmDestinationSuggestions,
  productionItems,
  type ContentDraftContent,
} from "@/lib/db/schema";
import { PLATFORM_FIELD_MAP, type PostType } from "@/lib/platform-field-schemas";
import { suggestCtaDestination } from "@/lib/services/draft-algorithm/tracked-cta";
import { dmSuggestionInputKey, isUsableSuggestion } from "./dm-destination-suggestion-key";

export { DM_SUGGESTION_MAX_AGE_MS } from "./dm-destination-suggestion-key";

/**
 * The Attach-DM-keyword dialog's suggested destination (the post's CTA target
 * + utm) is an LLM pick that takes 4–12 s. Its answer only changes when what
 * the pick reads changes, so it's kept per post in `dm_destination_suggestions`
 * under a hash of those inputs (`dmSuggestionInputKey`):
 *
 * - `warmDmSuggestion` (worker task `dm-suggestion-warm`, enqueued when an
 *   Instagram post without a keyword is opened) computes it ahead of the click.
 * - `cachedDmSuggestion` (the dialog's GET, `ensureDmKeyword`) answers from the
 *   row when its key still matches and it is under `DM_SUGGESTION_MAX_AGE_MS`
 *   old (lead magnets and episodes change slowly), else picks and stores.
 */

async function loadInputKey(itemId: string): Promise<string | null> {
  const [item] = await db
    .select({
      brand: productionItems.brand,
      postType: productionItems.postType,
      title: productionItems.title,
      format: productionItems.format,
      utmCampaign: productionItems.utmCampaign,
      pillarContentItemId: productionItems.pillarContentItemId,
    })
    .from(productionItems)
    .where(eq(productionItems.id, itemId))
    .limit(1);
  if (!item) return null;
  const [draft] = await db
    .select({ content: contentDrafts.content })
    .from(contentDrafts)
    .where(and(eq(contentDrafts.productionItemId, itemId), eq(contentDrafts.isCurrent, true)))
    .limit(1);
  return dmSuggestionInputKey({ ...item, caption: captionOf(item.postType, draft?.content) });
}

/** The caption the CTA pick reads (same rule as suggestCtaDestination). */
function captionOf(postType: string | null, content: unknown): string | null {
  if (!postType || !content) return null;
  const key = PLATFORM_FIELD_MAP[postType as PostType]?.caption ?? null;
  const raw = key ? (content as ContentDraftContent)[key] : null;
  return Array.isArray(raw) ? raw.join("\n") : typeof raw === "string" ? raw : null;
}

async function readRow(itemId: string) {
  const [row] = await db
    .select()
    .from(dmDestinationSuggestions)
    .where(eq(dmDestinationSuggestions.productionItemId, itemId))
    .limit(1);
  return row ?? null;
}

/** True when a usable suggestion is already stored (no pick needed). */
export async function hasFreshDmSuggestion(itemId: string): Promise<boolean> {
  const key = await loadInputKey(itemId);
  if (!key) return false;
  return isUsableSuggestion(await readRow(itemId), key, Date.now());
}

/**
 * The suggested destination for a post: from the stored row when it still
 * matches, else a fresh pick (stored when it found one). Throws only what
 * `suggestCtaDestination` throws.
 */
export async function cachedDmSuggestion(
  itemId: string,
  deps: { pick?: typeof suggestCtaDestination } = {},
): Promise<string | null> {
  const key = await loadInputKey(itemId);
  if (!key) return null;
  const row = await readRow(itemId);
  if (isUsableSuggestion(row, key, Date.now())) return row!.destination;

  const destination = await (deps.pick ?? suggestCtaDestination)({
    productionItemId: itemId,
    channel: "instagram",
  });
  if (destination) {
    await db
      .insert(dmDestinationSuggestions)
      .values({ productionItemId: itemId, inputKey: key, destination })
      .onConflictDoUpdate({
        target: dmDestinationSuggestions.productionItemId,
        set: { inputKey: key, destination, createdAt: new Date() },
      });
  }
  return destination;
}

/** Worker entry: make sure a usable suggestion is stored. */
export async function warmDmSuggestion(itemId: string): Promise<"cached" | "picked" | "none"> {
  if (await hasFreshDmSuggestion(itemId)) return "cached";
  return (await cachedDmSuggestion(itemId)) ? "picked" : "none";
}
