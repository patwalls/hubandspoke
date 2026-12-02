/**
 * The editor session carries the section picker's stitch-in suggestions
 * (clip stitching M2): the clip's own section's lines, and none once that
 * section is killed.
 */
import { describe, it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clipEdits } from "@/lib/db/schema";
import {
  createTestClipIdea,
  createTestClipSection,
  createTestProductionItem,
  createTestTranscript,
  getTestUserId,
} from "@/test/factories";
import type { SupportingMoment } from "@/lib/clip-stitch";

vi.mock("@/jobs/enqueue", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/s3", async (orig) => ({
  ...(await orig<typeof import("@/lib/s3")>()),
  getPresignedGetUrl: async () => "https://vitest.invalid/pillar.mp4",
}));

const { loadClipEditorSession } = await import("./session");
const { saveClipEdit } = await import("./save");

const MOMENT: SupportingMoment = {
  quote: "we were doing ten grand a month by then",
  role: "payoff",
  why: "The number the clip's tactic pays off in",
  startSec: 400,
  endSec: 406,
};

async function seed(opts: { killed?: boolean; moments?: SupportingMoment[] | null }) {
  const pillar = await createTestProductionItem({
    postType: "youtube_long",
    mediaS3Bucket: "vitest-bucket",
    mediaS3Key: "vitest/pillar.mp4",
  });
  await createTestTranscript({
    productionItemId: pillar.id,
    segments: [
      { startSec: 0, endSec: 200, text: "the opening of the episode" },
      { startSec: 400, endSec: 406, text: MOMENT.quote },
    ],
  });
  const section = await createTestClipSection({
    pillarId: pillar.id,
    supportingMoments: opts.moments === undefined ? [MOMENT] : opts.moments,
    killedAt: opts.killed ? new Date() : undefined,
  });
  return createTestClipIdea({ sourceProductionItemId: pillar.id, clipSectionId: section.id, startSec: 10, endSec: 40 });
}

describe("loadClipEditorSession · supportingMoments", () => {
  it("offers the section's stitch-in lines", async () => {
    const idea = await seed({});
    const session = await loadClipEditorSession({ clipIdeaId: idea.id, userId: await getTestUserId() });
    expect(session.supportingMoments).toEqual([MOMENT]);
  });

  it("offers none for a killed section or a pre-v2 section", async () => {
    const userId = await getTestUserId();
    const killed = await seed({ killed: true });
    expect((await loadClipEditorSession({ clipIdeaId: killed.id, userId })).supportingMoments).toEqual([]);
    const old = await seed({ moments: null });
    expect((await loadClipEditorSession({ clipIdeaId: old.id, userId })).supportingMoments).toEqual([]);
  });

  // M3: the editor asks the worker for lines only for a pre-v2 section that
  // was never asked — not a killed one, and not one that already answered.
  it("marks only a never-asked pre-v2 section as pending", async () => {
    const userId = await getTestUserId();
    const old = await seed({ moments: null });
    expect((await loadClipEditorSession({ clipIdeaId: old.id, userId })).stitchPending).toBe(true);
    const killed = await seed({ killed: true, moments: null });
    expect((await loadClipEditorSession({ clipIdeaId: killed.id, userId })).stitchPending).toBe(false);
    const answered = await seed({ moments: [] });
    expect((await loadClipEditorSession({ clipIdeaId: answered.id, userId })).stitchPending).toBe(false);
  });
});

// watch-the-moment M4: ~80 editor opens a month were peeks at ideas nobody
// went on to cut, and each one left an untouched draft row behind.
describe("loadClipEditorSession · opening stores nothing", () => {
  it("builds the default edit without writing it; the first save stores it and the next open reads it", async () => {
    const userId = await getTestUserId();
    const idea = await seed({});

    const first = await loadClipEditorSession({ clipIdeaId: idea.id, userId });
    expect(first.edit.id).toBeNull();
    expect(first.edit.revision).toBe(1);
    expect(await db.select().from(clipEdits).where(eq(clipEdits.clipIdeaId, idea.id))).toHaveLength(0);
    // A second peek still leaves nothing.
    await loadClipEditorSession({ clipIdeaId: idea.id, userId });
    expect(await db.select().from(clipEdits).where(eq(clipEdits.clipIdeaId, idea.id))).toHaveLength(0);

    const saved = await saveClipEdit({ clipIdeaId: idea.id, expectedRevision: first.edit.revision, doc: first.edit.doc, userId });
    expect(saved).toEqual({ ok: true, revision: 2 });

    const again = await loadClipEditorSession({ clipIdeaId: idea.id, userId });
    expect(again.edit.id).not.toBeNull();
    expect(again.edit.revision).toBe(2);
    expect(again.edit.doc).toEqual(first.edit.doc);
  });
});
