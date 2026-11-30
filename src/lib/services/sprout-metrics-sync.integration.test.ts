import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, productionItems } from "@/lib/db/schema";
import { createTestAccount, createTestProductionItem } from "@/test/factories";
import { linkSproutProfiles, syncSproutMetrics, type FetchSproutPosts } from "./sprout-metrics-sync";
import { viewsPatch } from "./views-source";
import type { SproutPost } from "./sprout-client";

const rand = () => Math.random().toString(36).slice(2, 10);
const NOW = new Date("2026-11-19T12:00:00Z");

async function itemRow(id: string) {
  const [row] = await db.select().from(productionItems).where(eq(productionItems.id, id));
  return row;
}

function fakeFetch(posts: SproutPost[]): FetchSproutPosts & { calls: string[][] } {
  const calls: string[][] = [];
  const fn: FetchSproutPosts = async (profileIds) => {
    calls.push(profileIds);
    return posts.filter((p) => profileIds.includes(p.customerProfileId));
  };
  return Object.assign(fn, { calls });
}

describe("syncSproutMetrics", () => {
  it("replaces an estimate with Sprout's real numbers, adds reach/shares on reels, and counts unmatched posts", async () => {
    const profileId = `vitest-${rand()}`;
    const acct = await createTestAccount({ platform: "instagram", brand: "futurepedia", sproutCustomerProfileId: profileId });
    const feed = await createTestProductionItem({ accountId: acct.id, brand: "futurepedia", postType: "instagram_post", platformContentId: `P${rand()}`, views: 10549, likes: 77, viewsEstimated: true });
    const reel = await createTestProductionItem({ accountId: acct.id, brand: "futurepedia", postType: "instagram_reel", platformContentId: `R${rand()}`, views: 36000 });
    // Pasted-link item with no platform_content_id: matched via its URL.
    const pastedCode = `S${rand()}`;
    const pasted = await createTestProductionItem({ accountId: acct.id, brand: "futurepedia", postType: "instagram_post", publishedLink: `https://www.instagram.com/p/${pastedCode}/?utm_source=ig_web_copy_link`, likes: 10, views: 1370, viewsEstimated: true });

    const fetchPosts = fakeFetch([
      { customerProfileId: profileId, guid: "igmed:1", permaLink: `https://www.instagram.com/p/${feed.platformContentId}/`, postType: "INSTAGRAM_MEDIA", createdTime: "2026-10-26T15:00:00Z", metrics: { "lifetime.impressions": 1371, "lifetime.impressions_unique": 571, "lifetime.likes": 77, "lifetime.comments_count": 3, "lifetime.shares_count": 4 } },
      { customerProfileId: profileId, guid: "igmed:2", permaLink: `https://www.instagram.com/reel/${reel.platformContentId}/`, postType: "INSTAGRAM_REEL", createdTime: "2026-11-12T22:57:18Z", metrics: { "lifetime.impressions": 36483, "lifetime.impressions_unique": 31452, "lifetime.likes": 485, "lifetime.shares_count": 466 } },
      { customerProfileId: profileId, guid: "igmed:4", permaLink: `https://www.instagram.com/p/${pastedCode}/`, postType: "INSTAGRAM_MEDIA", createdTime: "2026-10-20T15:00:00Z", metrics: { "lifetime.impressions": 222 } },
      { customerProfileId: profileId, guid: "igmed:3", permaLink: "https://www.instagram.com/p/NotInHubAndSpoke/", postType: "INSTAGRAM_MEDIA", createdTime: "2026-11-01T00:00:00Z", metrics: { "lifetime.impressions": 5 } },
    ]);

    const r = await syncSproutMetrics({ fetchPosts, now: NOW });
    expect(fetchPosts.calls.some((ids) => ids.includes(profileId))).toBe(true);
    expect(r.matched).toBeGreaterThanOrEqual(2);
    expect(r.unmatched).toBeGreaterThanOrEqual(1);

    const f = await itemRow(feed.id);
    expect(f).toMatchObject({ views: 1371, viewsEstimated: false, viewsSource: "sprout", likes: 77, comments: 3, reach: 571, shares: 4 });

    expect(await itemRow(pasted.id)).toMatchObject({ views: 222, viewsSource: "sprout", platformContentId: null });

    // Reel: SC's real public count stays; Sprout only adds reach + shares.
    const rl = await itemRow(reel.id);
    expect(rl).toMatchObject({ views: 36000, viewsSource: null, reach: 31452, shares: 466 });

    // Second run with identical numbers writes nothing.
    const again = await syncSproutMetrics({ fetchPosts, now: NOW });
    expect(again.matched).toBe(r.matched);
    const before = f.updatedAt;
    expect((await itemRow(feed.id)).updatedAt).toEqual(before);
  });

  it("matches LinkedIn posts by activity-id time", async () => {
    const profileId = `vitest-${rand()}`;
    const acct = await createTestAccount({ platform: "linkedin", brand: "futurepedia", sproutCustomerProfileId: profileId });
    // Synthetic activity id published at a random past instant (real ids collide with DB rows).
    const publishedMs = Date.parse("2020-01-01T00:00:00Z") + Math.floor(Math.random() * 1e11);
    const activityId = String((BigInt(publishedMs) << BigInt(22)) | BigInt(Math.floor(Math.random() * 4e6)));
    const item = await createTestProductionItem({ accountId: acct.id, brand: "futurepedia", postType: "linkedin", platformContentId: activityId, views: 163, likes: 1, viewsEstimated: true });
    const fetchPosts = fakeFetch([
      { customerProfileId: profileId, guid: "lu:urn:li:share:7519049643641491457", permaLink: "https://linkedin.com/feed/update/urn:li:share:7519049643641491457", postType: "LINKEDIN_COMPANY_UPDATE", createdTime: new Date(publishedMs + 800).toISOString().slice(0, 19) + "Z", metrics: { "lifetime.impressions": 146, "lifetime.likes": 1 } },
    ]);
    await syncSproutMetrics({ fetchPosts, now: NOW });
    expect(await itemRow(item.id)).toMatchObject({ views: 146, viewsEstimated: false, viewsSource: "sprout" });
  });
});

