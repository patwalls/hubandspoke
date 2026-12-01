import { describe, expect, it } from "vitest";
import { foldedFor, setFolded, showFolded } from "./folded-groups";

describe("folded status groups", () => {
  it("nothing is folded until someone folds it, and junk storage reads as nothing", () => {
    expect(foldedFor(null, "starter-story").size).toBe(0);
    expect(foldedFor("not json", "starter-story").size).toBe(0);
    expect(foldedFor("[1,2]", "starter-story").size).toBe(0);
    expect(foldedFor('{"starter-story":"Assigned"}', "starter-story").size).toBe(0);
  });

  it("folds per brand: folding Assigned on one brand leaves the others open", () => {
    const raw = setFolded(null, "starter-story", "Assigned", true);
    expect([...foldedFor(raw, "starter-story")]).toEqual(["Assigned"]);
    expect(foldedFor(raw, "futurepedia").size).toBe(0);
  });

  it("unfolding removes the group and drops a brand with nothing folded", () => {
    let raw = setFolded(null, "starter-story", "Assigned", true);
    raw = setFolded(raw, "starter-story", "Review", true);
    raw = setFolded(raw, "starter-story", "Assigned", false);
    expect([...foldedFor(raw, "starter-story")]).toEqual(["Review"]);
    raw = setFolded(raw, "starter-story", "Review", false);
    expect(JSON.parse(raw)).toEqual({});
  });

  it("folding twice keeps one entry", () => {
    let raw = setFolded(null, "b", "Assigned", true);
    raw = setFolded(raw, "b", "Assigned", true);
    expect(JSON.parse(raw)).toEqual({ b: ["Assigned"] });
  });

  it("a folded group holding a Next row shows itself, so the hand-off isn't hidden", () => {
    const folded = new Set(["Ready To Publish"]);
    expect(showFolded(folded, "Ready To Publish", ["a", "b"], new Set())).toBe(true);
    expect(showFolded(folded, "Ready To Publish", ["a", "b"], new Set(["b"]))).toBe(false);
    expect(showFolded(folded, "Review", ["a"], undefined)).toBe(false);
  });
});
