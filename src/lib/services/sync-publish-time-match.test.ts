import { describe, it, expect } from "vitest";
import {
  isUnreadablePastedLink,
  pairByPublishTime,
  pairSyncTwins,
} from "./sync-publish-time-match";

const at = (hhmm: string) => new Date(`2026-11-29T${hhmm}:00Z`);

describe("pairByPublishTime", () => {
  // The bug: a LinkedIn post pasted as urn:li:share:… at 14:00 and synced
  // (as activity-…) at 14:01 became a second row.
  it("pairs a synced post with the one row pasted minutes apart", () => {
    const pairs = pairByPublishTime(
      [{ key: "7532892567349272576", publishedAt: at("14:01") }],
      [{ id: "row-a", publishedAt: at("14:00") }]
    );
    expect(pairs.get("7532892567349272576")).toBe("row-a");
  });

  it("leaves a post alone when nothing was pasted near it", () => {
    const pairs = pairByPublishTime(
      [{ key: "p1", publishedAt: at("14:00") }],
      [{ id: "row-a", publishedAt: at("15:00") }]
    );
    expect(pairs.size).toBe(0);
  });

  it("refuses when two pasted rows could be the post", () => {
    const pairs = pairByPublishTime(
      [{ key: "p1", publishedAt: at("14:05") }],
      [
        { id: "row-a", publishedAt: at("14:00") },
        { id: "row-b", publishedAt: at("14:10") },
      ]
    );
    expect(pairs.size).toBe(0);
  });

  it("refuses when two synced posts could be the pasted row", () => {
    const pairs = pairByPublishTime(
      [
        { key: "p1", publishedAt: at("14:00") },
        { key: "p2", publishedAt: at("14:04") },
      ],
      [{ id: "row-a", publishedAt: at("14:02") }]
    );
    expect(pairs.size).toBe(0);
  });

  // The caller passes every fetched post, matched ones included: a pasted row
  // the sync already doubled (its post is in the batch) must not be handed to
  // the next post published ten minutes later.
  it("refuses when the row's own post is in the batch, even if already matched", () => {
    const pairs = pairByPublishTime(
      [
        { key: "already-has-a-sync-row", publishedAt: at("14:00") },
        { key: "next-post", publishedAt: at("14:10") },
      ],
      [{ id: "row-a", publishedAt: at("14:00") }]
    );
    expect(pairs.has("next-post")).toBe(false);
  });

  it("pairs each post with its own row when a day has several", () => {
    const pairs = pairByPublishTime(
      [
        { key: "p1", publishedAt: at("09:00") },
        { key: "p2", publishedAt: at("13:00") },
      ],
      [
        { id: "row-b", publishedAt: at("13:02") },
        { id: "row-a", publishedAt: at("09:01") },
      ]
    );
    expect(Object.fromEntries(pairs)).toEqual({ p1: "row-a", p2: "row-b" });
  });

  it("skips posts or rows with no time, and posts with no id", () => {
    const pairs = pairByPublishTime(
      [
        { key: "", publishedAt: at("14:00") },
        { key: "p2", publishedAt: null },
      ],
      [{ id: "row-a", publishedAt: at("14:00") }, { id: "row-b", publishedAt: null }]
    );
    expect(pairs.size).toBe(0);
  });
});

describe("isUnreadablePastedLink", () => {
  it.each([
    ["linkedin", "https://www.linkedin.com/feed/update/urn:li:share:7473161549969321985", true],
    ["linkedin", "https://www.linkedin.com/feed/update/urn:li:ugcPost:7473161549969321985/", true],
    ["linkedin", "https://lnkd.in/p/gvQibsqz", true],
    // What an lnkd.in link resolves to (M3): still no id the sync reads.
    ["linkedin", "https://www.linkedin.com/posts/sajadib_most-people-use-gemini-notebook-like-a-fancy-ugcPost-7501322096766177280-zfhU/", true],
    ["linkedin", "https://www.linkedin.com/posts/starter-story_foo-activity-7401234567890123456-AbCd/", false],
    ["linkedin", "https://www.linkedin.com/feed/update/urn:li:activity:7498772521643753472", false],
    ["linkedin", "https://www.linkedin.com/posts/acme_slug-activity-7498772521643753472-abcd", false],
    ["facebook_post", "https://www.facebook.com/starterstoryofficial/posts/pfbid012A681A2V7An", true],
    ["facebook_post", "https://www.facebook.com/reel/1088828777165454/", true],
    ["facebook_post", "https://www.facebook.com/photo?fbid=122150307453213534&set=pcb.1", true],
    ["facebook_post", "https://www.facebook.com/share/p/1AbCdEf/", true],
    ["facebook_post", "https://www.facebook.com/starterstoryofficial/posts/122150307453213534", false],
    ["tiktok", "https://www.tiktok.com/@h/photo/123", false],
    ["linkedin", null, false],
  ])("%s %s → %s", (postType, url, expected) => {
    expect(isUnreadablePastedLink(postType, url)).toBe(expected);
  });
});

describe("pairSyncTwins", () => {
  const share = "https://www.linkedin.com/feed/update/urn:li:share:1";

  // The backlog M1 left behind: a pasted share link at 14:00 and the row the
  // sync made for the same post at 14:01, both still live.
  it("pairs a sync-made row with the pasted row it doubles", () => {
    const pairs = pairSyncTwins(
      "linkedin",
      [{ id: "sync-1", publishedAt: at("14:01") }],
      [{ id: "pasted-1", publishedAt: at("14:00"), publishedLink: share }]
    );
    expect(pairs.get("sync-1")).toBe("pasted-1");
  });

  // A pasted row whose link the sync reads was matched by id; a sync row next
  // to it is someone else's post published the same minutes.
  it("leaves a pasted row alone when the sync can read its link", () => {
    const pairs = pairSyncTwins(
      "linkedin",
      [{ id: "sync-1", publishedAt: at("14:01") }],
      [
        {
          id: "pasted-1",
          publishedAt: at("14:00"),
          publishedLink: "https://www.linkedin.com/feed/update/urn:li:activity:9",
        },
      ]
    );
    expect(pairs.size).toBe(0);
  });

  it("refuses when two sync rows sit next to one pasted row", () => {
    const pairs = pairSyncTwins(
      "linkedin",
      [
        { id: "sync-1", publishedAt: at("14:01") },
        { id: "sync-2", publishedAt: at("14:06") },
      ],
      [{ id: "pasted-1", publishedAt: at("14:00"), publishedLink: share }]
    );
    expect(pairs.size).toBe(0);
  });

  // A readable pasted row still counts as a rival: the sync row might be its post.
  it("refuses when a readable pasted row is also near the sync row", () => {
    const pairs = pairSyncTwins(
      "linkedin",
      [{ id: "sync-1", publishedAt: at("14:01") }],
      [
        { id: "pasted-1", publishedAt: at("14:00"), publishedLink: share },
        {
          id: "pasted-2",
          publishedAt: at("14:03"),
          publishedLink: "https://www.linkedin.com/feed/update/urn:li:activity:9",
        },
      ]
    );
    expect(pairs.size).toBe(0);
  });
});
