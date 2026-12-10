import { describe, it, expect } from "vitest";
import { pastPostsBrief, pickPastPosts, type PastPostCandidate } from "./past-posts";

function c(p: Partial<PastPostCandidate> & { id: string }): PastPostCandidate {
  return { title: null, contentBody: null, views: 0, postType: "instagram_reel", format: null, publishedDate: "2026-11-01", ...p };
}

describe("pickPastPosts", () => {
  it("puts the format's own posts first, then the rest by views", () => {
    const posts = pickPastPosts(
      [
        c({ id: "big", contentBody: "Big one", views: 90_000 }),
        c({ id: "own", contentBody: "Tagged", views: 1_000, format: "IG Clip" }),
        c({ id: "mid", contentBody: "Middle", views: 5_000 }),
      ],
      "IG Clip",
    );
    expect(posts.map((p) => p.id)).toEqual(["own", "big", "mid"]);
    expect(posts[0].own).toBe(true);
  });

  it("skips posts with no words, keeps the best copy of a cross-posted caption, and caps the count", () => {
    const posts = pickPastPosts(
      [
        c({ id: "a", contentBody: "Same caption", views: 10 }),
        c({ id: "a2", contentBody: "same caption", views: 5 }),
        c({ id: "empty", contentBody: "  ", title: null, views: 999 }),
        ...Array.from({ length: 20 }, (_, i) => c({ id: `n${i}`, contentBody: `Post ${i}`, views: i })),
      ],
      null,
      12,
    );
    expect(posts).toHaveLength(12);
    expect(posts.map((p) => p.id)).not.toContain("empty");
    expect(posts.filter((p) => p.caption?.toLowerCase() === "same caption")).toHaveLength(1);
  });

  it("uses the title when there is no caption (YouTube videos), and trims long captions", () => {
    const [yt, long] = pickPastPosts(
      [
        c({ id: "yt", title: "I Tried 10 AI Tools", postType: "youtube_long", views: 50 }),
        c({ id: "long", contentBody: "x".repeat(2000), views: 10 }),
      ],
      null,
    );
    expect(yt.caption).toBeNull();
    expect(yt.title).toBe("I Tried 10 AI Tools");
    expect(long.caption!.length).toBeLessThanOrEqual(701);
    expect(long.caption!.endsWith("…")).toBe(true);
  });
});

describe("pastPostsBrief", () => {
  it("trims a long caption of bold letters without leaving half a character (the AI request would be invalid JSON)", () => {
    const bold = "𝐖".repeat(800);
    const [p] = pickPastPosts([c({ id: "b", contentBody: bold })], null);
    expect(p.caption).toBe(`${"𝐖".repeat(700)}…`);
  });

  it("numbers the posts with views and their words", () => {
    const text = pastPostsBrief(
      pickPastPosts([c({ id: "a", title: "T", contentBody: "Caption here", views: 12_345, format: "F" })], "F"),
    );
    expect(text).toContain("Post 1 — 12,345 views, instagram_reel, already in this format");
    expect(text).toContain("Title: T");
    expect(text).toContain("Caption: Caption here");
  });
});
