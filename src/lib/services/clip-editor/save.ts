import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipEdits, clipIdeas } from "@/lib/db/schema";
import { findHookLayer, type ClipEditDoc } from "@/lib/clip-editor/doc";

/** The revision of an edit that is not stored yet: the editor opens on the
 *  untouched default as revision 1, and its first save stores revision 2. */
export const UNSTORED_REVISION = 1;

export type SaveClipEditResult =
  | { ok: true; revision: number }
  /** Someone (another tab) saved first. The client must reload, not retry. */
  | { ok: false; reason: "conflict"; currentRevision: number }
  | { ok: false; reason: "not_found" };

/**
 * Persist an edit document with optimistic concurrency: the UPDATE only
 * lands if the row is still at the revision the client loaded.
 *
 * Also mirrors the hook text back onto the clip idea while it is still
 * undecided, so the queue row and the classic dialog show the hook the
 * editor actually wrote. Once the idea is promoted the production item owns
 * the hook and the idea is left alone.
 */
export async function saveClipEdit(args: {
  clipIdeaId: string;
  expectedRevision: number;
  doc: ClipEditDoc;
  /** Who stores it, when this save is the one that creates the row. */
  userId?: string | null;
}): Promise<SaveClipEditResult> {
  const [updated] = await updateEdit(args);
  if (updated) {
    await mirrorHook(args.clipIdeaId, args.doc);
    return { ok: true, revision: updated.revision };
  }

  const [current] = await db
    .select({ revision: clipEdits.revision })
    .from(clipEdits)
    .where(eq(clipEdits.clipIdeaId, args.clipIdeaId))
    .limit(1);
  if (current) return { ok: false, reason: "conflict", currentRevision: current.revision };

  // No row yet: opening the editor no longer stores one (session.ts), so the
  // first save of the untouched default (revision 1) creates it, as revision
  // 2 — "saved at least once", which is what the queue's Draft badge reads.
  // Only an undecided idea gets a new edit.
  if (args.expectedRevision !== UNSTORED_REVISION) return { ok: false, reason: "not_found" };
  const [idea] = await db
    .select({ status: clipIdeas.status })
    .from(clipIdeas)
    .where(eq(clipIdeas.id, args.clipIdeaId))
    .limit(1);
  if (!idea || idea.status !== "suggested") return { ok: false, reason: "not_found" };
  const [created] = await db
    .insert(clipEdits)
    .values({
      clipIdeaId: args.clipIdeaId,
      doc: args.doc,
      revision: UNSTORED_REVISION + 1,
      createdByUserId: args.userId ?? null,
    })
    .onConflictDoNothing({ target: clipEdits.clipIdeaId })
    .returning({ revision: clipEdits.revision });
  if (!created) {
    // Another tab stored it first: same as any stale writer.
    const [winner] = await db
      .select({ revision: clipEdits.revision })
      .from(clipEdits)
      .where(eq(clipEdits.clipIdeaId, args.clipIdeaId))
      .limit(1);
    return { ok: false, reason: "conflict", currentRevision: winner?.revision ?? UNSTORED_REVISION + 1 };
  }
  await mirrorHook(args.clipIdeaId, args.doc);
  return { ok: true, revision: created.revision };
}

function updateEdit(args: { clipIdeaId: string; expectedRevision: number; doc: ClipEditDoc }) {
  return db
    .update(clipEdits)
    .set({
      doc: args.doc,
      revision: sql`${clipEdits.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(clipEdits.clipIdeaId, args.clipIdeaId),
        eq(clipEdits.revision, args.expectedRevision),
      ),
    )
    .returning({ revision: clipEdits.revision });
}

async function mirrorHook(clipIdeaId: string, doc: ClipEditDoc): Promise<void> {
  const hook = findHookLayer(doc)?.text.trim();
  if (hook) {
    await db
      .update(clipIdeas)
      .set({ hook })
      .where(and(eq(clipIdeas.id, clipIdeaId), eq(clipIdeas.status, "suggested")));
  }
}
