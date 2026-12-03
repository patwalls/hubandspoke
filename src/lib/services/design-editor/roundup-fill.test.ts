import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
const { describeCatalog, notesWithSources, resolveSources } = await import("./roundup-fill");

const video = (n: number, over: Record<string, unknown> = {}) => ({
  ref: `v${n}`,
  productionItemId: `id-${n}`,
  title: `Video ${n}`,
  publishedAt: "2026-11-01",
  description: null,
  url: `https://youtu.be/${n}`,
  hasTranscript: true,
  ...over,
});

describe("roundup-fill", () => {
  it("resolveSources keeps catalog refs once each, in the model's order", () => {
    const videos = [video(1), video(2), video(3)];
    expect(resolveSources([" v3", "v1", "v9", "v3", 4], videos).map((v) => v.ref)).toEqual(["v3", "v1"]);
    expect(resolveSources("v1", videos)).toEqual([]);
  });

  it("notesWithSources lists the videos by row after the model's notes", () => {
    const notes = notesWithSources("Row 11 left empty.", [video(1), video(2, { url: null })]);
    expect(notes).toBe("Row 11 left empty.\n\nVideos used, by row:\n1. Video 1 — https://youtu.be/1\n2. Video 2");
    expect(notesWithSources(undefined, [])).toBeUndefined();
  });

  it("describeCatalog flags videos without a transcript and keeps one line each", () => {
    const text = describeCatalog([video(1, { description: "Misha built a\\npeptide tracker" }), video(2, { hasTranscript: false })]);
    const lines = text.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("NO TRANSCRIPT");
  });
});
