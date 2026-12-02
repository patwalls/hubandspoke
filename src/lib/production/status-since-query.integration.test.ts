import { describe, it, expect } from "vitest";
import { db } from "@/lib/db";
import { contentEvents } from "@/lib/db/schema";
import { createTestProductionItem } from "@/test/factories";
import { getStatusSinceMany } from "./status-since-query";

// The bell's "now Published" / "still in Review" needs, per post, the latest
// real move INTO its current status — never an older visit, a no-op save, or
// a move into some other status.
describe("getStatusSinceMany", () => {
  it("returns the latest real move into each post's current status", async () => {
    const a = await createTestProductionItem({ status: "Review" });
    const b = await createTestProductionItem({ status: "Published" });
    const none = await createTestProductionItem({ status: "Review" });
    const t = (h: number) => new Date(Date.now() - h * 3_600_000);
    const move = (id: string, from: string, to: string, at: Date) => ({
      contentItemId: id,
      eventType: "status_change",
      payload: { type: "status_change", from, to } as never,
      createdAt: at,
    });
    await db.insert(contentEvents).values([
      move(a.id, "Assigned", "Review", t(50)), // older visit
      move(a.id, "Review", "Assigned", t(40)),
      move(a.id, "Assigned", "Review", t(30)), // ← the start
      move(a.id, "Review", "Review", t(10)), // no-op save
      move(b.id, "Ready To Publish", "Published", t(5)), // ← the start
      move(none.id, "Assigned", "Ready To Publish", t(2)), // not its status
    ]);

    const since = await getStatusSinceMany([a.id, b.id, none.id, a.id]);
    expect(Math.abs(Date.parse(since.get(a.id)!) - t(30).getTime())).toBeLessThan(2000);
    expect(Math.abs(Date.parse(since.get(b.id)!) - t(5).getTime())).toBeLessThan(2000);
    expect(since.has(none.id)).toBe(false);
    expect((await getStatusSinceMany([])).size).toBe(0);
  });
});
