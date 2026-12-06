import { describe, it, expect } from "vitest";
import { nextRowSkipMark, type SkipRow } from "./next-row-skip";

const rows: SkipRow[] = [
  { id: "a-ig", title: "How I hit $10k", postType: "instagram_post" },
  { id: "a-tt", title: "How I hit $10k", postType: "tiktok" },
  { id: "b-tt", title: "Pricing lessons", postType: "tiktok" },
  { id: "c-x", title: "Cold email", postType: "x_post" },
];
const next = new Set(["a-tt"]);

describe("nextRowSkipMark", () => {
  it("says nothing when no row is marked Next, or Next itself was opened", () => {
    expect(nextRowSkipMark(rows[0], rows, undefined)).toBeNull();
    expect(nextRowSkipMark(rows[0], rows, new Set())).toBeNull();
    expect(nextRowSkipMark(rows[1], rows, next)).toBeNull();
    // Marked row not in this list (another group / filtered out).
    expect(nextRowSkipMark(rows[0], rows, new Set(["gone"]))).toBeNull();
  });

  it("a sibling of Next (same title) is same-post, even on another platform", () => {
    expect(nextRowSkipMark(rows[0], rows, next)).toBe("production:next-row:skipped:same-post");
  });

  it("another post on Next's platform is same-type", () => {
    expect(nextRowSkipMark(rows[2], rows, next)).toBe("production:next-row:skipped:same-type");
  });

  it("anything else is other; blank titles never count as the same post", () => {
    expect(nextRowSkipMark(rows[3], rows, next)).toBe("production:next-row:skipped:other");
    const blank: SkipRow[] = [
      { id: "n", title: "", postType: "tiktok" },
      { id: "o", title: "", postType: "x_post" },
    ];
    expect(nextRowSkipMark(blank[1], blank, new Set(["n"]))).toBe("production:next-row:skipped:other");
  });
});
