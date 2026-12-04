import { describe, it, expect } from "vitest";
import { formatSetupChips } from "./format-setup";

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
