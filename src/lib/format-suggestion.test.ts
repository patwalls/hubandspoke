import { describe, it, expect } from "vitest";
import { copyTitleKey, pickFormatSuggestion } from "./format-suggestion";

const BRAND = ["Business Breakdown", "Google Sheets UI", "Talking Head"];

describe("pickFormatSuggestion", () => {
  it("offers the format a same-title copy already has", () => {
    expect(
      pickFormatSuggestion({
        copyFormats: [null, "Google Sheets UI"],
        recentAccountFormats: ["Talking Head", "Talking Head", "Talking Head"],
        brandFormatNames: BRAND,
      }),
    ).toEqual({ name: "Google Sheets UI", reason: "copy" });
  });

  it("offers the account's usual format when every recent formatted post agrees", () => {
    expect(
      pickFormatSuggestion({
        copyFormats: [],
        recentAccountFormats: ["Business Breakdown", "Business Breakdown", "Business Breakdown"],
        brandFormatNames: BRAND,
      }),
    ).toEqual({ name: "Business Breakdown", reason: "usual" });
  });

  it("offers nothing when the account's recent formats disagree", () => {
    expect(
      pickFormatSuggestion({
        copyFormats: [],
        recentAccountFormats: ["Business Breakdown", "Talking Head", "Business Breakdown", "Business Breakdown"],
        brandFormatNames: BRAND,
      }),
    ).toBeNull();
  });

  it("needs at least three formatted posts before calling a format usual", () => {
    expect(
      pickFormatSuggestion({
        copyFormats: [],
        recentAccountFormats: ["Business Breakdown", null, "Business Breakdown"],
        brandFormatNames: BRAND,
      }),
    ).toBeNull();
  });

  it("never offers a format the brand no longer has", () => {
    expect(
      pickFormatSuggestion({
        copyFormats: ["Old Format"],
        recentAccountFormats: ["Old Format", "Old Format", "Old Format"],
        brandFormatNames: BRAND,
      }),
    ).toBeNull();
  });
});

describe("copyTitleKey", () => {
  it("matches titles that differ only in case and spacing", () => {
    expect(copyTitleKey("  We interviewed app founders  all year ")).toBe(
      copyTitleKey("we interviewed app founders all year"),
    );
  });

  it("refuses short generic titles", () => {
    expect(copyTitleKey("New video")).toBeNull();
    expect(copyTitleKey(null)).toBeNull();
  });
});
