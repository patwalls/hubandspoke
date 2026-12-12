import { describe, it, expect } from "vitest";
import { clipEditDocSchema, createDefaultDoc } from "./doc";
import { compileRenderPlan } from "./plan";
import { addRemoval } from "./removals";
import { coverAt, coverFrameArgs, coverOutputSec } from "./cover";

const baseDoc = () => createDefaultDoc({ startSec: 100, endSec: 110, hook: "Hook" });

describe("clip cover frame", () => {
  it("no cover picked → no cover file", () => {
    const doc = baseDoc();
    expect(coverOutputSec(doc, compileRenderPlan(doc, []))).toBeNull();
  });

  it("docs saved before covers existed still parse", () => {
    const { cover: _drop, ...old } = { ...baseDoc(), cover: undefined };
    expect(clipEditDocSchema.safeParse(old).success).toBe(true);
  });

  it("the picked frame plays at the same place in the cut it was picked from", () => {
    const doc = baseDoc();
    doc.cover = coverAt(compileRenderPlan(doc, []), 2);
    expect(doc.cover).toEqual({ sectionId: "body", sourceSec: 102 });
    expect(coverOutputSec(doc, compileRenderPlan(doc, []))).toBeCloseTo(2);
  });

  it("follows its moment when an earlier part of the clip is trimmed", () => {
    const doc = baseDoc();
    doc.cover = { sectionId: "body", sourceSec: 106 };
    doc.sections[0] = addRemoval(doc.sections[0], { startSec: 101, endSec: 103 }, "manual");
    expect(coverOutputSec(doc, compileRenderPlan(doc, []))).toBeCloseTo(4);
  });

  it("a cover whose scene was deleted still yields the first frame, never past the end", () => {
    const doc = baseDoc();
    doc.cover = { sectionId: "gone", sourceSec: 50 };
    expect(coverOutputSec(doc, compileRenderPlan(doc, []))).toBe(0);
    doc.cover = { sectionId: "body", sourceSec: 110 };
    const out = coverOutputSec(doc, compileRenderPlan(doc, []))!;
    expect(out).toBeLessThan(10);
  });

  it("asks ffmpeg for exactly one frame at that time", () => {
    expect(coverFrameArgs("in.mp4", 2, "cover.jpg")).toEqual(["-y", "-ss", "2.000", "-i", "in.mp4", "-frames:v", "1", "-q:v", "2", "cover.jpg"]);
  });
});
