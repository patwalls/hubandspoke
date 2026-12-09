import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { createTestProductionItem } from "@/test/factories";
import { loadPastPosts } from "./load-past-posts";

// format-opens-its-queue M4: the posts "From past posts" writes a Skill from.
describe("loadPastPosts", () => {
  it("reads the brand's published posts on the format's channel, own posts first", async () => {
    const brand = "starter-story";
    const tag = `vitest-past-${Date.now()}`;
    const postType = "threads"; // a channel the test can own: few real rows locally
    const base = { brand, status: "Published", postType } as const;
    const own = await createTestProductionItem({ ...base, format: tag, title: `${tag} own`, views: 10 });
    const top = await createTestProductionItem({ ...base, title: `${tag} top`, views: 9_000_000 });
    await createTestProductionItem({ ...base, status: "Idea", title: `${tag} idea`, views: 9_000_001 });
    await createTestProductionItem({ ...base, postType: "linkedin", title: `${tag} other channel`, views: 9_000_002 });
    await createTestProductionItem({ ...base, brand: "my-first-million", title: `${tag} other brand`, views: 9_000_003 });
    const gone = await createTestProductionItem({ ...base, title: `${tag} deleted`, views: 9_000_004 });
    await db.update(productionItems).set({ deletedAt: new Date() }).where(eq(productionItems.id, gone.id));

    const posts = await loadPastPosts({ brand, postTypes: [postType], formatName: tag, limit: 200 });
    const ids = posts.map((p) => p.id);
    expect(ids[0]).toBe(own.id);
    expect(ids).toContain(top.id);
    const titles = posts.map((p) => p.title ?? "");
    for (const bad of ["idea", "other channel", "other brand", "deleted"]) {
      expect(titles).not.toContain(`${tag} ${bad}`);
    }
  });

  it("falls back to the whole brand when the format's account has too few posts", async () => {
    const tag = `vitest-past-acct-${Date.now()}`;
    await createTestProductionItem({ brand: "starter-story", status: "Published", postType: "threads", title: `${tag} a`, views: 8_000_000 });
    const posts = await loadPastPosts({
      brand: "starter-story",
      postTypes: ["threads"],
      accountIds: ["00000000-0000-0000-0000-000000000000"],
      limit: 200,
    });
    expect(posts.map((p) => p.title)).toContain(`${tag} a`);
  });
});
