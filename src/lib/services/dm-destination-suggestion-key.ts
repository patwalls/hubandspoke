import { createHash } from "node:crypto";

// Pure half of dm-destination-suggestion.ts (no DB import, unit-tested).

export const DM_SUGGESTION_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const CHANNEL = "instagram";

export interface DmSuggestionInputs {
  brand: string | null;
  postType: string | null;
  title: string | null;
  format: string | null;
  utmCampaign: string | null;
  pillarContentItemId: string | null;
  /** The current draft's caption for this post type — the only part of the
   *  draft the pick reads (no draft and an empty draft are both null). */
  caption: string | null;
}

/** Stable hash of everything the pick reads. Pure. */
export function dmSuggestionInputKey(inputs: DmSuggestionInputs): string {
  const ordered = [
    CHANNEL,
    inputs.brand,
    inputs.postType,
    inputs.title,
    inputs.format,
    inputs.utmCampaign,
    inputs.pillarContentItemId,
    inputs.caption || null,
  ];
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex").slice(0, 32);
}

/** A stored row answers only for the same inputs and while it's fresh. Pure. */
export function isUsableSuggestion(
  row: { inputKey: string; createdAt: Date } | null | undefined,
  key: string,
  now: number,
): boolean {
  return !!row && row.inputKey === key && now - row.createdAt.getTime() < DM_SUGGESTION_MAX_AGE_MS;
}
