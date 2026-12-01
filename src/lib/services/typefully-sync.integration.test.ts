import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentEvents, productionItems } from "@/lib/db/schema";
import {
  createTestAccount,
  createTestContentDraft,
  createTestMedia,
  createTestProductionItem,
} from "@/test/factories";

vi.mock("@/lib/s3", async (orig) => ({
  ...(await orig<typeof import("@/lib/s3")>()),
  getPresignedGetUrl: async (key: string) => `https://s3.test/${key}`,
}));

const {
  cleanupLeftoverTypefullyDraft,
  createTypefullyDraftForPost,
  findLeftoverTypefullyDrafts,
  findPostsNeedingTypefullyDraft,
  syncTypefullyPublished,
} = await import("./typefully-sync");

const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let routes: Array<[RegExp, (c: Call) => Response]>;

beforeEach(() => {
  process.env.TYPEFULLY_API_TOKEN = "test-token";
  calls = [];
  routes = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const c: Call = {
      url: String(input),
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body ? "<bytes>" : undefined,
    };
    calls.push(c);
    const hit = routes.find(([re]) => re.test(`${c.method} ${c.url}`));
    if (!hit) throw new Error(`unexpected fetch ${c.method} ${c.url}`);
    return hit[1](c);
  });
});
afterEach(() => vi.unstubAllGlobals());

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

async function readyXPost(opts: { createdAt?: Date; status?: string; socialSetId?: number | null } = {}) {
  const account = await createTestAccount({ platform: "x", typefullySocialSetId: opts.socialSetId === undefined ? 193209 : opts.socialSetId });
  return createTestProductionItem({
    postType: "x",
    status: opts.status ?? "Ready To Publish",
    accountId: account.id,
    publishedAt: null,
    createdAt: opts.createdAt ?? ago(5 * MIN),
  });
}

describe("findPostsNeedingTypefullyDraft", () => {
  // The bug (2026-05 → 2026-12): only POST /api/production-items enqueued a
  // draft, and X posts are now born as cross-posts — so none got one. The
  // sweep keys off the state instead: Ready To Publish on a linked account.
  it("picks every Ready To Publish X post on a Typefully-linked account, however it was made", async () => {
    const crossPost = await readyXPost();
    const ids = await findPostsNeedingTypefullyDraft(new Date(), 500);
    expect(ids).toContain(crossPost.id);
  });

  it("leaves out ideas, unlinked accounts, drafted, failed, live, brand-new and old posts", async () => {
    const idea = await readyXPost({ status: "Idea" });
    const unlinked = await readyXPost({ socialSetId: null });
    const justMade = await readyXPost({ createdAt: ago(30_000) });
    const old = await readyXPost({ createdAt: ago(40 * 24 * 60 * MIN) });
    const drafted = await readyXPost();
    await db.update(productionItems).set({ typefullyDraftId: 1 }).where(eq(productionItems.id, drafted.id));
    const failed = await readyXPost();
    await db.update(productionItems).set({ typefullyError: "boom" }).where(eq(productionItems.id, failed.id));
    const live = await readyXPost();
    await db.update(productionItems).set({ publishedLink: "https://x.com/a/status/1" }).where(eq(productionItems.id, live.id));

    const ids = await findPostsNeedingTypefullyDraft(new Date(), 500);
    for (const p of [idea, unlinked, justMade, old, drafted, failed, live]) expect(ids).not.toContain(p.id);
  });
});

describe("createTypefullyDraftForPost", () => {
  it("sends the tweet with its video, and the CTA as the reply post", async () => {
    const post = await readyXPost();
    await createTestContentDraft({ productionItemId: post.id, content: { tweet: "Meet Misha.", cta: "Btw, the list: https://go.starterstory.com/cta-1" } });
    await createTestMedia({ productionItemId: post.id, contentType: "video/mp4", s3Key: "hubandspoke/v.mp4" });
    routes = [
      [/^GET https:\/\/s3\.test\//, () => new Response(new Uint8Array([1, 2, 3]))],
      [/^POST .*\/v2\/social-sets\/193209\/media\/upload$/, () => json({ media_id: "m-1", upload_url: "https://upload.test/put" }, 201)],
      [/^PUT https:\/\/upload\.test\/put$/, () => new Response(null, { status: 200 })],
      [/^GET .*\/media\/m-1$/, () => json({ status: "ready" })],
      [/^POST .*\/v2\/social-sets\/193209\/drafts$/, () => json({ id: 777, social_set_id: 193209, status: "draft", scheduled_date: null, published_at: null, share_url: null, private_url: "https://typefully.com/d/777", draft_title: null }, 201)],
    ];

    const out = await createTypefullyDraftForPost(post.id);
    expect(out).toEqual({ kind: "created", draftId: 777, mediaCount: 1 });

    const create = calls.find((c) => c.method === "POST" && c.url.endsWith("/drafts"));
    expect(create?.body).toMatchObject({
      platforms: { x: { enabled: true, posts: [{ text: "Meet Misha.", media_ids: ["m-1"] }, { text: "Btw, the list: https://go.starterstory.com/cta-1" }] } },
    });
    // The presigned PUT must carry no headers of its own (Typefully's S3 signature).
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.typefullyDraftId).toBe(777);
    expect(row.typefullyPrivateUrl).toBe("https://typefully.com/d/777");
    expect(row.typefullyError).toBeNull();
  });

  it("stores a Typefully error on the post so the sweep stops retrying it", async () => {
    const post = await readyXPost();
    routes = [[/^POST .*\/drafts$/, () => json({ message: "Invalid social set" }, 400)]];
    await expect(createTypefullyDraftForPost(post.id)).rejects.toThrow(/Invalid social set/);
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.typefullyError).toMatch(/Invalid social set/);
    expect(await findPostsNeedingTypefullyDraft(new Date(), 500)).not.toContain(post.id);
  });
});

