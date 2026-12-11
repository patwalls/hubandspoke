import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipEdits, contentComments } from "@/lib/db/schema";
import {
  createTestClipEdit,
  createTestClipIdea,
  createTestClipRender,
  createTestComment,
  createTestProductionItem,
} from "@/test/factories";
import { createDefaultDoc, parseDoc, type TextLayer } from "@/lib/clip-editor/doc";

const enqueue = vi.fn(async () => {});
vi.mock("@/jobs/enqueue", () => ({ enqueue: (...a: unknown[]) => enqueue(...(a as [])) }));

const { checkCommentTitleRequest, queueCommentTitleCheck, useRequestedTitle } = await import("./title-requests");

const ASK = "<p>Thanks @John! Could we update the title to this: This $500 Hike Started a Fossil Business. All set after this.</p>";
const WANT = "This $500 Hike Started a Fossil Business.";

/** A clip post whose video the editor rendered, its hook on screen. */
async function seedClip() {
  const pillar = await createTestProductionItem({ postType: "youtube_long" });
  const post = await createTestProductionItem({});
  const idea = await createTestClipIdea({ sourceProductionItemId: pillar.id });
  const edit = await createTestClipEdit({
    clipIdeaId: idea.id,
    doc: createDefaultDoc({ startSec: 0, endSec: 30, hook: "The hike that started a fossil business" }),
  });
  await createTestClipRender({ clipEditId: edit.id, productionItemId: post.id });
  return { post, idea, edit };
}

const comment = async (id: string) => (await db.select().from(contentComments).where(eq(contentComments.id, id)))[0];

beforeEach(() => enqueue.mockClear());

describe("checkCommentTitleRequest (titles-learn M2)", () => {
  it("stores the title a comment on a clip asks for, and reads each comment once", async () => {
    const { post } = await seedClip();
    const c = await createTestComment({ contentItemId: post.id, body: ASK });
    const read = vi.fn(async () => ({ ok: true as const, title: WANT }));

    expect(await checkCommentTitleRequest(c.id, { read })).toBe("asked");
    // The reader gets plain text and what the clip shows now.
    expect(read).toHaveBeenCalledWith({
      comment: expect.stringContaining("Could we update the title to this"),
      currentTitle: "The hike that started a fossil business",
    });
    const row = await comment(c.id);
    expect(row.requestedTitle).toBe(WANT);
    expect(row.titleCheckedAt).not.toBeNull();

    // A retried job doesn't pay for a second read.
    expect(await checkCommentTitleRequest(c.id, { read })).toBe("cached");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a comment on a post the editor never rendered is never sent to the model", async () => {
    const post = await createTestProductionItem({});
    const c = await createTestComment({ contentItemId: post.id, body: ASK });
    const read = vi.fn();
    expect(await checkCommentTitleRequest(c.id, { read })).toBe("not-a-clip");
    expect(read).not.toHaveBeenCalled();
    expect((await comment(c.id)).titleCheckedAt).not.toBeNull();
  });

  it("no ask → checked, no title; a failed read throws and leaves it unread for the retry", async () => {
    const { post } = await seedClip();
    const plain = await createTestComment({ contentItemId: post.id, body: "<p>The current title card works, thanks!</p>" });
    expect(await checkCommentTitleRequest(plain.id, { read: async () => ({ ok: true, title: null }) })).toBe("no-ask");
    expect((await comment(plain.id)).requestedTitle).toBeNull();

    const flaky = await createTestComment({ contentItemId: post.id, body: ASK });
    await expect(
      checkCommentTitleRequest(flaky.id, { read: async () => ({ ok: false, failure: { reason: "llm-error", message: "529" } }) }),
    ).rejects.toThrow(/llm-error/);
    expect((await comment(flaky.id)).titleCheckedAt).toBeNull();
  });
});

describe("queueCommentTitleCheck", () => {
  it("queues only comments on editor-rendered clips; an edit clears the old read", async () => {
    const { post } = await seedClip();
    const c = await createTestComment({ contentItemId: post.id, body: ASK });
    await db.update(contentComments).set({ requestedTitle: WANT, titleCheckedAt: new Date() }).where(eq(contentComments.id, c.id));

    await queueCommentTitleCheck(c.id, post.id, { edited: true });
    expect(enqueue).toHaveBeenCalledWith("comment-title-check", { commentId: c.id }, expect.objectContaining({ jobKey: `comment-title-check:${c.id}` }));
    const row = await comment(c.id);
    expect(row.titleCheckedAt).toBeNull();
    expect(row.requestedTitle).toBeNull();

    const other = await createTestProductionItem({});
    const plain = await createTestComment({ contentItemId: other.id, body: ASK });
    enqueue.mockClear();
    await queueCommentTitleCheck(plain.id, other.id);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("useRequestedTitle (titles-learn M2)", () => {
  it("puts the asked-for title on screen in the clip's saved edit and marks the comment", async () => {
    const { post, edit } = await seedClip();
    const c = await createTestComment({ contentItemId: post.id, body: ASK });
    await db.update(contentComments).set({ requestedTitle: WANT, titleCheckedAt: new Date() }).where(eq(contentComments.id, c.id));

    const res = await useRequestedTitle(c.id);
    expect(res).toEqual({ ok: true, clipIdeaId: edit.clipIdeaId, title: WANT });

    const [saved] = await db.select().from(clipEdits).where(eq(clipEdits.id, edit.id));
    expect(saved.revision).toBe(edit.revision + 1);
    const doc = parseDoc(saved.doc);
    if (!doc.ok) throw new Error(doc.error);
    const hook = doc.doc.layers.find((l): l is TextLayer => l.type === "text" && l.role === "hook")!;
    expect(hook.text).toBe(WANT);
    expect((await comment(c.id)).titleUsedAt).not.toBeNull();
  });

  it("refuses a comment with no ask and a post with no editor render", async () => {
    const { post } = await seedClip();
    const c = await createTestComment({ contentItemId: post.id, body: "<p>Looks great</p>" });
    expect(await useRequestedTitle(c.id)).toEqual({ ok: false, reason: "no_request" });

    const other = await createTestProductionItem({});
    const d = await createTestComment({ contentItemId: other.id, body: ASK });
    await db.update(contentComments).set({ requestedTitle: WANT }).where(eq(contentComments.id, d.id));
    expect(await useRequestedTitle(d.id)).toEqual({ ok: false, reason: "not_a_clip" });
  });
});
