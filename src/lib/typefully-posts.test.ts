import { describe, it, expect } from "vitest";
import { parseTypefullyDraftLinks, pickHandedInDraft, planTypefullyPosts, pickTypefullyMedia, typefullyExtension, type MediaRow } from "./typefully-posts";
import { typefullyPublishedUrl } from "./typefully";

describe("planTypefullyPosts", () => {
  it("X cross-post: tweet with media, CTA as the reply post", () => {
    // Shape of a real Starter Story cross-post's current draft (2026-11-30).
    const posts = planTypefullyPosts({
      postType: "x",
      draftContent: { tweet: "Meet Misha.\n\nHe failed at every idea.", cta: "Btw, i made this list:\nhttps://go.starterstory.com/cta-5dbc7acd" },
      contentBody: null,
      title: "Broke college kid failed at every idea",
    });
    expect(posts).toEqual([
      { text: "Meet Misha.\n\nHe failed at every idea.", withMedia: true },
      { text: "Btw, i made this list:\nhttps://go.starterstory.com/cta-5dbc7acd", withMedia: false },
    ]);
  });

  it("X with no CTA yet is a single post", () => {
    expect(planTypefullyPosts({ postType: "x", draftContent: { tweet: "hi", cta: "  " }, contentBody: null, title: null })).toEqual([
      { text: "hi", withMedia: true },
    ]);
  });

  it("falls back to contentBody, then title, then a space (Typefully refuses empty text)", () => {
    expect(planTypefullyPosts({ postType: "x", draftContent: null, contentBody: " body ", title: "t" })[0].text).toBe("body");
    expect(planTypefullyPosts({ postType: "x", draftContent: {}, contentBody: "", title: "Title" })[0].text).toBe("Title");
    expect(planTypefullyPosts({ postType: "x", draftContent: null, contentBody: null, title: null })[0].text).toBe(" ");
  });

  it("LinkedIn uses `body` and leaves the first-comment CTA out", () => {
    expect(planTypefullyPosts({ postType: "linkedin", draftContent: { body: "Post", cta: "comment" }, contentBody: null, title: null })).toEqual([
      { text: "Post", withMedia: true },
    ]);
  });
});

function m(index: number, contentType: string): MediaRow {
  return { index, kind: contentType.split("/")[0], contentType, s3Key: `k${index}`, s3Bucket: "b", sizeBytes: 1 };
}

describe("pickTypefullyMedia", () => {
  it("a video goes alone", () => {
    expect(pickTypefullyMedia([m(0, "image/png"), m(1, "video/mp4")]).map((r) => r.index)).toEqual([1]);
  });
  it("up to 4 images in post order, unsupported types dropped", () => {
    const rows = [m(5, "image/png"), m(1, "image/jpeg"), m(2, "image/heic"), m(3, "image/webp"), m(4, "image/gif"), m(0, "image/png")];
    expect(pickTypefullyMedia(rows).map((r) => r.index)).toEqual([0, 1, 3, 4]);
  });
  it("no media → none", () => {
    expect(pickTypefullyMedia([])).toEqual([]);
  });
  it("maps content types to extensions Typefully takes", () => {
    expect(typefullyExtension("video/quicktime")).toBe("mov");
    expect(typefullyExtension("image/JPEG")).toBe("jpg");
    expect(typefullyExtension("application/pdf")).toBeNull();
  });
});

describe("typefullyPublishedUrl", () => {
  it("reads the platform's URL, null until published", () => {
    expect(typefullyPublishedUrl({ status: "published", x_published_url: "https://x.com/starter_story/status/1", linkedin_published_url: null }, "x")).toBe(
      "https://x.com/starter_story/status/1",
    );
    expect(typefullyPublishedUrl({ status: "draft", x_published_url: null, linkedin_published_url: null }, "x")).toBeNull();
    expect(typefullyPublishedUrl({ status: "published", x_published_url: null, linkedin_published_url: "https://www.linkedin.com/feed/update/urn:li:share:1" }, "linkedin")).toBe(
      "https://www.linkedin.com/feed/update/urn:li:share:1",
    );
  });
});

describe("parseTypefullyDraftLinks", () => {
  // The shape a writer hands an X thread in with (a comment body, HTML).
  const comment = '<p><a href="https://typefully.com/?a=193209&amp;d=12282127" target="_blank">https://typefully.com/?a=193209&amp;d=12282127</a></p>';

  it("reads the social set and draft id from a pasted share link, &amp; and all", () => {
    const links = parseTypefullyDraftLinks(comment);
    expect(links[0]).toEqual({ draftId: 12282127, socialSetId: 193209, url: "https://typefully.com/?a=193209&d=12282127" });
  });

  it("reads the app's own /d/<id> links without a social set", () => {
    expect(parseTypefullyDraftLinks("ready: https://typefully.com/d/777.")).toEqual([
      { draftId: 777, socialSetId: null, url: "https://typefully.com/d/777" },
    ]);
  });

  it("ignores Typefully links that name no draft, and other sites", () => {
    expect(parseTypefullyDraftLinks("see https://typefully.com/ and https://typefully.com/?a=1 and https://x.com/?d=5")).toEqual([]);
    expect(parseTypefullyDraftLinks(null)).toEqual([]);
  });
});

describe("pickHandedInDraft", () => {
  it("takes the last link on the post's social set, skipping other sets", () => {
    const links = [
      { draftId: 1, socialSetId: 193209, url: "a" },
      { draftId: 2, socialSetId: 555, url: "b" },
    ];
    expect(pickHandedInDraft(links, 193209)?.draftId).toBe(1);
    expect(pickHandedInDraft(links, 555)?.draftId).toBe(2);
    expect(pickHandedInDraft([{ draftId: 3, socialSetId: null, url: "c" }], 193209)?.draftId).toBe(3);
    expect(pickHandedInDraft(links, 42)).toBeNull();
  });
});
