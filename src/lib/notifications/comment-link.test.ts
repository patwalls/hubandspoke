import { describe, expect, it } from "vitest";
import { commentHash, commentIdFromHash, postPath } from "./comment-link";

const POST = "5b1f7a52-6a3e-4c1e-9b0a-2f6f3d1c9e11";
const COMMENT = "0c9d8e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5";

describe("postPath", () => {
  it("points a comment or mention notification at its comment", () => {
    expect(postPath("starter-story", POST, COMMENT)).toBe(
      `/starter-story/content/${POST}#comment-${COMMENT}`,
    );
  });

  it("keeps assignments and wins (no comment) on the post itself", () => {
    expect(postPath("starter-story", POST, null)).toBe(`/starter-story/content/${POST}`);
    expect(postPath("starter-story", POST)).toBe(`/starter-story/content/${POST}`);
  });

  it("drops a comment id that is not a uuid instead of building a broken fragment", () => {
    expect(postPath("starter-story", POST, "not-an-id")).toBe(`/starter-story/content/${POST}`);
  });
});

describe("commentIdFromHash", () => {
  it("reads back what postPath wrote, with or without the #", () => {
    expect(commentIdFromHash(`#${commentHash(COMMENT)}`)).toBe(COMMENT);
    expect(commentIdFromHash(commentHash(COMMENT))).toBe(COMMENT);
  });

  it("ignores other fragments and junk", () => {
    expect(commentIdFromHash("")).toBeNull();
    expect(commentIdFromHash(null)).toBeNull();
    expect(commentIdFromHash("#activity")).toBeNull();
    expect(commentIdFromHash("#comment-")).toBeNull();
    expect(commentIdFromHash("#comment-<img src=x>")).toBeNull();
  });
});
