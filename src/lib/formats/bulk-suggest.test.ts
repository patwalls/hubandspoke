import { describe, it, expect } from "vitest";
import {
  buildClassifyPrompt,
  formatsKey,
  groupSuggestions,
  oneLine,
  parseClassifyAnswer,
  skillGist,
  suggestionWhy,
  type SuggestionRow,
} from "./bulk-suggest";

describe("formatsKey", () => {
  it("ignores order and changes when a format is added or renamed", () => {
    expect(formatsKey(["B", "A"])).toBe(formatsKey(["A", "B"]));
    expect(formatsKey(["A", "B"])).not.toBe(formatsKey(["A", "B", "C"]));
    expect(formatsKey(["A", "B"])).not.toBe(formatsKey(["A", "Bee"]));
  });
});

describe("parseClassifyAnswer", () => {
  const formatNames = ["X Quotables", "Skill Leap Episode"];

  it("keeps in-range picks once each and maps names case-insensitively to the brand's spelling", () => {
    const got = parseClassifyAnswer(
      {
        picks: [
          { index: 0, format: "skill leap episode", why: "A full YouTube episode." },
          { index: 0, format: "X Quotables", why: "dup" },
          { index: 7, format: "X Quotables" },
          { index: -1, format: "X Quotables" },
          { index: "1", format: "X Quotables", why: "  A quote tweet with a clip " },
        ],
      },
      { postCount: 3, formatNames },
    );
    expect(got).toEqual([
      { index: 0, formatName: "Skill Leap Episode", why: "A full YouTube episode." },
      { index: 1, formatName: "X Quotables", why: "A quote tweet with a clip" },
    ]);
  });

  it("reads an unknown format or null as 'none fits', with no why", () => {
    const got = parseClassifyAnswer(
      {
        picks: [
          { index: 0, format: "Made Up Format", why: "looks like it" },
          { index: 1, format: null, why: "text post" },
        ],
      },
      { postCount: 2, formatNames },
    );
    expect(got).toEqual([
      { index: 0, formatName: null, why: null },
      { index: 1, formatName: null, why: null },
    ]);
  });

  it("returns nothing for a malformed answer (the posts stay unsorted)", () => {
    expect(parseClassifyAnswer(null, { postCount: 2, formatNames })).toEqual([]);
    expect(parseClassifyAnswer({ picks: "no" }, { postCount: 2, formatNames })).toEqual([]);
  });
});

describe("buildClassifyPrompt", () => {
  it("lists each format with its Skill and examples, then numbered posts with type and account", () => {
    const prompt = buildClassifyPrompt({
      formats: [
        {
          name: "Skill Leap Episode",
          skill: null,
          examples: [{ postType: "youtube_long", account: "SkillLeapAI", title: "Claude Just Became an Office Suite" }],
        },
        { name: "X Quotables", skill: "A tweet anchored to a 25-second clip.", examples: [] },
      ],
      posts: [
        { postType: "threads", account: "skillleapai", title: "My favorite line", caption: "My favorite line" },
        { postType: "youtube_long", account: "SkillLeapAI", title: "Gemini 4 is here", caption: "Full walkthrough of every feature" },
      ],
    });
    expect(prompt).toContain("### Skill Leap Episode\nSkill: (none written)");
    expect(prompt).toContain("- [YouTube video (full-length) @SkillLeapAI] Claude Just Became an Office Suite");
    expect(prompt).toContain("Posts already in this format: none yet");
    expect(prompt).toContain("0. [Threads post @skillleapai] My favorite line\n1.");
    expect(prompt).toContain("1. [YouTube video (full-length) @SkillLeapAI] Gemini 4 is here\n   Caption: Full walkthrough of every feature");
  });
});

describe("oneLine", () => {
  it("never splits a surrogate pair and folds Unicode bold letters to plain text", () => {
    // Real skill-leap LinkedIn caption: math-bold letters are 2 UTF-16 units
    // each, and a UTF-16 slice left a lone surrogate the API rejected as
    // invalid JSON — failing the whole batch.
    const bold = "\u{1D416}\u{1D421}\u{1D41A}\u{1D42D} \u{1D422}\u{1D41F}"; // 𝐖𝐡𝐚𝐭 𝐢𝐟
    expect(oneLine(bold, 3)).toBe("Wha…");
    const emoji = "a😀b😀c";
    for (let max = 1; max < 5; max++) {
      expect(() => JSON.parse(JSON.stringify(oneLine(emoji, max)))).not.toThrow();
      expect(oneLine(emoji, max)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
    // A lone surrogate already in the data (a caption cut upstream) is dropped.
    expect(oneLine("cut here \uD835", 50)).toBe("cut here");
  });
});

describe("skillGist", () => {
  it("reads from 'What this format is' when the Skill opens with tool steps", () => {
    const s = "Login to Descript: someone@x\nAsk for the pw\n\n## What this format is\nA vertical 30–60s clip.\n\n## Hook\n…";
    expect(skillGist(s)).toMatch(/^A vertical 30–60s clip\. ## Hook/);
    expect(skillGist("Plain brief.")).toBe("Plain brief.");
    expect(skillGist("  ")).toBeNull();
  });
});

describe("groupSuggestions", () => {
  const row = (id: string, formatName: string, publishedDate: string): SuggestionRow => ({
    id,
    title: id,
    postType: "x",
    publishedDate,
    formatName,
    reason: "ai",
    why: null,
  });

  it("puts the biggest format first and the newest post first in each", () => {
    const g = groupSuggestions([
      row("a", "Clip", "2026-12-01"),
      row("b", "Episode", "2026-12-02"),
      row("c", "Clip", "2026-12-05"),
    ]);
    expect(g.map((x) => x.formatName)).toEqual(["Clip", "Episode"]);
    expect(g[0].rows.map((r) => r.id)).toEqual(["c", "a"]);
  });

  it("says why per reason", () => {
    expect(suggestionWhy({ reason: "copy", why: null })).toMatch(/same post on another platform/);
    expect(suggestionWhy({ reason: "ai", why: "A full episode." })).toBe("A full episode.");
    expect(suggestionWhy({ reason: "ai", why: null })).toBe("AI read the post");
  });
});
