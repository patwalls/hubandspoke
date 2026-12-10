import { describe, it, expect } from "vitest";
import { clipText, wellFormed } from "./clip";

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("clipText", () => {
  it("never leaves half an emoji or bold letter, at any cut", () => {
    const s = "𝐖𝐡𝐚𝐭 if 😀 then 𝐂𝐥𝐚𝐮𝐝𝐞";
    for (let max = 1; max < 25; max++) expect(clipText(s, max)).not.toMatch(LONE);
    expect(clipText(s, 4)).toBe("𝐖𝐡𝐚𝐭…");
    expect(clipText("short", 10)).toBe("short");
  });

  it("drops a lone surrogate already in the text", () => {
    expect(wellFormed("cut \uD835")).toBe("cut ");
    expect(wellFormed("ok 😀")).toBe("ok 😀");
  });
});
