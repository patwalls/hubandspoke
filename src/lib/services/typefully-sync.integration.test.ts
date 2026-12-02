import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { contentEvents, productionItems } from "@/lib/db/schema";
import {
  createTestAccount,
  createTestComment,
  createTestContentDraft,
  createTestMedia,
  createTestProductionItem,
} from "@/test/factories";

vi.mock("@/lib/s3", async (orig) => ({
  ...(await orig<typeof import("@/lib/s3")>()),
  getPresignedGetUrl: async (key: string) => `https://s3.test/${key}`,
}));

const {
  adoptHandedInTypefullyDraft,
  cleanupLeftoverTypefullyDraft,
  createTypefullyDraftForPost,
  findLeftoverTypefullyDrafts,
  findPostsNeedingTypefullyDraft,
  findPostsWithHandedInTypefullyDraft,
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

describe("handed-in Typefully drafts", () => {
  // The bug (found 2026-12-02): a writer drafts an X thread in Typefully and
  // hands it in as a comment with the draft's link, then moves the post to
  // Review. We never followed that draft: the post sat in Review until the
  // curator pasted the live link by hand (up to 14 days), and moving it to
  // Ready To Publish made the sweep draft the same thread a second time.
  const draftId = () => 5_000_000 + Math.floor(Math.random() * 1_000_000);
  const handIn = (id: number, set = 193209) =>
    `<p><a href="https://typefully.com/?a=${set}&amp;d=${id}">https://typefully.com/?a=${set}&amp;d=${id}</a></p>`;
  const draftBody = (id: number, status: string, set = 193209) =>
    json({ id, social_set_id: set, status, scheduled_date: null, published_at: status === "published" ? "2026-12-01T15:00:00Z" : null, share_url: null, private_url: `https://typefully.com/d/${id}`, x_published_url: status === "published" ? `https://x.com/s/status/${id}` : null });

  it("follows the linked draft, so Ready To Publish doesn't make a second one", async () => {
    const id = draftId();
    const post = await readyXPost({ status: "Review" });
    await createTestComment({ contentItemId: post.id, body: handIn(id) });
    const found = (await findPostsWithHandedInTypefullyDraft(new Date(), 500)).find((c) => c.id === post.id);
    expect(found).toBeTruthy();
    routes = [[new RegExp(`^GET .*/social-sets/193209/drafts/${id}`), () => draftBody(id, "draft")]];

    expect(await adoptHandedInTypefullyDraft(found!)).toEqual({ kind: "adopted", draftId: id, published: false });
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.typefullyDraftId).toBe(id);
    expect(row.typefullyStatus).toBe("draft");
    expect((await findPostsWithHandedInTypefullyDraft(new Date(), 500)).map((c) => c.id)).not.toContain(post.id);

    await db.update(productionItems).set({ status: "Ready To Publish" }).where(eq(productionItems.id, post.id));
    expect(await findPostsNeedingTypefullyDraft(new Date(), 500)).not.toContain(post.id);
    const events = await db.select().from(contentEvents).where(eq(contentEvents.contentItemId, post.id));
    expect(events.some((e) => (e.payload as { action?: string } | null)?.action === "draft_linked")).toBe(true);
  });

  it("marks the post Published at once when Typefully already posted the draft", async () => {
    const id = draftId();
    const post = await readyXPost({ status: "Review" });
    await createTestComment({ contentItemId: post.id, body: handIn(id) });
    routes = [[new RegExp(`^GET .*/drafts/${id}`), () => draftBody(id, "published")]];
    const found = (await findPostsWithHandedInTypefullyDraft(new Date(), 500)).find((c) => c.id === post.id)!;

    expect(await adoptHandedInTypefullyDraft(found)).toEqual({ kind: "adopted", draftId: id, published: true });
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, post.id));
    expect(row.status).toBe("Published");
    expect(row.publishedLink).toBe(`https://x.com/s/status/${id}`);
  });

  it("leaves links to another social set, a draft Typefully doesn't know, and another post's draft", async () => {
    const otherSet = await readyXPost({ status: "Review" });
    await createTestComment({ contentItemId: otherSet.id, body: handIn(draftId(), 555) });
    const c1 = (await findPostsWithHandedInTypefullyDraft(new Date(), 500)).find((c) => c.id === otherSet.id)!;
    expect(await adoptHandedInTypefullyDraft(c1)).toEqual({ kind: "skipped", reason: "no draft link on this social set" });

    const gone = draftId();
    const missing = await readyXPost({ status: "Review" });
    await createTestComment({ contentItemId: missing.id, body: handIn(gone) });
    routes = [[new RegExp(`^GET .*/drafts/${gone}`), () => json({ detail: "Not found" }, 404)]];
    const c2 = (await findPostsWithHandedInTypefullyDraft(new Date(), 500)).find((c) => c.id === missing.id)!;
    expect(await adoptHandedInTypefullyDraft(c2)).toEqual({ kind: "skipped", reason: "draft not found (404)" });

    const shared = draftId();
    const owner = await readyXPost();
    await db.update(productionItems).set({ typefullyDraftId: shared }).where(eq(productionItems.id, owner.id));
    const copy = await readyXPost({ status: "Review" });
    await createTestComment({ contentItemId: copy.id, body: handIn(shared) });
    const c3 = (await findPostsWithHandedInTypefullyDraft(new Date(), 500)).find((c) => c.id === copy.id)!;
    expect(await adoptHandedInTypefullyDraft(c3)).toEqual({ kind: "skipped", reason: "draft belongs to another post" });
    const [row] = await db.select().from(productionItems).where(eq(productionItems.id, copy.id));
    expect(row.typefullyDraftId).toBeNull();
  });

  it("ignores posts already live, killed, or not X / LinkedIn", async () => {
    const live = await readyXPost({ status: "Published" });
    const killed = await readyXPost({ status: "Killed" });
    for (const p of [live, killed]) await createTestComment({ contentItemId: p.id, body: handIn(draftId()) });
    const ids = (await findPostsWithHandedInTypefullyDraft(new Date(), 500)).map((c) => c.id);
    expect(ids).not.toContain(live.id);
    expect(ids).not.toContain(killed.id);
  });
});
