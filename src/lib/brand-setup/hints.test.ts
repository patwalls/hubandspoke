import { describe, it, expect } from "vitest";
import { brandSetupHints } from "./hints";

describe("brandSetupHints", () => {
  it("shows the count when a section has something, 'none yet' when it is empty", () => {
    const h = brandSetupHints({ accounts: 4, crossPostRules: 0, brandAssets: 0, formats: 3 });
    expect(h.accounts).toEqual({ text: "4", empty: false });
    expect(h["cross-posting"]).toEqual({ text: "none yet", empty: true });
    expect(h["brand-assets"].empty).toBe(true);
    expect(h.formats.text).toBe("3");
  });
});
