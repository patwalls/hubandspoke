import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { createTestProductionItem } from "@/test/factories";
import { cachedDmSuggestion, hasFreshDmSuggestion } from "./dm-destination-suggestion";

describe("cachedDmSuggestion", () => {
  it("picks once, answers from the stored row, and picks again when the post changes", async () => {
    const item = await createTestProductionItem({ postType: "instagram_reel" });
    const pick = vi.fn(async () => "https://starterstory.com/ep?utm_source=starterstory");

    expect(await hasFreshDmSuggestion(item.id)).toBe(false);
    expect(await cachedDmSuggestion(item.id, { pick })).toBe("https://starterstory.com/ep?utm_source=starterstory");
    expect(await hasFreshDmSuggestion(item.id)).toBe(true);
    expect(await cachedDmSuggestion(item.id, { pick })).toBe("https://starterstory.com/ep?utm_source=starterstory");
    expect(pick).toHaveBeenCalledTimes(1);

    await db.update(productionItems).set({ utmCampaign: "changed-campaign" }).where(eq(productionItems.id, item.id));
    expect(await hasFreshDmSuggestion(item.id)).toBe(false);
    await cachedDmSuggestion(item.id, { pick });
    expect(pick).toHaveBeenCalledTimes(2);
  });

  it("stores nothing when the pick finds no destination", async () => {
    const item = await createTestProductionItem({ postType: "instagram_reel" });
    const pick = vi.fn(async () => null);
    expect(await cachedDmSuggestion(item.id, { pick })).toBeNull();
    expect(await hasFreshDmSuggestion(item.id)).toBe(false);
  });
});
