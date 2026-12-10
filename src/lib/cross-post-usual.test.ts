import { describe, expect, it } from "vitest";
import { usualAllDone, usualEditorOf, usuallyNeedsEdit, usualTargetKeys, wentToEditorFirst, type TargetCommonalityRow } from "./cross-post-usual";

const row = (accountId: string, postType: string, recentSources: number, recentTotal: number, count = recentSources): TargetCommonalityRow => ({
  accountId,
  postType,
  count,
  recentSources,
  recentTotal,
});

describe("usualTargetKeys", () => {
  it("picks the pairs at least half of the format's recent sources went to", () => {
    // 28 sources: TikTok + Shorts nearly always, X on 13 of them (not a habit).
    const ranking = [row("tt", "tiktok", 26, 28), row("yt", "youtube_shorts", 26, 28), row("x", "x", 13, 28)];
    expect(usualTargetKeys(ranking, ["tt:tiktok", "yt:youtube_shorts", "x:x"])).toEqual([
      "tt:tiktok",
      "yt:youtube_shorts",
    ]);
  });

  it("counts exactly half as usual", () => {
    expect(usualTargetKeys([row("a", "x", 2, 4)], ["a:x"])).toEqual(["a:x"]);
  });

  it("has no usual until the format has 3 recent sources", () => {
    expect(usualTargetKeys([row("a", "x", 2, 2)], ["a:x"])).toEqual([]);
  });

  it("skips targets already cross-posted or no longer on the brand", () => {
    const ranking = [row("a", "x", 5, 5), row("b", "threads", 5, 5), row("gone", "linkedin", 5, 5)];
    expect(usualTargetKeys(ranking, ["b:threads"])).toEqual(["b:threads"]);
  });

  it("ignores rows without recent counts (old payloads, all-time-only history)", () => {
    expect(usualTargetKeys([{ accountId: "a", postType: "x", count: 40 }], ["a:x"])).toEqual([]);
    expect(usualTargetKeys(undefined, ["a:x"])).toEqual([]);
  });
});

describe("usualEditorOf", () => {
  const handed = (editor: string, creator = "curator") => ({ editorUserId: editor, creatorUserId: creator });

  it("names the editor a target's last five cross-posts were all handed to", () => {
    expect(usualEditorOf(Array.from({ length: 6 }, () => handed("shorts-editor")))).toBe("shorts-editor");
  });

  it("only looks at the latest five", () => {
    const rows = [...Array.from({ length: 5 }, () => handed("shorts-editor")), handed("someone-else")];
    expect(usualEditorOf(rows)).toBe("shorts-editor");
  });

  it("is not a habit with fewer than five, or one exception", () => {
    expect(usualEditorOf(Array.from({ length: 4 }, () => handed("shorts-editor")))).toBeNull();
    const rows = Array.from({ length: 5 }, () => handed("shorts-editor"));
    rows[2] = handed("someone-else");
    expect(usualEditorOf(rows)).toBeNull();
  });

  it("ignores targets where whoever posts keeps them (no hand-off)", () => {
    expect(usualEditorOf(Array.from({ length: 5 }, () => handed("curator", "curator")))).toBeNull();
    const rows = Array.from({ length: 5 }, () => handed("shorts-editor"));
    rows[4] = handed("shorts-editor", "shorts-editor");
    expect(usualEditorOf(rows)).toBeNull();
  });

  it("needs an editor and a known creator", () => {
    expect(usualEditorOf(Array.from({ length: 5 }, () => ({ editorUserId: null, creatorUserId: "curator" })))).toBeNull();
    expect(usualEditorOf(Array.from({ length: 5 }, () => ({ editorUserId: "shorts-editor", creatorUserId: null })))).toBeNull();
  });
});

describe("usuallyNeedsEdit", () => {
  const movedToEditor = { firstChange: { from: "Ready To Publish", to: "Assigned" }, status: "Published" };
  const createdAssigned = { firstChange: null, status: "Assigned" };
  const handedIn = { firstChange: { from: "Assigned", to: "Review" }, status: "Review" };
  const straightOut = { firstChange: { from: "Ready To Publish", to: "Published" }, status: "Published" };
  const untouched = { firstChange: null, status: "Ready To Publish" };

  it("counts a hand move to Assigned, a create as Assigned, and a hand-in from Assigned", () => {
    expect(wentToEditorFirst(movedToEditor)).toBe(true);
    expect(wentToEditorFirst(createdAssigned)).toBe(true);
    expect(wentToEditorFirst(handedIn)).toBe(true);
    expect(wentToEditorFirst(straightOut)).toBe(false);
    expect(wentToEditorFirst(untouched)).toBe(false);
  });

  it("is on when the last five all went to an editor, mixing old hand moves and new Needs-an-edit creates", () => {
    // Once the default is on, new ones are created Assigned — the habit must keep itself.
    expect(usuallyNeedsEdit([createdAssigned, createdAssigned, handedIn, movedToEditor, movedToEditor])).toBe(true);
  });

  it("is off with fewer than five, or one that went straight out", () => {
    expect(usuallyNeedsEdit(Array.from({ length: 4 }, () => movedToEditor))).toBe(false);
    expect(usuallyNeedsEdit([movedToEditor, movedToEditor, untouched, movedToEditor, movedToEditor])).toBe(false);
    expect(usuallyNeedsEdit([movedToEditor, straightOut, movedToEditor, movedToEditor, movedToEditor, movedToEditor])).toBe(false);
  });

  it("only looks at the latest five", () => {
    expect(usuallyNeedsEdit([...Array.from({ length: 5 }, () => movedToEditor), straightOut])).toBe(true);
  });
});

describe("usualAllDone", () => {
  // A reel format whose usual is TikTok + Shorts + X (a second TikTok is occasional).
  const ranking = [
    row("tt", "tiktok", 27, 43),
    row("yt", "youtube_shorts", 27, 43),
    row("x", "x", 23, 43),
    row("tt2", "tiktok", 16, 43),
  ];
  const copy = (accountId: string, postType: string | null) => ({ accountId, postType });

  it("is done when every usual target already has a copy", () => {
    expect(usualAllDone(ranking, [copy("tt", "tiktok"), copy("yt", "youtube_shorts"), copy("x", "x")])).toBe(true);
  });

  it("is not done while one usual target is still missing", () => {
    expect(usualAllDone(ranking, [copy("tt", "tiktok"), copy("yt", "youtube_shorts")])).toBe(false);
  });

  it("ignores occasional targets: a missing second TikTok doesn't keep it open", () => {
    expect(usualAllDone(ranking, [copy("x", "x"), copy("yt", "youtube_shorts"), copy("tt", "tiktok"), copy("li", "linkedin")])).toBe(true);
  });

  it("never folds a format with no usual yet", () => {
    expect(usualAllDone([row("a", "x", 2, 2)], [copy("a", "x")])).toBe(false);
    expect(usualAllDone(undefined, [copy("a", "x")])).toBe(false);
    expect(usualAllDone([], [])).toBe(false);
  });

  it("matches on account AND post type (an X copy on another account doesn't count)", () => {
    expect(usualAllDone(ranking, [copy("tt", "tiktok"), copy("yt", "youtube_shorts"), copy("x2", "x")])).toBe(false);
  });
});
