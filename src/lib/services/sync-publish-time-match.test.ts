import { describe, it, expect } from "vitest";
import { pairByPublishTime } from "./sync-publish-time-match";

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
