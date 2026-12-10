import { describe, expect, it } from "vitest";
import { unformattedContentHref, unformattedLine } from "./unformatted";
import { NO_FORMAT, parseMultiFilter, splitFormatFilter } from "@/lib/multi-filter";

describe("unformattedLine", () => {
  it("says nothing for a brand with no formats yet (every post would count)", () => {
    expect(unformattedLine({ count: 360, formatCount: 0 })).toBeNull();
  });
  it("says nothing when every post has a format", () => {
    expect(unformattedLine({ count: 0, formatCount: 4 })).toBeNull();
  });
  it("counts posts, singular and plural", () => {
    expect(unformattedLine({ count: 1, formatCount: 4 })).toBe("1 post from the last 90 days has no format");
    expect(unformattedLine({ count: 1281, formatCount: 4 })).toBe("1,281 posts from the last 90 days have no format");
  });
});

describe("unformattedContentHref", () => {
  it("opens the Content list on the No format filter, which reads back as that one option", () => {
    const href = unformattedContentHref("hubspot-academy");
    expect(href.startsWith("/hubspot-academy/content?")).toBe(true);
    const value = new URLSearchParams(href.split("?")[1]).get("format");
    expect(parseMultiFilter(value)).toEqual({ mode: "include", items: [NO_FORMAT] });
  });
});

describe("splitFormatFilter", () => {
  // Before: the Format filter matched names with a plain IN, so the
  // dashboard's "(No Format)" row could never be filtered to — it matched
  // the literal text and found nothing.
  it("pulls the No format option out of the names so it can mean NULL", () => {
    expect(splitFormatFilter({ mode: "include", items: ["Breakdown", NO_FORMAT] })).toEqual({
      names: ["Breakdown"],
      none: true,
    });
    expect(splitFormatFilter({ mode: "exclude", items: [NO_FORMAT] })).toEqual({ names: [], none: true });
    expect(splitFormatFilter({ mode: "include", items: ["Breakdown"] })).toEqual({ names: ["Breakdown"], none: false });
  });
});
