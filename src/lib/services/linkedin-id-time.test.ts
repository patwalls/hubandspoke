import { describe, expect, it } from "vitest";
import {
  linkedInIdTimeMs,
  linkedInIdTimesDisagree,
  linkedInPastedPostId,
  pairByLinkedInIdTime,
} from "./linkedin-id-time";

// Real prod pairs, 2026-11-30 (each confirmed the same post by reading both).
const RYAN_SHARE = "7532892564602134528"; // pasted urn:li:share
const RYAN_ACTIVITY = "7532892567349272576"; // sync's activity, 655 ms later
const NICOLE_UGC = "7521988686968827904";
const NICOLE_ACTIVITY = "7521988687853748224"; // 211 ms later

const shareLink = (id: string) => `https://www.linkedin.com/feed/update/urn:li:share:${id}/`;
const ugcLink = (id: string) => `https://www.linkedin.com/feed/update/urn:li:ugcPost:${id}`;

/** An id made `ms` after `id`. */
const after = (id: string, ms: number) => (((BigInt(id) >> BigInt(22)) + BigInt(ms)) << BigInt(22)).toString();

describe("linkedInIdTimeMs", () => {
  it("reads the millisecond from the top bits", () => {
    expect(linkedInIdTimeMs(RYAN_ACTIVITY)! - linkedInIdTimeMs(RYAN_SHARE)!).toBe(655);
    // 2026-11-29, when the post went out.
    expect(new Date(linkedInIdTimeMs(RYAN_ACTIVITY)!).toISOString().slice(0, 10)).toBe("2026-11-29");
  });

  it.each([null, "", "abc", "12345", "urn:li:activity:7532892567349272576"])(
    "%s isn't an id",
    (id) => expect(linkedInIdTimeMs(id)).toBeNull()
  );
});

describe("linkedInPastedPostId", () => {
  it.each([
    [shareLink(RYAN_SHARE), RYAN_SHARE],
    [ugcLink(NICOLE_UGC), NICOLE_UGC],
    ["https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7532892564602134528/", RYAN_SHARE],
    [
      "https://www.linkedin.com/posts/sajadib_most-people-use-gemini-notebook-like-a-fancy-ugcPost-7501322096766177280-zfhU/",
      "7501322096766177280",
    ],
    ["https://www.linkedin.com/feed/update/urn:li:activity:7532892567349272576/", null],
    ["https://www.linkedin.com/posts/acme_slug-activity-7498772521643753472-abcd", null],
    ["https://lnkd.in/p/gFMzWTm8", null],
    [null, null],
  ])("%s → %s", (url, expected) => expect(linkedInPastedPostId(url)).toBe(expected));
});

describe("pairByLinkedInIdTime", () => {
  it("pairs each post with the pasted row made a moment before it", () => {
    const pairs = pairByLinkedInIdTime(
      [
        { key: RYAN_ACTIVITY, linkedInId: RYAN_ACTIVITY },
        { key: NICOLE_ACTIVITY, linkedInId: NICOLE_ACTIVITY },
      ],
      [
        { id: "row-ryan", publishedLink: shareLink(RYAN_SHARE) },
        { id: "row-nicole", publishedLink: ugcLink(NICOLE_UGC) },
      ]
    );
    expect(Object.fromEntries(pairs)).toEqual({
      [RYAN_ACTIVITY]: "row-ryan",
      [NICOLE_ACTIVITY]: "row-nicole",
    });
  });

  // The shape M2 skipped: two posts published minutes apart, so publish time
  // can't tell them apart. Their ids are minutes apart too, and each twin is
  // under a second from its own.
  it("tells apart two posts published minutes apart", () => {
    const second = after(RYAN_SHARE, 6 * 60_000);
    const pairs = pairByLinkedInIdTime(
      [
        { key: "a", linkedInId: after(RYAN_SHARE, 400) },
        { key: "b", linkedInId: after(second, 300) },
      ],
      [
        { id: "row-1", publishedLink: shareLink(RYAN_SHARE) },
        { id: "row-2", publishedLink: ugcLink(second) },
      ]
    );
    expect(Object.fromEntries(pairs)).toEqual({ a: "row-1", b: "row-2" });
  });

  it("an 11 s gap still pairs (the widest real twin)", () => {
    const pairs = pairByLinkedInIdTime(
      [{ key: "a", linkedInId: after(RYAN_SHARE, 11_423) }],
      [{ id: "row", publishedLink: shareLink(RYAN_SHARE) }]
    );
    expect(pairs.get("a")).toBe("row");
  });

  // Prod: a separate post on the same founder's story, 24 min apart.
  it("never pairs posts more than a minute apart", () => {
    const pairs = pairByLinkedInIdTime(
      [{ key: "a", linkedInId: after(RYAN_SHARE, 61_000) }],
      [{ id: "row", publishedLink: shareLink(RYAN_SHARE) }]
    );
    expect(pairs.size).toBe(0);
  });

  it("leaves both alone when two posts are within a minute of one row", () => {
    const pairs = pairByLinkedInIdTime(
      [
        { key: "a", linkedInId: after(RYAN_SHARE, 300) },
        { key: "b", linkedInId: after(RYAN_SHARE, 20_000) },
      ],
      [{ id: "row", publishedLink: shareLink(RYAN_SHARE) }]
    );
    expect(pairs.size).toBe(0);
  });

  it("leaves both alone when two rows are within a minute of one post", () => {
    const pairs = pairByLinkedInIdTime(
      [{ key: "a", linkedInId: after(RYAN_SHARE, 300) }],
      [
        { id: "row-1", publishedLink: shareLink(RYAN_SHARE) },
        { id: "row-2", publishedLink: ugcLink(after(RYAN_SHARE, 10_000)) },
      ]
    );
    expect(pairs.size).toBe(0);
  });

  it("ignores rows whose link names no share/ugcPost id", () => {
    const pairs = pairByLinkedInIdTime(
      [{ key: "a", linkedInId: RYAN_ACTIVITY }],
      [
        { id: "row-1", publishedLink: "https://lnkd.in/p/gFMzWTm8" },
        { id: "row-2", publishedLink: null },
      ]
    );
    expect(pairs.size).toBe(0);
  });
});

describe("linkedInIdTimesDisagree", () => {
  it("disagrees when both ids are readable and over a minute apart", () => {
    expect(linkedInIdTimesDisagree(after(RYAN_SHARE, 6 * 60_000), shareLink(RYAN_SHARE))).toBe(true);
  });
  it("agrees for a real twin", () => {
    expect(linkedInIdTimesDisagree(RYAN_ACTIVITY, shareLink(RYAN_SHARE))).toBe(false);
  });
  it("has no say when the pasted link names no id", () => {
    expect(linkedInIdTimesDisagree(RYAN_ACTIVITY, "https://lnkd.in/p/gFMzWTm8")).toBe(false);
  });
});
