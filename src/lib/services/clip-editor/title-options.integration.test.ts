import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipIdeas } from "@/lib/db/schema";
import { createTestClipIdea, createTestProductionItem } from "@/test/factories";
import { loadOrWriteTitleOptions, sectionText } from "./title-options";

describe("sectionText", () => {
  it("keeps the segments that overlap the clip's window, in order", () => {
    const segs = [
      { startSec: 0, endSec: 9, text: "before" },
      { startSec: 9, endSec: 12, text: " starts inside " },
      { startSec: 12, endSec: 20, text: "middle" },
      { startSec: 20, endSec: 30, text: "after" },
    ];
    expect(sectionText(segs, 10, 20)).toBe("starts inside middle");
  });
});

describe("loadOrWriteTitleOptions (titles-learn M3)", () => {
  const titled = async (patch: Partial<typeof clipIdeas.$inferInsert> = {}) => {
    const pillar = await createTestProductionItem({ postType: "youtube_long" });
    const idea = await createTestClipIdea({ sourceProductionItemId: pillar.id });
    await db.update(clipIdeas).set({ onScreenTitle: "The hike that started a fossil business", ...patch }).where(eq(clipIdeas.id, idea.id));
    return idea;
  };

  it("writes them once for an older idea and stores them; the next ask reads the store", async () => {
    const idea = await titled();
    const write = vi.fn(async () => ({ ok: true as const, titles: ["This $500 Hike Started a Fossil Business", "Fossils Pay", "Why He Digs"] }));
    const first = await loadOrWriteTitleOptions(idea.id, { write });
    expect(first).toEqual({ ok: true, titles: ["This $500 Hike Started a Fossil Business", "Fossils Pay", "Why He Digs"], written: true });
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ currentTitle: "The hike that started a fossil business" }));
    const [row] = await db.select({ o: clipIdeas.titleOptions }).from(clipIdeas).where(eq(clipIdeas.id, idea.id));
    expect(row.o).toHaveLength(3);

    const again = await loadOrWriteTitleOptions(idea.id, { write });
    expect(again).toMatchObject({ ok: true, written: false });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("titles the writer stored with the idea (hook-v9) cost no call", async () => {
    const idea = await titled({ titleOptions: ["A", "B", "C"] });
    const write = vi.fn();
    expect(await loadOrWriteTitleOptions(idea.id, { write })).toEqual({ ok: true, titles: ["A", "B", "C"], written: false });
    expect(write).not.toHaveBeenCalled();
  });

  it("an idea with no AI title gets none; a failed write stores nothing", async () => {
    const pillar = await createTestProductionItem({ postType: "youtube_long" });
    const plain = await createTestClipIdea({ sourceProductionItemId: pillar.id });
    const write = vi.fn();
    expect(await loadOrWriteTitleOptions(plain.id, { write })).toEqual({ ok: false, reason: "no_title" });
    expect(write).not.toHaveBeenCalled();

    const idea = await titled();
    const failed = await loadOrWriteTitleOptions(idea.id, { write: async () => ({ ok: false, failure: { reason: "llm-empty" } }) });
    expect(failed).toEqual({ ok: false, reason: "failed" });
    const [row] = await db.select({ o: clipIdeas.titleOptions }).from(clipIdeas).where(eq(clipIdeas.id, idea.id));
    expect(row.o).toBeNull();
  });
});