describe("syncTypefullyPublished", () => {
  it("marks the post Published with the live link once Typefully posts it", async () => {
    const post = await readyXPost();
    await db.update(productionItems).set({ typefullyDraftId: 888 }).where(eq(productionItems.id, post.id));
    const tweet = `https://x.com/starter_story/status/${Date.now()}`;
    routes = [[/^GET .*\/drafts\/888/, () => json({ id: 888, social_set_id: 193209, status: "published", published_at: "2026-12-01T15:00:00Z", scheduled_date: null, share_url: null, private_url: "p", x_published_url: tweet, linkedin_published_url: null })]];

    expect(await syncTypefullyPublished(post.id)).toEqual({ kind: "published", link: tweet, brand: "starter-story" });
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.status).toBe("Published");
    expect(row.publishedLink).toBe(tweet);
    expect(row.publishedDate).toBe("2026-12-01");
    expect(row.typefullyStatus).toBe("published");
    const events = await db
      .select()
      .from(contentEvents)
      .where(and(eq(contentEvents.contentItemId, post.id), eq(contentEvents.eventType, "status_change")));
    expect(events).toHaveLength(1);
  });

  it("leaves a draft that isn't live yet alone", async () => {
    const post = await readyXPost();
    await db.update(productionItems).set({ typefullyDraftId: 889 }).where(eq(productionItems.id, post.id));
    routes = [[/^GET .*\/drafts\/889/, () => json({ id: 889, social_set_id: 193209, status: "scheduled", scheduled_date: "2026-12-02T15:00:00Z", published_at: null, share_url: null, private_url: "p", x_published_url: null })]];
    expect(await syncTypefullyPublished(post.id)).toEqual({ kind: "not-yet", status: "scheduled" });
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.status).toBe("Ready To Publish");
    expect(row.typefullyScheduledDate?.toISOString()).toBe("2026-12-02T15:00:00.000Z");
  });
});

describe("leftover Typefully drafts", () => {
  // Pat, 2026-12-01: a post published by hand left its Typefully draft
  // behind, waiting to be posted a second time.
  const draftBody = (id: number, status: string) =>
    json({ id, social_set_id: 193209, status, scheduled_date: null, published_at: status === "published" ? "2026-12-01T15:00:00Z" : null, share_url: null, private_url: "p", x_published_url: status === "published" ? "https://x.com/s/status/1" : null });

  async function postWithDraft(draftId: number, set: Partial<typeof productionItems.$inferInsert>) {
    const post = await readyXPost();
    await db.update(productionItems).set({ typefullyDraftId: draftId, typefullyStatus: "draft", ...set }).where(eq(productionItems.id, post.id));
    return post;
  }

  it("deletes the draft of a post published by hand and records it", async () => {
    const post = await postWithDraft(901, { status: "Published", publishedLink: "https://x.com/s/status/2" });
    expect(await findLeftoverTypefullyDrafts(500)).toContain(post.id);
    routes = [
      [/^GET .*\/drafts\/901/, () => draftBody(901, "draft")],
      [/^DELETE .*\/social-sets\/193209\/drafts\/901$/, () => new Response(null, { status: 204 })],
    ];

    expect(await cleanupLeftoverTypefullyDraft(post.id)).toEqual({ kind: "deleted", was: "draft" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.typefullyDraftId).toBeNull();
    expect(row.status).toBe("Published");
    expect(await findLeftoverTypefullyDrafts(500)).not.toContain(post.id);
    const events = await db.select().from(contentEvents).where(eq(contentEvents.contentItemId, post.id));
    expect(events.some((e) => (e.payload as { action?: string } | null)?.action === "draft_deleted")).toBe(true);
  });

  it("deletes a scheduled draft too, so the post doesn't go out twice", async () => {
    const post = await postWithDraft(902, { status: "Published", publishedLink: "https://x.com/s/status/3", typefullyStatus: "scheduled" });
    routes = [
      [/^GET .*\/drafts\/902/, () => draftBody(902, "scheduled")],
      [/^DELETE .*\/drafts\/902$/, () => new Response(null, { status: 204 })],
    ];
    expect(await cleanupLeftoverTypefullyDraft(post.id)).toEqual({ kind: "deleted", was: "scheduled" });
  });

  it("keeps a draft Typefully posted itself", async () => {
    const post = await postWithDraft(903, { status: "Published", publishedLink: "https://x.com/s/status/1" });
    routes = [[/^GET .*\/drafts\/903/, () => draftBody(903, "published")]];
    expect(await cleanupLeftoverTypefullyDraft(post.id)).toEqual({ kind: "kept", reason: "Typefully published it" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.typefullyDraftId).toBe(903);
    expect(await findLeftoverTypefullyDrafts(500)).not.toContain(post.id);
  });

  it("clears a draft someone already deleted in Typefully", async () => {
    const post = await postWithDraft(904, { status: "Killed" });
    routes = [[/^GET .*\/drafts\/904/, () => json({ detail: "Not found" }, 404)]];
    expect(await cleanupLeftoverTypefullyDraft(post.id)).toEqual({ kind: "deleted", was: "gone" });
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.typefullyDraftId).toBeNull();
  });

  it("leaves drafts of posts still waiting to go out", async () => {
    const waiting = await postWithDraft(905, {});
    expect(await findLeftoverTypefullyDrafts(500)).not.toContain(waiting.id);
    expect(await cleanupLeftoverTypefullyDraft(waiting.id)).toEqual({ kind: "kept", reason: "post is Ready To Publish" });
    expect(calls).toHaveLength(0);
  });
});
