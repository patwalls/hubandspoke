import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import {
  createTestClipIdea,
  createTestContentEvent,
  createTestFormat,
  createTestProductionItem,
} from "@/test/factories";
import { formatQueue } from "./format-queue";

const DAY = 24 * 60 * 60 * 1000;

// format-opens-its-queue M2/M3: the format page's Queue links count this
// format's Idea rows the way the Queue's tabs and its "Last 30 days" view do.
describe("formatQueue", () => {
  it("counts a clip format's waiting ideas per tab, aged by first edit", async () => {
    const fmt = await createTestFormat({ isClippableFormat: true });
    const brand = fmt.brand;
    const pillar = await createTestProductionItem({ brand, status: "Published" });
    const idea = await createTestClipIdea({ sourceProductionItemId: pillar.id });
    const base = { brand, format: fmt.name, status: "Idea", sourceType: "repurposed" } as const;

    await createTestProductionItem({ ...base, sourceClipIdeaId: idea.id }); // clip tab, recent
    await createTestProductionItem({ ...base, createdAt: new Date(Date.now() - 2 * DAY) }); // Triggered, recent
    const oldEdited = await createTestProductionItem({ ...base, createdAt: new Date(Date.now() - 90 * DAY) });
    await createTestContentEvent({ contentItemId: oldEdited.id, createdAt: new Date(Date.now() - 3 * DAY) }); // recent by edit
    await createTestProductionItem({ ...base, createdAt: new Date(Date.now() - 90 * DAY) }); // Triggered, older
    // Not waiting: killed, deleted, cross-post.
    await createTestProductionItem({ ...base, status: "Killed" });
    const deleted = await createTestProductionItem({ ...base });
    await db.update(productionItems).set({ deletedAt: new Date() }).where(eq(productionItems.id, deleted.id));
    await createTestProductionItem({ ...base, sourceType: "cross_post" });

    const links = await formatQueue(fmt);
    expect(links.map((l) => [l.kind, l.waiting, l.older])).toEqual([
      ["clip", 1, 0],
      ["triggered", 2, 1],
    ]);
  });
});
