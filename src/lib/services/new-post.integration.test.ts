/**
 * The New menu's posts: a text post is the derivative item with the angle on
 * it and the Draft Algorithm queued; a reel picks its moment WITH the angle
 * and becomes a clip idea + post the clip editor opens on.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipIdeas, productionItems } from "@/lib/db/schema";
import { createFormatTemplateFromPreset } from "@/lib/services/design-editor/format-template";
import {
  createTestFormat,
  createTestFormatChannel,
  createTestMedia,
  createTestProductionItem,
  createTestTranscript,
  getTestAccountId,
  getTestUserId,
} from "@/test/factories";
import type { pickPostClip } from "./clip-editor/pick-post-clip";

const enqueue = vi.fn();
// The Skill check is a Haiku call: tests only read verdicts they seed.
vi.mock("@/lib/services/clip-editor/skill-clip-check", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/services/clip-editor/skill-clip-check")>();
  return { ...actual, skillChecksFor: (rows: Parameters<typeof actual.skillChecksFor>[0]) => actual.skillChecksFor(rows, { classify: async () => null }) };
});
vi.mock("@/jobs/enqueue", () => ({ enqueue: (...args: unknown[]) => enqueue(...args) }));
const { createNewPost, listNewPostFormats, listNewPostPillars, listUploadClipFormats, NewPostError } = await import("./new-post");

const madeItems: string[] = [];
afterEach(async () => {
  // The service's items aren't factory-tracked; their clip ideas are deleted with them.
  for (const id of madeItems.splice(0)) {
    await db.delete(productionItems).where(eq(productionItems.id, id));
  }
  enqueue.mockReset();
});

const flags = { designEditor: true, clipEditor: true };
const segments = Array.from({ length: 20 }, (_, i) => ({ startSec: i * 5, endSec: i * 5 + 4.8, text: `line ${i}` }));

async function pillar(opts: { video: boolean }) {
  const p = await createTestProductionItem({
    postType: "youtube_long",
    ...(opts.video ? { mediaS3Bucket: "vitest-bucket", mediaS3Key: "vitest/pillar.mp4" } : {}),
  });
  await createTestTranscript({ productionItemId: p.id, segments });
  return p;
}

describe("createNewPost", () => {
  it("a LinkedIn post: the item carries the angle and the Draft Algorithm is queued", async () => {
    const accountId = await getTestAccountId();
    const format = await createTestFormat();
    await createTestFormatChannel({ formatId: format.id, accountId, postType: "linkedin" });
    expect((await listNewPostFormats("starter-story", "linkedin_post", flags)).find((f) => f.id === format.id)?.editor).toBe("post");

    const p = await pillar({ video: false });
    const made = await createNewPost({ kind: "linkedin_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: "  Lead with the SEO playbook  ", actorUserId: await getTestUserId(), flags });
    madeItems.push(made.productionItemId);

    expect(made.editor).toBe("post");
    const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
    expect(item).toMatchObject({ postType: "linkedin", format: format.name, status: "Assigned", pillarContentItemId: p.id, angle: "Lead with the SEO playbook", createdVia: "new-menu", accountId });
    expect(enqueue).toHaveBeenCalledWith("draft-algorithm-run", { productionItemId: made.productionItemId }, expect.anything());
  });

  it("a Facebook post: lists the brand's Facebook formats and lands on its page with a draft queued", async () => {
    const accountId = await getTestAccountId();
    const format = await createTestFormat();
    await createTestFormatChannel({ formatId: format.id, accountId, postType: "facebook_post" });
    expect((await listNewPostFormats("starter-story", "facebook_post", flags)).find((f) => f.id === format.id)?.editor).toBe("post");

    const p = await pillar({ video: false });
    const made = await createNewPost({ kind: "facebook_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags });
    madeItems.push(made.productionItemId);

    expect(made.editor).toBe("post");
    const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
    expect(item).toMatchObject({ postType: "facebook_post", format: format.name, createdVia: "new-menu", accountId });
    expect(enqueue).toHaveBeenCalledWith("draft-algorithm-run", { productionItemId: made.productionItemId }, expect.anything());
  });

  // Facebook posts are cross-posts that keep their X / Instagram format —
  // no format has a Facebook channel — so a Facebook post offers those
  // formats and opens in the editor their own posts use.
  describe("a Facebook post of a format that's cross-posted to Facebook", () => {
    async function crossPostedFormat(channelPostType: "instagram_post" | "x" | "instagram_reel", opts: { instructions?: string } = {}) {
      const accountId = await getTestAccountId();
      const format = await createTestFormat(opts);
      await createTestFormatChannel({ formatId: format.id, accountId, postType: channelPostType });
      await createTestProductionItem({ format: format.name, postType: "facebook_post", status: "Published", accountId });
      return { format, accountId };
    }

    it("an Instagram design format: listed, opens in the design editor as a Facebook post, apart from its Instagram design", async () => {
      const { format, accountId } = await crossPostedFormat("instagram_post");
      await createFormatTemplateFromPreset(format.id, "tmz");
      expect((await listNewPostFormats("starter-story", "facebook_post", flags)).find((f) => f.id === format.id)?.editor).toBe("design");

      const p = await pillar({ video: false });
      const ig = await createNewPost({ kind: "instagram_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags });
      madeItems.push(ig.productionItemId);
      const fb = await createNewPost({ kind: "facebook_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags });
      madeItems.push(fb.productionItemId);

      expect(fb.editor).toBe("design");
      expect(fb.productionItemId).not.toBe(ig.productionItemId);
      const [item] = await db.select().from(productionItems).where(eq(productionItems.id, fb.productionItemId));
      expect(item).toMatchObject({ postType: "facebook_post", format: format.name, accountId, createdVia: "design-editor" });
      const again = await createNewPost({ kind: "facebook_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags });
      expect(again.productionItemId).toBe(fb.productionItemId);
    });

    it("an X video format: opens in the clip editor as a Facebook post", async () => {
      const { format } = await crossPostedFormat("x");
      for (let i = 0; i < 3; i++) {
        const past = await createTestProductionItem({ format: format.name, status: "Published", postType: "x" });
        await createTestMedia({ productionItemId: past.id });
      }
      expect((await listNewPostFormats("starter-story", "facebook_post", flags)).find((f) => f.id === format.id)?.editor).toBe("clip");

      const p = await pillar({ video: true });
      const pick: typeof pickPostClip = async () => ({ kind: "clip", pick: { startSec: 0, endSec: 34.8, hook: "He built 17 apps", angle: "Intro", rationale: "r", source: "llm" } });
      const made = await createNewPost({ kind: "facebook_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags, pick });
      madeItems.push(made.productionItemId);
      expect(made.editor).toBe("clip");
      const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
      expect(item.postType).toBe("facebook_post");
      expect(item.sourceClipIdeaId).toBeTruthy();
    });

    it("a reel format: a cut, made as a Facebook post", async () => {
      const { format } = await crossPostedFormat("instagram_reel");
      expect((await listNewPostFormats("starter-story", "facebook_post", flags)).find((f) => f.id === format.id)?.editor).toBe("clip");

      const p = await pillar({ video: true });
      const pick: typeof pickPostClip = async () => ({ kind: "clip", pick: { startSec: 40, endSec: 74.8, hook: "SEO got him 1,000 users", angle: "a", rationale: "r", source: "llm" } });
      const made = await createNewPost({ kind: "facebook_post", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags, pick });
      madeItems.push(made.productionItemId);
      expect(made.editor).toBe("clip");
      const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
      expect(item).toMatchObject({ postType: "facebook_post", format: format.name });
    });

    it("a format never cross-posted to Facebook isn't offered", async () => {
      const accountId = await getTestAccountId();
      const format = await createTestFormat();
      await createTestFormatChannel({ formatId: format.id, accountId, postType: "x" });
      expect((await listNewPostFormats("starter-story", "facebook_post", flags)).some((f) => f.id === format.id)).toBe(false);
    });
  });

  describe("a roundup design", () => {
    it("is a new post with no pillar, the topic as its angle, and no Draft Algorithm run", async () => {
      const accountId = await getTestAccountId();
      const format = await createTestFormat();
      await createTestFormatChannel({ formatId: format.id, accountId, postType: "facebook_post" });
      await createFormatTemplateFromPreset(format.id, "sheets-roundup");

      const args = { kind: "facebook_post", brand: "starter-story", formatId: format.id, pillarId: null, angle: " boring software businesses ", actorUserId: await getTestUserId(), flags, roundup: true };
      const made = await createNewPost(args);
      madeItems.push(made.productionItemId);
      expect(made.editor).toBe("design");
      const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
      expect(item).toMatchObject({ postType: "facebook_post", format: format.name, createdVia: "design-roundup", angle: "boring software businesses", pillarContentItemId: null });
      expect(enqueue).not.toHaveBeenCalledWith("draft-algorithm-run", expect.anything(), expect.anything());
      expect(enqueue).not.toHaveBeenCalledWith("draft-algorithm-run", expect.anything());

      // Two roundups of one format are two posts.
      const again = await createNewPost(args);
      madeItems.push(again.productionItemId);
      expect(again.productionItemId).not.toBe(made.productionItemId);
    });

    it("is refused on a format without a design template, and on a text platform", async () => {
      const accountId = await getTestAccountId();
      const plain = await createTestFormat();
      await createTestFormatChannel({ formatId: plain.id, accountId, postType: "facebook_post" });
      const base = { brand: "starter-story", pillarId: null, angle: null, actorUserId: await getTestUserId(), flags, roundup: true };
      await expect(createNewPost({ ...base, kind: "facebook_post", formatId: plain.id })).rejects.toThrow(NewPostError);
      await expect(createNewPost({ ...base, kind: "linkedin_post", formatId: plain.id })).rejects.toThrow("design template");
    });
  });

  it("a YouTube community post works with no format at all", async () => {
    const p = await pillar({ video: false });
    const made = await createNewPost({ kind: "youtube_community", brand: "starter-story", formatId: null, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags });
    madeItems.push(made.productionItemId);
    const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
    expect(item).toMatchObject({ postType: "youtube_community", format: null, angle: null });
  });

  it("a reel: the angle steers the pick, and the clip idea + post are made for the clip editor", async () => {
    const accountId = await getTestAccountId();
    const format = await createTestFormat({ instructions: "Repackage a section with a hook." });
    await createTestFormatChannel({ formatId: format.id, accountId, postType: "instagram_reel" });
    const p = await pillar({ video: true });
    const seen: Parameters<typeof pickPostClip>[0][] = [];
    const pick: typeof pickPostClip = async (a) => {
      seen.push(a);
      return { kind: "clip", pick: { startSec: 40, endSec: 74.8, hook: "SEO got him 1,000 users", angle: format.name, rationale: "r", source: "llm" } };
    };

    const made = await createNewPost({ kind: "instagram_reel", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: "the SEO part", actorUserId: await getTestUserId(), flags, pick });
    madeItems.push(made.productionItemId);

    expect(made.editor).toBe("clip");
    expect(seen[0]).toMatchObject({ destination: "short", angle: "the SEO part", skill: "Repackage a section with a hook." });
    const [idea] = await db.select().from(clipIdeas).where(eq(clipIdeas.id, made.clipIdeaId!));
    expect(idea).toMatchObject({ status: "suggested", targetFormat: format.name, startSec: "40.000", acceptedProductionItemId: made.productionItemId, angle: "the SEO part" });
    const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
    expect(item).toMatchObject({ postType: "instagram_reel", sourceClipIdeaId: idea.id, hook: "SEO got him 1,000 users", angle: "the SEO part" });
  });

  describe("a finished clip (uploadedClip)", () => {
    it("is a post linked to its pillar, marked as an upload, with no cut and no draft until the clip is transcribed", async () => {
      const format = await createTestFormat({ instructions: "Repackage a section with a hook." });
      const p = await pillar({ video: false }); // any pillar will do — the clip carries its own words
      const pick = vi.fn();
      const made = await createNewPost({ kind: "instagram_reel", brand: "starter-story", formatId: format.id, pillarId: p.id, angle: "the SEO part", actorUserId: await getTestUserId(), flags, uploadedClip: true, pick });
      madeItems.push(made.productionItemId);

      expect(made).toEqual({ editor: "post", productionItemId: made.productionItemId });
      expect(pick).not.toHaveBeenCalled();
      const [item] = await db.select().from(productionItems).where(eq(productionItems.id, made.productionItemId));
      expect(item).toMatchObject({ postType: "instagram_reel", format: format.name, status: "Assigned", pillarContentItemId: p.id, angle: "the SEO part", createdVia: "new-menu:upload", sourceClipIdeaId: null });
      expect(enqueue).not.toHaveBeenCalledWith("draft-algorithm-run", expect.anything(), expect.anything());
    });

    it("Upload mp4 lists each format once, under the platform its channel posts to, and none that only post text", async () => {
      const accountId = await getTestAccountId();
      const both = await createTestFormat();
      await createTestFormatChannel({ formatId: both.id, accountId, postType: "instagram_reel" });
      await createTestFormatChannel({ formatId: both.id, accountId, postType: "youtube_shorts" });
      const community = await createTestFormat();
      await createTestFormatChannel({ formatId: community.id, accountId, postType: "youtube_community" });

      const opts = await listUploadClipFormats("starter-story");
      expect(opts.filter((o) => o.formatId === both.id).map((o) => o.kind)).toEqual(["instagram_reel"]);
      expect(opts.some((o) => o.formatId === community.id)).toBe(false);
    });

    it("is refused on a YouTube community post and with a roundup", async () => {
      const p = await pillar({ video: false });
      const base = { brand: "starter-story", formatId: null, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags, uploadedClip: true };
      await expect(createNewPost({ ...base, kind: "youtube_community" })).rejects.toThrow(/can't carry a video/);
      await expect(createNewPost({ ...base, kind: "instagram_post", roundup: true })).rejects.toBeInstanceOf(NewPostError);
    });
  });

  it("refuses a reel from a video that isn't archived, and a pillar from another brand", async () => {
    const p = await pillar({ video: false });
    const args = { kind: "instagram_reel", formatId: null, pillarId: p.id, angle: null, actorUserId: await getTestUserId(), flags };
    await expect(createNewPost({ ...args, brand: "starter-story" })).rejects.toBeInstanceOf(NewPostError);
    await expect(createNewPost({ ...args, brand: "my-first-million" })).rejects.toThrow(/another brand/);
  });
});

describe("listNewPostPillars", () => {
  it("gives each video its YouTube id, from the YouTube URL or the published link, for the dialog's preview", async () => {
    const fromUrl = await createTestProductionItem({ postType: "youtube_long", youtubeUrl: "https://www.youtube.com/watch?v=AbCdEfGhIj1" });
    const fromLink = await createTestProductionItem({ postType: "youtube_long", publishedLink: "https://youtu.be/ZyXwVuTsRq2" });
    const none = await createTestProductionItem({ postType: "youtube_long" });

    const pillars = await listNewPostPillars("starter-story");
    const id = (itemId: string) => pillars.find((p) => p.id === itemId)?.youtubeId;
    expect(id(fromUrl.id)).toBe("AbCdEfGhIj1");
    expect(id(fromLink.id)).toBe("ZyXwVuTsRq2");
    expect(id(none.id)).toBeNull();
  });
});
