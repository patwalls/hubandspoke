import { describe, it, expect } from "vitest";
import { copiedSetup, copyBringsLine, copyTargetBrands, type CopySource } from "./format-copy";

const none: CopySource = {
  clipTemplate: null,
  designTemplate: null,
  newsletterTemplate: null,
  clipAspectRatio: null,
  viewThreshold: null,
};
const now = new Date("2026-12-08T06:00:00Z");

describe("copiedSetup", () => {
  it("brings nothing when the source has nothing beyond its Skill", () => {
    expect(copiedSetup(none, {}, now)).toEqual({});
  });

  it("brings the clip look with its own shape, stamped now", () => {
    const look = { aspect: "16:9" } as unknown as CopySource["clipTemplate"];
    const out = copiedSetup({ ...none, clipTemplate: look, clipAspectRatio: "16:9" }, {}, now);
    expect(out.clipTemplate).toBe(look);
    expect(out.clipAspectRatio).toBe("16:9");
    expect(out.clipTemplateUpdatedAt).toBe(now);
  });

  it("leaves the aspect to the kind when no look comes along", () => {
    expect(copiedSetup({ ...none, clipAspectRatio: "16:9" }, {}, now).clipAspectRatio).toBeUndefined();
  });

  it("brings the design template and newsletter sections", () => {
    const design = { pages: [] } as unknown as CopySource["designTemplate"];
    const nl = { sections: [] } as unknown as CopySource["newsletterTemplate"];
    const out = copiedSetup({ ...none, designTemplate: design, newsletterTemplate: nl }, {}, now);
    expect(out.designTemplate).toBe(design);
    expect(out.designTemplateUpdatedAt).toBe(now);
    expect(out.newsletterTemplate).toBe(nl);
  });

  it("takes the view threshold only when the person didn't set one", () => {
    const src = { ...none, viewThreshold: 5000 };
    expect(copiedSetup(src, {}, now).viewThreshold).toBe(5000);
    expect(copiedSetup(src, { viewThreshold: null }, now).viewThreshold).toBe(5000);
    expect(copiedSetup(src, { viewThreshold: 800 }, now).viewThreshold).toBeUndefined();
  });
});

describe("copyBringsLine", () => {
  it("says nothing when there's nothing to copy", () => {
    expect(copyBringsLine({ instructions: "  " })).toBeNull();
  });
  it("lists one thing plainly", () => {
    expect(copyBringsLine({ instructions: "Do X" })).toBe("Copies its Skill.");
  });
  it("joins several with commas and 'and'", () => {
    expect(
      copyBringsLine({ instructions: "Do X", hasClipLook: true, viewThreshold: 1000 }),
    ).toBe("Copies its Skill, clip look and view threshold.");
  });
});

describe("copyTargetBrands", () => {
  const all = [
    { slug: "starter-story", label: "Starter Story" },
    { slug: "mfm", label: "MFM" },
    { slug: "new-brand", label: "New" },
    { slug: "old", label: "Old", disabled: true },
  ];

  it("offers every other enabled brand to someone who edits all brands", () => {
    expect(copyTargetBrands(all, "starter-story", "all").map((b) => b.slug)).toEqual(["mfm", "new-brand"]);
  });

  it("offers only the brands the person can edit (a creator reading another brand's format)", () => {
    expect(copyTargetBrands(all, "starter-story", ["new-brand"]).map((b) => b.slug)).toEqual(["new-brand"]);
  });

  it("never offers the format's own brand or a disabled one", () => {
    expect(copyTargetBrands(all, "mfm", ["mfm", "old"])).toEqual([]);
  });
});
