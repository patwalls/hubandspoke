import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems } from "@/lib/db/schema";
import { createTestAccount, createTestProductionItem } from "@/test/factories";
import { syncAccountContent } from "./account-content-sync";

const uniq = () => `7${Date.now()}${Math.floor(Math.random() * 1e6)}`;

function stubTikTok(opts: {
  redirects: Record<string, string | number>;
  videos: Array<Record<string, unknown>>;
}) {
  vi.stubEnv("SCRAPE_CREATORS_API_KEY", "test-key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url in opts.redirects) {
        const to = opts.redirects[url];
        return typeof to === "number"
          ? new Response(null, { status: to })
          : new Response(null, { status: 301, headers: { location: to } });
      }
      if (new URL(url).pathname === "/v3/tiktok/profile/videos") {
        return new Response(JSON.stringify({ aweme_list: opts.videos }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    })
  );
}

async function row(id: string) {
  const [r] = await db.select().from(productionItems).where(eq(productionItems.id, id));
  return r;
}

describe("syncAccountContent: TikToks saved with a tiktok.com/t/ short link", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // The real prod shape, 2026-11-30: a Starter Story photo post pasted as
  // tiktok.com/t/…, and a second, format-less row the sync made for it.
  it("folds the sync's duplicate into the saved row and gives it the post's id", async () => {
    const acct = await createTestAccount({ platform: "tiktok", handle: `ss${uniq()}` });
    const id = uniq();
    const short = `https://www.tiktok.com/t/Z${id}/`;
    const post = `https://www.tiktok.com/@${acct.handle}/photo/${id}`;
    const saved = await createTestProductionItem({
      accountId: acct.id,
      postType: "tiktok",
      createdVia: "api:cross-post",
      title: "The real title",
      publishedLink: short,
      platformContentId: null,
      views: 14,
    });
    const twin = await createTestProductionItem({
      accountId: acct.id,
      postType: "tiktok",
      createdVia: "sync:account-content",
      publishedLink: `${post}?_r=1&share_item_id=${id}`,
      platformContentId: id,
      views: 738,
    });
    stubTikTok({
      redirects: { [short]: `${post}?_r=1&_t=ZT-9Bok` },
      videos: [{ aweme_id: id, share_url: post, create_time: 1764400000, statistics: { play_count: 800, digg_count: 9, comment_count: 1 } }],
    });

    const result = await syncAccountContent(acct.id, { mode: "latest" });

    expect(result.errorMessage).toBeUndefined();
    expect(result.created).toBe(0);
    const after = await row(saved.id);
    expect(after.publishedLink).toBe(post);
    expect(after.platformContentId).toBe(id);
    expect(after.title).toBe("The real title");
    expect(after.views).toBe(800);
    expect((await row(twin.id)).deletedAt).not.toBeNull();
  });

  it("gives the saved row the post's id before the sync can add a duplicate", async () => {
    const acct = await createTestAccount({ platform: "tiktok", handle: `ss${uniq()}` });
    const id = uniq();
    const short = `https://vm.tiktok.com/Z${id}/`;
    const hop = `https://www.tiktok.com/t/Z${id}/`;
    const post = `https://www.tiktok.com/@${acct.handle}/video/${id}`;
    const saved = await createTestProductionItem({
      accountId: acct.id,
      postType: "tiktok",
      createdVia: "api:cross-post",
      publishedLink: short,
      platformContentId: null,
    });
    stubTikTok({
      redirects: { [short]: hop, [hop]: post },
      videos: [{ aweme_id: id, share_url: post, create_time: 1764400000, statistics: { play_count: 55 } }],
    });

    const result = await syncAccountContent(acct.id, { mode: "latest" });

    expect(result.created).toBe(0);
    expect(result.updated).toBe(1);
    const after = await row(saved.id);
    expect(after.platformContentId).toBe(id);
    expect(after.views).toBe(55);
  });

  it("leaves the row alone when the link doesn't reach a post, and still syncs", async () => {
    const acct = await createTestAccount({ platform: "tiktok", handle: `ss${uniq()}` });
    const dead = `https://www.tiktok.com/t/Zdead${uniq()}/`;
    const walled = `https://www.tiktok.com/t/Zwall${uniq()}/`;
    const a = await createTestProductionItem({
      accountId: acct.id, postType: "tiktok", createdVia: "api:cross-post",
      publishedLink: dead, platformContentId: null,
    });
    const b = await createTestProductionItem({
      accountId: acct.id, postType: "tiktok", createdVia: "api:cross-post",
      publishedLink: walled, platformContentId: null,
    });
    stubTikTok({ redirects: { [dead]: 404, [walled]: "https://www.tiktok.com/login?redirect=x" }, videos: [] });

    const result = await syncAccountContent(acct.id, { mode: "latest" });

    expect(result.errorMessage).toBeUndefined();
    expect((await row(a.id)).publishedLink).toBe(dead);
    expect((await row(b.id)).publishedLink).toBe(walled);
  });

  it("never absorbs a row a person made for the same post", async () => {
    const acct = await createTestAccount({ platform: "tiktok", handle: `ss${uniq()}` });
    const id = uniq();
    const short = `https://www.tiktok.com/t/Z${id}/`;
    const post = `https://www.tiktok.com/@${acct.handle}/video/${id}`;
    const saved = await createTestProductionItem({
      accountId: acct.id, postType: "tiktok", createdVia: "api:cross-post",
      publishedLink: short, platformContentId: null,
    });
    const human = await createTestProductionItem({
      accountId: acct.id, postType: "tiktok", createdVia: "api:cross-post",
      publishedLink: post, platformContentId: id,
    });
    stubTikTok({ redirects: { [short]: post }, videos: [] });

    await syncAccountContent(acct.id, { mode: "latest" });

    expect((await row(human.id)).deletedAt).toBeNull();
    const after = await row(saved.id);
    expect(after.publishedLink).toBe(post);
    expect(after.platformContentId).toBeNull();
  });
});
