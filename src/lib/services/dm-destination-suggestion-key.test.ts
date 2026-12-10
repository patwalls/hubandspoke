import { describe, expect, it } from "vitest";
import {
  DM_SUGGESTION_MAX_AGE_MS,
  dmSuggestionInputKey,
  isUsableSuggestion,
  type DmSuggestionInputs,
} from "./dm-destination-suggestion-key";

const base: DmSuggestionInputs = {
  brand: "starter-story",
  postType: "instagram_reel",
  title: "How she hit $10k MRR",
  format: "Founder story",
  utmCampaign: "jane-doe-12",
  pillarContentItemId: null,
  caption: "Comment SALES for the playbook",
};

describe("dmSuggestionInputKey", () => {
  it("is the same for the same inputs", () => {
    expect(dmSuggestionInputKey({ ...base })).toBe(dmSuggestionInputKey(base));
  });

  it("changes when the caption is edited (the pick reads it)", () => {
    const edited = { ...base, caption: "Comment GROWTH for the guide" };
    expect(dmSuggestionInputKey(edited)).not.toBe(dmSuggestionInputKey(base));
  });

  it("changes with the utm campaign, format and pillar", () => {
    const key = dmSuggestionInputKey(base);
    expect(dmSuggestionInputKey({ ...base, utmCampaign: "other" })).not.toBe(key);
    expect(dmSuggestionInputKey({ ...base, format: "Tech stack" })).not.toBe(key);
    expect(dmSuggestionInputKey({ ...base, pillarContentItemId: "p-1" })).not.toBe(key);
  });

  // Opening a post creates an empty current draft: a pick made before that
  // (no draft) must still answer after it (empty caption).
  it("treats no caption and an empty caption alike", () => {
    expect(dmSuggestionInputKey({ ...base, caption: null })).toBe(dmSuggestionInputKey({ ...base, caption: "" }));
  });
});

describe("isUsableSuggestion", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const key = dmSuggestionInputKey(base);

  it("answers from a fresh row with the same inputs", () => {
    expect(isUsableSuggestion({ inputKey: key, createdAt: new Date(now - 60_000) }, key, now)).toBe(true);
  });

  it("misses when the inputs changed since the pick", () => {
    expect(isUsableSuggestion({ inputKey: "old", createdAt: new Date(now - 60_000) }, key, now)).toBe(false);
  });

  it("misses when the row is older than the max age, or absent", () => {
    expect(isUsableSuggestion({ inputKey: key, createdAt: new Date(now - DM_SUGGESTION_MAX_AGE_MS - 1) }, key, now)).toBe(false);
    expect(isUsableSuggestion(null, key, now)).toBe(false);
  });
});
