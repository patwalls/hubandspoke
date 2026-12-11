/**
 * Titles asked for in comments → one click for the editor (titles-learn M2).
 *
 * 1. `checkCommentTitleRequest` (worker task `comment-title-check`, enqueued
 *    when a comment is posted or edited): if the comment is on a clip the
 *    in-app editor rendered, Haiku reads whether it asks for a new on-screen
 *    title and stores the exact words on the comment. Read once per comment
 *    body (`title_checked_at`).
 * 2. `useRequestedTitle` (POST /api/comments/[id]/use-title): puts those
 *    words where the clip's title is in its saved edit (see
 *    `clip-editor/requested-title.ts`), so the editor opens the clip with
 *    the new title in place and only has to re-export.
 *
 * The title the clip then ships with is what the hook writer learns from
 * (titles-learn M1 pairs in `hook-rewrites.ts`) — no separate store.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipEdits, clipRenders, contentComments } from "@/lib/db/schema";
import { parseDoc, type ClipEditDoc } from "@/lib/clip-editor/doc";
import { shippedHookLine } from "@/lib/clip-editor/hook-rewrites";
import { applyRequestedTitle } from "@/lib/clip-editor/requested-title";
import { htmlToPlainText } from "@/lib/comments/sanitize";
import { readTitleRequest, type TitleRequestResult } from "@/lib/comments/title-request-agent";
import { enqueue } from "@/jobs/enqueue";
import { saveClipEdit } from "./save";

type Reader = (args: { comment: string; currentTitle: string | null }) => Promise<TitleRequestResult>;

/** The clip edit behind the item's latest in-app render, or null when the
 *  item's video never came from the editor. */
async function editForItem(productionItemId: string): Promise<{ clipIdeaId: string; revision: number; doc: ClipEditDoc } | null> {
  const [row] = await db
    .select({ clipIdeaId: clipEdits.clipIdeaId, revision: clipEdits.revision, doc: clipEdits.doc })
    .from(clipRenders)
    .innerJoin(clipEdits, eq(clipEdits.id, clipRenders.clipEditId))
    .where(eq(clipRenders.productionItemId, productionItemId))
    .orderBy(desc(clipRenders.createdAt))
    .limit(1);
  if (!row) return null;
  const parsed = parseDoc(row.doc);
  return parsed.ok ? { clipIdeaId: row.clipIdeaId, revision: row.revision, doc: parsed.doc } : null;
}

/**
 * Queue the read for a just-posted or just-edited comment — only on items
 * whose video the in-app editor rendered, so ordinary comments never touch
 * the queue. Fire-and-forget: a failure is logged, the comment stands.
 */
export async function queueCommentTitleCheck(commentId: string, productionItemId: string, opts: { edited?: boolean } = {}): Promise<void> {
  try {
    const [render] = await db
      .select({ id: clipRenders.id })
      .from(clipRenders)
      .where(eq(clipRenders.productionItemId, productionItemId))
      .limit(1);
    if (!render) return;
    if (opts.edited) {
      // New words, new read — unless the editor already used the old title.
      await db
        .update(contentComments)
        .set({ titleCheckedAt: null, requestedTitle: null })
        .where(and(eq(contentComments.id, commentId), isNull(contentComments.titleUsedAt)));
    }
    await enqueue("comment-title-check", { commentId }, { jobKey: `comment-title-check:${commentId}`, maxAttempts: 3 });
  } catch (err) {
    console.error("[comment] title check enqueue failed", err);
  }
}

export type CheckResult = "cached" | "missing" | "not-a-clip" | "empty" | "asked" | "no-ask";

/**
 * Read one comment for a title request and store the answer. Idempotent: a
 * comment already read is left alone (an edit clears `title_checked_at`).
 * A failed model call throws so the worker retries.
 */
export async function checkCommentTitleRequest(commentId: string, opts: { read?: Reader } = {}): Promise<CheckResult> {
  const [c] = await db
    .select({ body: contentComments.body, itemId: contentComments.contentItemId, checkedAt: contentComments.titleCheckedAt })
    .from(contentComments)
    .where(eq(contentComments.id, commentId))
    .limit(1);
  if (!c) return "missing";
  if (c.checkedAt) return "cached";

  const stamp = (requestedTitle: string | null) =>
    db
      .update(contentComments)
      .set({ requestedTitle, titleCheckedAt: new Date() })
      .where(and(eq(contentComments.id, commentId), isNull(contentComments.titleCheckedAt)));

  const edit = await editForItem(c.itemId);
  if (!edit) {
    await stamp(null);
    return "not-a-clip";
  }
  const plain = htmlToPlainText(c.body).trim();
  if (!plain) {
    await stamp(null);
    return "empty";
  }
  const read = opts.read ?? readTitleRequest;
  const res = await read({ comment: plain, currentTitle: shippedHookLine(edit.doc) });
  if (!res.ok) {
    throw new Error(`title-request read failed: ${res.failure.reason}${"message" in res.failure ? ` ${res.failure.message}` : ""}`);
  }
  await stamp(res.title);
  return res.title ? "asked" : "no-ask";
}

export type UseTitleResult =
  | { ok: true; clipIdeaId: string; title: string }
  /** no_request: the comment asks for no title. not_a_clip: the item has no
   *  editor render. no_slot: the clip has no single title on screen to
   *  replace. conflict: the edit was saved elsewhere at the same moment. */
  | { ok: false; reason: "no_request" | "not_a_clip" | "no_slot" | "conflict" };

/** Put the comment's requested title into the clip's saved edit. */
export async function useRequestedTitle(commentId: string): Promise<UseTitleResult> {
  const [c] = await db
    .select({ itemId: contentComments.contentItemId, title: contentComments.requestedTitle })
    .from(contentComments)
    .where(eq(contentComments.id, commentId))
    .limit(1);
  if (!c?.title) return { ok: false, reason: "no_request" };
  const edit = await editForItem(c.itemId);
  if (!edit) return { ok: false, reason: "not_a_clip" };
  const doc = applyRequestedTitle(edit.doc, c.title);
  if (!doc) return { ok: false, reason: "no_slot" };
  const saved = await saveClipEdit({ clipIdeaId: edit.clipIdeaId, expectedRevision: edit.revision, doc });
  if (!saved.ok) return { ok: false, reason: "conflict" };
  await db.update(contentComments).set({ titleUsedAt: new Date() }).where(eq(contentComments.id, commentId));
  return { ok: true, clipIdeaId: edit.clipIdeaId, title: c.title };
}
