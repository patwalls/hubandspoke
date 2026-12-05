import { describe, it, expect } from "vitest";
import { copyChips, copyLabel, copyState } from "./copies-line";

const copy = (id: string, status: string | null, postType: string | null, platform?: string) => ({
  id,
  status,
  postType,
  account: platform ? { platform } : null,
});

describe("copyState", () => {
  it("reads only Published as live; Scheduled and Killed are their own states", () => {
    expect(copyState("Published")).toBe("live");
    expect(copyState("Scheduled")).toBe("scheduled");
    expect(copyState("Killed")).toBe("killed");
    expect(copyState("Ready To Publish")).toBe("in-progress");
    expect(copyState(null)).toBe("in-progress");
  });
});

describe("copyLabel", () => {
  it("names the post type so a YouTube post and a Short stay apart", () => {
    expect(copyLabel({ postType: "youtube_shorts", account: { platform: "youtube" } })).toBe("Shorts");
    expect(copyLabel({ postType: "youtube_community", account: { platform: "youtube" } })).toBe("YT post");
  });
  it("falls back to the account's platform, then a plain word", () => {
    expect(copyLabel({ postType: "something_new", account: { platform: "threads" } })).toBe("Threads");
    expect(copyLabel({ postType: null, account: null })).toBe("Copy");
  });
});

describe("copyChips", () => {
  it("is empty for a post with no copies", () => {
    expect(copyChips([])).toEqual([]);
  });
  it("puts copies still to act on first, killed last, keeping creation order within a state", () => {
    const chips = copyChips([
      copy("a", "Published", "x"),
      copy("b", "Killed", "threads"),
      copy("c", "Ready To Publish", "linkedin"),
      copy("d", "Scheduled", "tiktok"),
      copy("e", "Assigned", "facebook_post"),
      copy("f", "Published", "youtube_shorts"),
    ]);
    expect(chips.map((c) => c.id)).toEqual(["c", "e", "d", "a", "f", "b"]);
    expect(chips[0]).toEqual({ id: "c", label: "LinkedIn", state: "in-progress", status: "Ready To Publish" });
  });
});