describe("viewsPatch (SC estimate paths)", () => {
  it("keeps Sprout-sourced views when an SC estimate is written, but writes estimates elsewhere", async () => {
    const sprout = await createTestProductionItem({ postType: "linkedin", views: 146, likes: 1, viewsSource: "sprout" });
    const plain = await createTestProductionItem({ postType: "linkedin", views: 0, likes: 1 });
    for (const id of [sprout.id, plain.id]) {
      await db.update(productionItems).set({ ...viewsPatch({ views: 163, estimated: true }), likes: 2 }).where(eq(productionItems.id, id));
    }
    expect(await itemRow(sprout.id)).toMatchObject({ views: 146, viewsEstimated: false, viewsSource: "sprout", likes: 2 });
    expect(await itemRow(plain.id)).toMatchObject({ views: 163, viewsEstimated: true, viewsSource: null });
  });
});

describe("linkSproutProfiles", () => {
  it("links by handle, then by post overlap, and leaves the rest unmatched", async () => {
    const handle = `vitest-${rand()}`;
    const byHandle = await createTestAccount({ platform: "linkedin", brand: "futurepedia", handle });
    const ytAcct = await createTestAccount({ platform: "youtube", brand: "futurepedia" });
    const videoId = `v${rand()}`.slice(0, 11);
    await createTestProductionItem({ accountId: ytAcct.id, brand: "futurepedia", postType: "youtube_shorts", platformContentId: videoId });

    const ids = { li: `vitest-${rand()}`, yt: `vitest-${rand()}`, none: `vitest-${rand()}` };
    const listProfiles = async () => [
      { customerProfileId: ids.li, networkType: "linkedin_company", name: "X", nativeName: handle.toUpperCase(), nativeId: null },
      { customerProfileId: ids.yt, networkType: "youtube", name: "Display Name", nativeName: "Display Name", nativeId: "g123" },
      { customerProfileId: ids.none, networkType: "tiktok", name: "nobody", nativeName: `nobody-${rand()}`, nativeId: null },
      { customerProfileId: `vitest-${rand()}`, networkType: "twitter", name: "skip", nativeName: handle, nativeId: null },
    ];
    const fetchPosts = fakeFetch([{ customerProfileId: ids.yt, guid: `ytvid:${videoId}`, permaLink: null, postType: "YOUTUBE_SHORT", createdTime: "2026-11-10T00:00:00Z", metrics: {} }]);

    const dry = await linkSproutProfiles({ dryRun: true, listProfiles, fetchPosts, now: NOW });
    expect(dry.linked.map((l) => [l.profileId, l.via])).toEqual(expect.arrayContaining([[ids.li, "handle"], [ids.yt, "post-overlap"]]));
    const [untouched] = await db.select().from(accounts).where(eq(accounts.id, byHandle.id));
    expect(untouched.sproutCustomerProfileId).toBeNull();

    const real = await linkSproutProfiles({ listProfiles, fetchPosts, now: NOW });
    expect(real.unmatched.map((u) => u.profileId)).toContain(ids.none);
    const rows = await db.select({ id: accounts.id, p: accounts.sproutCustomerProfileId }).from(accounts).where(eq(accounts.brandId, byHandle.brandId));
    expect(rows.find((r) => r.id === byHandle.id)?.p).toBe(ids.li);
    expect(rows.find((r) => r.id === ytAcct.id)?.p).toBe(ids.yt);

    // Already-linked profiles are skipped on the next run.
    const next = await linkSproutProfiles({ dryRun: true, listProfiles, fetchPosts, now: NOW });
    expect(next.linked.find((l) => l.profileId === ids.li)).toBeUndefined();
  });
});
