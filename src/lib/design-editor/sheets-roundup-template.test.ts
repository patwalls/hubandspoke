import { describe, it, expect } from "vitest";
import { parseDesignDoc } from "./doc";
import { buildSheetsRoundupTemplate, SHEETS_ROUNDUP_ROWS } from "./sheets-roundup-template";
import { fillTemplate, listSlots } from "./template-fill";

const ctx = { photo: null, source: null, channel: { name: "", subscribers: "" } };

describe("sheets-roundup template", () => {
  it("is a valid document within the page's 100-element budget", () => {
    const doc = buildSheetsRoundupTemplate();
    expect(parseDesignDoc(doc).ok).toBe(true);
    expect(doc.pages[0].elements.length).toBeLessThanOrEqual(100);
  });

  it("asks for the file name, three headers and three cells per row", () => {
    const slots = listSlots(buildSheetsRoundupTemplate());
    expect(slots.every((s) => s.kind === "text")).toBe(true);
    expect(slots).toHaveLength(1 + 3 + 3 * SHEETS_ROUNDUP_ROWS);
  });

  it("a roundup with fewer businesses keeps the page and drops only the empty rows", () => {
    const template = buildSheetsRoundupTemplate();
    const slots = listSlots(template);
    const row1 = slots.filter((s) => s.name.startsWith("Row 1 "));
    const values = [slots[0], ...row1].map((s) => ({ key: s.key, text: `v-${s.name}` }));
    const doc = fillTemplate(template, { caption: "", values }, ctx);
    expect(doc.pages).toHaveLength(1);
    const texts = doc.pages[0].elements.flatMap((e) => (e.type === "text" && e.slot?.kind === "ai" ? [e.name] : []));
    expect(texts).toEqual(["File name", "Row 1 business", "Row 1 what it does", "Row 1 MRR"]);
  });
});
