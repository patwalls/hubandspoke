import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestClipIdea, createTestProductionItem } from "@/test/factories";
import { getVideosWorthCutting } from "./query";

// clips-win-by-video M4: the Monday email's "videos still worth cutting" read.
// A brand of its own so the brand-wide usual clip is only these rows.
describe("getVideosWorthCutting", () => {
  it("names winning videos with open ideas, biggest win first; leaves out losers, used-up and deleted videos", async () => {
    const brand = `vitest-wins-${randomUUID().slice(0, 8)}`;
    const video = (title: string, extra: { deletedAt?: Date } = {}) =>
      createTestProductionItem({ brand, title, accountId: null, postType: "youtube_long", ...extra });
    const usual = await video("Usual video");
    const hot = await video("Hot video");
    const warm = await video("Warm video");
    const usedUp = await video("Used-up video");
    const gone = await video("Deleted video", { deletedAt: new Date() });

    // Published clips: ten at 100 views set the usual; the others win.
    const clips = async (pillar: string, views: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const idea = await createTestClipIdea({ sourceProductionItemId: pillar, status: "assigned" });
        await createTestProductionItem({ brand, accountId: null, views, pillarContentItemId: pillar, sourceClipIdeaId: idea.id });
      }
    };
    await clips(usual.id, 100, 10);
    await clips(hot.id, 2000, 2);
    await clips(warm.id, 300, 2);
    await clips(usedUp.id, 5000, 1);
    await clips(gone.id, 5000, 1);
    // Ideas still in the queue: none left on the used-up video (killed doesn't count).
    for (const v of [usual, hot, hot, warm, gone]) await createTestClipIdea({ sourceProductionItemId: v.id });
    await createTestClipIdea({ sourceProductionItemId: usedUp.id, status: "killed" });

    const out = await getVideosWorthCutting(brand, 3);
    expect(out.map((v) => [v.title, v.ideasLeft, Math.round(v.win.ratio)])).toEqual([
      ["Hot video", 2, 20],
      ["Warm video", 1, 3],
    ]);
  });

  it("returns nothing for a brand with no clips", async () => {
    expect(await getVideosWorthCutting(`vitest-none-${randomUUID().slice(0, 8)}`, 3)).toEqual([]);
  });
});
