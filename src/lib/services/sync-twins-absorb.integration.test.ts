import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { createTestAccount, createTestProductionItem } from "@/test/factories";
import { absorbSyncTwins } from "./sync-twins-absorb";

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

async function row(id: string) {
  const [r] = await db.select().from(productionItems).where(eq(productionItems.id, id));
  return r;
}

// 2026-11-30: 374 LinkedIn/Facebook posts published by pasting a link had a
// second, format-less row the sync made before M1 (#276). The sweep folds the
// sync's row into the person's.
describe("absorbSyncTwins", () => {
  it("merges the sync's row into the pasted row and gives it the platform id", async () => {
    const sfx = uniq();
    const acct = await createTestAccount({
      platform: "linkedin",
      isActive: true,
      url: `https://www.linkedin.com/company/vitest-${sfx}/`,
    });
    const at = new Date("2026-11-20T15:00:00.000Z");
    const shareId = `7111${sfx}`;
    const activityId = `7222${sfx}`;
    const pasted = await createTestProductionItem({
      accountId: acct.id,
      postType: "linkedin",
      platform: ["LinkedIn"],
      createdVia: "api:cross-post",
      sourceType: "cross_post",
      status: "Published",
      format: "Instagram PLAYBOOK",
      publishedAt: at,
      publishedLink: `https://www.linkedin.com/feed/update/urn:li:share:${shareId}`,
      platformContentId: shareId,
    });
    const twin = await createTestProductionItem({
      accountId: acct.id,
      postType: "linkedin",
      platform: ["LinkedIn"],
      createdVia: "sync:account-content",
      status: "Published",
      format: null,
      publishedAt: new Date(at.getTime() + 2 * 60_000),
      publishedLink: `https://www.linkedin.com/posts/vitest_slug-activity-${activityId}-abcd`,
      platformContentId: activityId,
      views: 1234,
    });

    const result = await absorbSyncTwins(acct.id);
    expect(result).toEqual({ merged: 1, failed: 0 });

    const kept = await row(pasted.id);
    expect(kept.deletedAt).toBeNull();
    expect(kept.platformContentId).toBe(activityId);
    expect(kept.views).toBe(1234);
    expect(kept.format).toBe("Instagram PLAYBOOK");
    expect(kept.publishedLink).toContain(`urn:li:share:${shareId}`);
    expect((await row(twin.id)).deletedAt).not.toBeNull();

    // Idempotent: nothing left to pair.
    expect(await absorbSyncTwins(acct.id)).toEqual({ merged: 0, failed: 0 });
  });

  it("leaves a sync row alone when the pasted row's link is one the sync reads", async () => {
    const sfx = uniq();
    const acct = await createTestAccount({
      platform: "facebook",
      isActive: true,
      url: `https://www.facebook.com/vitest${sfx}`,
    });
    const at = new Date("2026-11-20T15:00:00.000Z");
    await createTestProductionItem({
      accountId: acct.id,
      postType: "facebook_post",
      createdVia: "api:cross-post",
      status: "Published",
      publishedAt: at,
      publishedLink: `https://www.facebook.com/vitest${sfx}/posts/9${sfx}`,
      platformContentId: `9${sfx}`,
    });
    const other = await createTestProductionItem({
      accountId: acct.id,
      postType: "facebook_post",
      createdVia: "sync:account-content",
      status: "Published",
      publishedAt: new Date(at.getTime() + 60_000),
      publishedLink: `https://www.facebook.com/vitest${sfx}/posts/8${sfx}`,
      platformContentId: `8${sfx}`,
    });

    expect(await absorbSyncTwins(acct.id)).toEqual({ merged: 0, failed: 0 });
    expect((await row(other.id)).deletedAt).toBeNull();
  });
});
