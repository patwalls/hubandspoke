import { describe, it, expect } from "vitest";
import { viewsProvenance } from "./views-provenance";

describe("viewsProvenance", () => {
  it("Sprout wins over everything, even a stale estimated flag", () => {
    expect(viewsProvenance({ postType: "facebook_post", viewsEstimated: true, viewsSource: "sprout" }).kind).toBe("sprout");
  });

  it("names the multiplier on estimates", () => {
    expect(viewsProvenance({ postType: "facebook_post", viewsEstimated: true })).toEqual({
      kind: "estimated",
      label: "Estimated views: likes × 165",
    });
  });

  it("calls real SC counts public, and gives non-social posts no hover", () => {
    expect(viewsProvenance({ postType: "tiktok", viewsEstimated: false })).toEqual({
      kind: "public",
      label: "Public view count (via Scrape Creators)",
    });
    expect(viewsProvenance({ postType: "newsletter", viewsEstimated: false }).label).toBeNull();
  });
});
