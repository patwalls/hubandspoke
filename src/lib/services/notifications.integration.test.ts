import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

vi.mock("@/jobs/enqueue", () => ({ enqueue: vi.fn(async () => {}) }));

import { enqueue } from "@/jobs/enqueue";
import { db } from "@/lib/db";
import { notifications } from "@/lib/db/schema";
import { createTestComment, createTestProductionItem, createTestUser } from "@/test/factories";
import {
  ASSIGNMENT_FOLD_WINDOW_MS,
  enqueueNotification,
  notifyAssignedOnCreate,
  REPLIED_TO_WINDOW_MS,
  repliedToFor,
} from "./notifications";

const enqueueMock = vi.mocked(enqueue);

async function setup() {
  const editor = await createTestUser({ passwordHash: "x" });
  const curator = await createTestUser({ passwordHash: "x" });
  const item = await createTestProductionItem({});
  return { editor, curator, item };
}

function mention(userId: string, itemId: string, actorId: string, fold: boolean) {
  return enqueueNotification({
    userId,
    kind: "mention",
    contentItemId: itemId,
    actorUserId: actorId,
    foldIntoRecentAssignment: fold,
    payload: { kind: "mention", title: "t", excerpt: "@Editor", authorName: "C" },
  });
}

function assign(userId: string, itemId: string, actorId: string) {
  return enqueueNotification({
    userId,
    kind: "assigned",
    contentItemId: itemId,
    actorUserId: actorId,
    payload: { kind: "assigned", title: "t" },
  });
}

describe("enqueueNotification — one email per assignment", () => {
  beforeEach(() => enqueueMock.mockClear());

  it("a bare @mention right after assigning lands in the bell but sends no second email", async () => {
    const { editor, curator, item } = await setup();
    await assign(editor.id, item.id, curator.id);
    await mention(editor.id, item.id, curator.id, true);

    expect(enqueueMock).toHaveBeenCalledTimes(1); // the assignment email only
    const rows = await db
      .select({ kind: notifications.kind })
      .from(notifications)
      .where(and(eq(notifications.userId, editor.id), eq(notifications.contentItemId, item.id)));
    expect(rows.map((r) => r.kind).sort()).toEqual(["assigned", "mention"]);
  });

  it("a mention that says something still emails", async () => {
    const { editor, curator, item } = await setup();
    await assign(editor.id, item.id, curator.id);
    await mention(editor.id, item.id, curator.id, false);
    expect(enqueueMock).toHaveBeenCalledTimes(2);
  });

  it("a bare @mention with no recent assignment still emails", async () => {
    const { editor, curator, item } = await setup();
    await mention(editor.id, item.id, curator.id, true);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("an assignment older than the window doesn't fold the ping", async () => {
    const { editor, curator, item } = await setup();
    await assign(editor.id, item.id, curator.id);
    await db
      .update(notifications)
      .set({ createdAt: new Date(Date.now() - ASSIGNMENT_FOLD_WINDOW_MS - 60_000) })
      .where(eq(notifications.userId, editor.id));
    await mention(editor.id, item.id, curator.id, true);
    expect(enqueueMock).toHaveBeenCalledTimes(2);
  });

  it("an assignment on another post doesn't fold the ping", async () => {
    const { editor, curator, item } = await setup();
    const other = await createTestProductionItem({});
    await assign(editor.id, other.id, curator.id);
    await mention(editor.id, item.id, curator.id, true);
    expect(enqueueMock).toHaveBeenCalledTimes(2);
  });
});

// The post page tells the assigner how the new editor heard (assigned-notice.ts),
// so the return value has to match what actually happened.
describe("enqueueNotification — reports how the person was told", () => {
  beforeEach(() => enqueueMock.mockClear());

  it("email when the person can sign in", async () => {
    const { editor, curator, item } = await setup();
    expect(await assign(editor.id, item.id, curator.id)).toBe("email");
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("bell only when the person has no login yet", async () => {
    const { curator, item } = await setup();
    const contractor = await createTestUser({});
    expect(await assign(contractor.id, item.id, curator.id)).toBe("bell");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("none when you assign yourself", async () => {
    const { curator, item } = await setup();
    expect(await assign(curator.id, item.id, curator.id)).toBe("none");
  });

  it("bell for a bare @mention folded into a fresh assignment", async () => {
    const { editor, curator, item } = await setup();
    await assign(editor.id, item.id, curator.id);
    expect(await mention(editor.id, item.id, curator.id, true)).toBe("bell");
  });
});

describe("notifyAssignedOnCreate — a post born assigned tells its editor", () => {
  beforeEach(() => enqueueMock.mockClear());

  it("writes the assigned bell row and queues the email", async () => {
    const { editor, curator, item } = await setup();
    const delivery = await notifyAssignedOnCreate({
      editorUserId: editor.id,
      actorUserId: curator.id,
      contentItemId: item.id,
      title: "t",
    });
    expect(delivery).toBe("email");
    const rows = await db
      .select({ kind: notifications.kind })
      .from(notifications)
      .where(and(eq(notifications.userId, editor.id), eq(notifications.contentItemId, item.id)));
    expect(rows.map((r) => r.kind)).toEqual(["assigned"]);
  });

  it("then the curator's bare @mention sends no second email", async () => {
    const { editor, curator, item } = await setup();
    await notifyAssignedOnCreate({ editorUserId: editor.id, actorUserId: curator.id, contentItemId: item.id, title: "t" });
    await mention(editor.id, item.id, curator.id, true);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("self-assignment and no editor notify nobody", async () => {
    const { curator, item } = await setup();
    expect(
      await notifyAssignedOnCreate({ editorUserId: curator.id, actorUserId: curator.id, contentItemId: item.id, title: "t" }),
    ).toBe("none");
    expect(
      await notifyAssignedOnCreate({ editorUserId: null, actorUserId: curator.id, contentItemId: item.id, title: "t" }),
    ).toBe("none");
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});

describe("repliedToFor — the comment a reply answers (mentions-land M3)", () => {
  const at = (msAgo: number) => new Date(Date.now() - msAgo);

  it("returns the recipient's latest earlier comment on the post, as real text", async () => {
    const { editor, curator, item } = await setup();
    await createTestComment({ contentItemId: item.id, userId: editor.id, body: "<p>first</p>", createdAt: at(3 * 3600_000) });
    await createTestComment({ contentItemId: item.id, userId: editor.id, body: "<p>Hook &amp; cut ready?</p>", createdAt: at(2 * 3600_000) });
    const reply = await createTestComment({ contentItemId: item.id, userId: curator.id, body: "<p>@Editor yes</p>", createdAt: at(3600_000) });
    expect(await repliedToFor(editor.id, reply.id)).toBe("Hook & cut ready?");
  });

  it("ignores later comments, other people's, other posts', and ones past the window", async () => {
    const { editor, curator, item } = await setup();
    const other = await createTestProductionItem({});
    await createTestComment({ contentItemId: item.id, userId: editor.id, body: "old", createdAt: at(REPLIED_TO_WINDOW_MS + 3600_000) });
    await createTestComment({ contentItemId: other.id, userId: editor.id, body: "elsewhere", createdAt: at(7200_000) });
    await createTestComment({ contentItemId: item.id, userId: curator.id, body: "mine", createdAt: at(5400_000) });
    const reply = await createTestComment({ contentItemId: item.id, userId: curator.id, body: "@Editor ping", createdAt: at(3600_000) });
    await createTestComment({ contentItemId: item.id, userId: editor.id, body: "after", createdAt: at(60_000) });
    expect(await repliedToFor(editor.id, reply.id)).toBeNull();
  });
});
