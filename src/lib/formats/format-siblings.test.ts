import { describe, expect, it } from "vitest";
import { formatNameKey, matchSiblings, rankSiblings } from "./format-siblings";

const f = (id: string, name: string, brand: string, copiedFromFormatId: string | null = null) => ({
  id,
  name,
  brand,
  copiedFromFormatId,
});

describe("formatNameKey", () => {
  it("treats w/ and with, case and punctuation as the same name", () => {
    expect(formatNameKey("Repackage Section w/ Hook")).toBe(formatNameKey("Repackage Section With Hook"));
    expect(formatNameKey("Full Video On X!")).toBe(formatNameKey("Full Video on X"));
    expect(formatNameKey("Full Story Slideshow (IG)")).toBe("full story slideshow ig");
  });

  it("keeps genuinely different names apart", () => {
    expect(formatNameKey("X Quotables")).not.toBe(formatNameKey("X Quotable Threads"));
  });
});

describe("matchSiblings", () => {
  const target = f("t", "X Quotables", "matg", "src");

  it("finds the same name in other brands, never in the same brand", () => {
    const got = matchSiblings(target, [
      f("a", "x quotables", "starter-story"),
      f("b", "X Quotables", "matg"),
      f("c", "Tech Stack Slideshow", "starter-story"),
    ]);
    expect(got.map((g) => g.id)).toEqual(["a"]);
  });

  it("follows the copy link both ways even after a rename", () => {
    const got = matchSiblings(target, [
      f("src", "Quotes on X", "starter-story"),
      f("copy", "Quote cards", "skill-leap", "t"),
      f("other", "Quote cards", "futurepedia"),
    ]);
    expect(got.map((g) => g.id).sort()).toEqual(["copy", "src"]);
  });

  it("an unnamed format matches nothing by name", () => {
    expect(matchSiblings(f("t", "  ", "matg"), [f("a", "", "starter-story")])).toEqual([]);
  });
});

describe("rankSiblings", () => {
  it("puts the most-posted version first", () => {
    const row = (brandLabel: string, posts: number, avgViews: number) => ({
      id: brandLabel,
      name: "X",
      brand: brandLabel,
      brandLabel,
      posts,
      avgViews,
    });
    expect(rankSiblings([row("A", 3, 9000), row("B", 500, 100), row("C", 0, 0)]).map((r) => r.brandLabel)).toEqual([
      "B",
      "A",
      "C",
    ]);
  });
});
