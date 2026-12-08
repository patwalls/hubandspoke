import { describe, expect, it } from "vitest";
import { copySnapshot, copyStatus, partHash, pullUpdate, type PartSource } from "./format-copy-source";

const empty: PartSource = {
  instructions: null,
  clipTemplate: null,
  clipAspectRatio: null,
  designTemplate: null,
  newsletterTemplate: null,
};

// Shapes as they are stored: a look and a design are jsonb objects.
const look = { v: 1, captions: { font: "Inter", size: 48 }, hook: { color: "#fff" } } as unknown as PartSource["clipTemplate"];
const design = { v: 1, width: 1080, elements: [{ id: "a", slot: "title" }] } as unknown as PartSource["designTemplate"];

const source: PartSource = { ...empty, instructions: "Pull the best quote.", clipTemplate: look, clipAspectRatio: "9:16", designTemplate: design };

function changedParts(copy: PartSource, src: PartSource, synced = copySnapshot(source)) {
  return copyStatus(copy, src, synced).filter((p) => p.sourceChanged).map((p) => p.part);
}

describe("format copy source (M3)", () => {
  it("a fresh copy has nothing to pull", () => {
    expect(changedParts({ ...source }, source)).toEqual([]);
  });

  it("ignores jsonb key order: Postgres hands objects back with keys reordered", () => {
    const reordered = { hook: { color: "#fff" }, captions: { size: 48, font: "Inter" }, v: 1 } as unknown as PartSource["clipTemplate"];
    expect(partHash({ ...source, clipTemplate: reordered }, "look")).toBe(partHash(source, "look"));
    expect(changedParts({ ...source }, { ...source, clipTemplate: reordered })).toEqual([]);
  });

  it("offers the parts the source changed since the copy, and only those", () => {
    const later = { ...source, instructions: "Pull the best quote. Keep it under 20 words." };
    expect(changedParts({ ...source }, later)).toEqual(["skill"]);
  });

  it("offers a part the source added after the copy", () => {
    const srcThen = { ...source, designTemplate: null };
    const status = copyStatus({ ...srcThen }, source, copySnapshot(srcThen));
    expect(status.find((p) => p.part === "design")).toMatchObject({ sourceChanged: true, localChanged: false });
  });

  it("an aspect change at the source counts as a look change", () => {
    expect(changedParts({ ...source }, { ...source, clipAspectRatio: "16:9" })).toEqual(["look"]);
  });

  it("flags a copy that changed the same part itself (a pull would replace it)", () => {
    const later = { ...source, instructions: "New source Skill" };
    const copy = { ...source, instructions: "This brand's own Skill" };
    expect(copyStatus(copy, later, copySnapshot(source)).find((p) => p.part === "skill")).toMatchObject({
      sourceChanged: true,
      localChanged: true,
    });
  });

  it("does not offer a change the copy already has by hand", () => {
    const later = { ...source, instructions: "Same edit on both" };
    expect(changedParts({ ...source, instructions: "Same edit on both" }, later)).toEqual([]);
  });

  it("a source that dropped a part offers nothing for it", () => {
    expect(changedParts({ ...source }, { ...source, clipTemplate: null })).toEqual([]);
  });

  it("pull writes the source's part and records it, so it stops being offered", () => {
    const later = { ...source, instructions: "v2", designTemplate: { ...design, width: 1200 } as PartSource["designTemplate"] };
    const synced = copySnapshot(source);
    const now = new Date("2026-12-08T12:00:00Z");
    const update = pullUpdate(later, synced, ["skill"], "pull", now);
    expect(update.instructions).toBe("v2");
    expect(update.designTemplate).toBeUndefined();
    const copyAfter = { ...source, ...update };
    expect(changedParts(copyAfter, later, update.copiedParts!)).toEqual(["design"]);
  });

  it("pulling a look brings its aspect and stamps the look's save time", () => {
    const later = { ...source, clipAspectRatio: "16:9" };
    const now = new Date("2026-12-08T12:00:00Z");
    const update = pullUpdate(later, copySnapshot(source), ["look"], "pull", now);
    expect(update).toMatchObject({ clipTemplate: look, clipAspectRatio: "16:9", clipTemplateUpdatedAt: now });
  });

  it("keep mine leaves the copy's part alone and stops offering that change", () => {
    const later = { ...source, instructions: "v2" };
    const copy = { ...source, instructions: "ours" };
    const update = pullUpdate(later, copySnapshot(source), ["skill"], "keep");
    expect(update.instructions).toBeUndefined();
    expect(changedParts(copy, later, update.copiedParts!)).toEqual([]);
    // …but a further source change is offered again.
    expect(changedParts(copy, { ...later, instructions: "v3" }, update.copiedParts!)).toEqual(["skill"]);
  });

  it("a copy made before M3 (no snapshot) offers every part that differs", () => {
    expect(changedParts({ ...empty, instructions: "Pull the best quote." }, source, {})).toEqual(["look", "design"]);
  });
});
