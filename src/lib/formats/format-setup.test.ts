import { describe, it, expect } from "vitest";
import { formatSetupChips, skillPreview } from "./format-setup";

const keys = (f: Parameters<typeof formatSetupChips>[0]) => formatSetupChips(f).map((c) => c.key);

describe("formatSetupChips", () => {
  it("names a missing Skill, and only that gap", () => {
    expect(keys({ instructions: null })).toEqual(["no-skill"]);
    // Whitespace-only Skill text is no Skill.
    const chips = formatSetupChips({ instructions: "  \n " });
    expect(chips).toEqual([expect.objectContaining({ key: "no-skill", missing: true })]);
  });

  it("lists what is set, in a fixed order", () => {
    expect(
      keys({
        instructions: "Hook in 3s",
        isClippableFormat: true,
        designTemplate: { pages: [] },
        newsletterTemplate: { sections: [] },
        descriptLayoutPackId: "pack-1",
      })
    ).toEqual(["skill", "clips", "design", "newsletter", "layout-pack"]);
  });

  it("says whether a clippable format has its clip look", () => {
    expect(formatSetupChips({ instructions: "x", isClippableFormat: true, clipTemplate: { v: 1 } })[1].label).toBe("Clips · look");
    expect(formatSetupChips({ instructions: "x", isClippableFormat: true })[1].label).toBe("Clips");
  });

  it("ignores a clip look on a format clip ideas don't target", () => {
    expect(keys({ instructions: "x", clipTemplate: { v: 1 } })).toEqual(["skill"]);
  });
});

describe("skillPreview", () => {
  it("is null for no Skill, so the chip shows no hover", () => {
    expect(skillPreview(null)).toBeNull();
    expect(skillPreview("   \n\n ")).toBeNull();
  });

  it("keeps a short Skill whole, with blank lines folded to one break", () => {
    expect(skillPreview("Open on the number.\n\n\n  Then   the story.")).toBe("Open on the number.\nThen the story.");
  });

  it("cuts a long Skill at a word and marks the cut", () => {
    const out = skillPreview("alpha beta gamma delta epsilon", 14)!;
    expect(out).toBe("alpha beta…");
    expect(out.length).toBeLessThanOrEqual(15);
  });

  it("cuts mid-word only when there is no space near the end", () => {
    expect(skillPreview("abcdefghijklmnopqrstuvwxyz", 10)).toBe("abcdefghij…");
  });
});
