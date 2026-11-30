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

/** A LinkedIn id made at `ms` (epoch), with random low bits so ids never collide. */
const idAt = (ms: number) =>
  ((BigInt(ms) << BigInt(22)) + BigInt(Math.floor(Math.random() * 4_000_000))).toString();
/** A unique, realistic id time for this test (2026-11, spread out per call). */
const baseMs = () => Date.parse("2026-11-01T00:00:00Z") + Math.floor(Math.random() * 25 * 86_400_000);

async function linkedInAccount() {
  return createTestAccount({
    platform: "linkedin",
    isActive: true,
    url: `https://www.linkedin.com/company/vitest-${uniq()}/`,
  });
}

function pastedRow(accountId: string, publishedAt: Date, shareId: string, title: string) {
  return createTestProductionItem({
    accountId,
    postType: "linkedin",
    createdVia: "api:cross-post",
    status: "Published",
    title,
    publishedAt,
    publishedLink: `https://www.linkedin.com/feed/update/urn:li:ugcPost:${shareId}`,
    platformContentId: null,
  });
}

function syncRow(accountId: string, publishedAt: Date, activityId: string) {
  return createTestProductionItem({
    accountId,
    postType: "linkedin",
    createdVia: "sync:account-content",
    status: "Published",
    format: null,
    publishedAt,
    publishedLink: `https://www.linkedin.com/posts/vitest_slug-activity-${activityId}-abcd`,
    platformContentId: activityId,
  });
}

// M5, 2026-11-30: ~40 LinkedIn twins M2 skipped because another post was
// published within 15 min. The time inside the ids pairs them exactly.
describe("absorbSyncTwins: LinkedIn by the time inside the ids", () => {
  it("pairs two posts published minutes apart, each with its own twin", async () => {
    const acct = await linkedInAccount();
    const t = baseMs();
    const at = new Date(t);
    const a = await pastedRow(acct.id, at, idAt(t), "Post A");
    const b = await pastedRow(acct.id, new Date(t + 3 * 60_000), idAt(t + 7 * 60_000), "Post B");
    const aTwinId = idAt(t + 400);
    const bTwinId = idAt(t + 7 * 60_000 + 650);
    const aTwin = await syncRow(acct.id, new Date(t + 60_000), aTwinId);
    const bTwin = await syncRow(acct.id, new Date(t + 2 * 60_000), bTwinId);

    expect(await absorbSyncTwins(acct.id)).toEqual({ merged: 2, failed: 0 });

    expect((await row(a.id)).platformContentId).toBe(aTwinId);
    expect((await row(b.id)).platformContentId).toBe(bTwinId);
    expect((await row(aTwin.id)).deletedAt).not.toBeNull();
    expect((await row(bTwin.id)).deletedAt).not.toBeNull();
  });

  it("never merges posts whose ids are minutes apart, however close their publish times", async () => {
    const acct = await linkedInAccount();
    const t = baseMs();
    const pasted = await pastedRow(acct.id, new Date(t), idAt(t), "Ben's story");
    const other = await syncRow(acct.id, new Date(t + 2 * 60_000), idAt(t + 6 * 60_000));

    expect(await absorbSyncTwins(acct.id)).toEqual({ merged: 0, failed: 0 });
    expect((await row(other.id)).deletedAt).toBeNull();
    expect((await row(pasted.id)).platformContentId).toBeNull();
  });
});
