import { describe, it, expect } from "vitest";
import { dayPace, localMidnight, clampTzOffset, windowStart, SAME_DAYS } from "./pace";

const H = 60 * 60 * 1000;
const D = 24 * H;
const at = (iso: string) => Date.parse(iso);

describe("localMidnight", () => {
  it("is the person's midnight, not the server's UTC one", () => {
    // 02:00 UTC on Dec 3 is still Dec 2 (21:00) in New York (offset +300).
    expect(localMidnight(at("2026-12-03T02:00:00Z"), 300)).toBe(at("2026-12-02T05:00:00Z"));
    // …and already Dec 3 (05:00) in Moscow (offset -180).
    expect(localMidnight(at("2026-12-03T02:00:00Z"), -180)).toBe(at("2026-12-02T21:00:00Z"));
    expect(localMidnight(at("2026-12-03T02:00:00Z"), 0)).toBe(at("2026-12-03T00:00:00Z"));
  });
});

describe("dayPace", () => {
  const now = at("2026-12-03T14:00:00Z"); // a Thursday, 14:00 UTC

  it("counts today since midnight and the usual same weekday up to the same hour", () => {
    const times = [
      // today: 3 posts before now, 1 scheduled later today (not counted)
      at("2026-12-03T01:00:00Z"), at("2026-12-03T09:00:00Z"), at("2026-12-03T13:59:00Z"),
      at("2026-12-03T18:00:00Z"),
      // last Thursday: 5 by 14:00, 2 after (the afternoon doesn't count yet)
      ...[1, 2, 3, 4, 5].map((h) => at("2026-11-26T00:00:00Z") + h * H),
      at("2026-11-26T15:00:00Z"), at("2026-11-26T20:00:00Z"),
      // two Thursdays ago: 4 by 14:00
      ...[6, 7, 8, 9].map((h) => at("2026-11-19T00:00:00Z") + h * H),
      // three Thursdays ago: 6; four Thursdays ago: 2
      ...[1, 2, 3, 4, 5, 6].map((h) => at("2026-11-12T00:00:00Z") + h * H),
      ...[1, 2].map((h) => at("2026-11-05T00:00:00Z") + h * H),
      // Wednesday posts never count toward a Thursday
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((h) => at("2026-12-02T00:00:00Z") + h * H),
    ];
    const p = dayPace(times, now, 0);
    expect(p.today).toBe(3);
    expect(p.pastDays).toEqual([5, 4, 6, 2]);
    expect(p.usualByNow).toBe(5); // median of 2,4,5,6 → (4+5)/2 rounded
  });

  it("uses the person's day: a late-evening post in UTC-5 is yesterday", () => {
    // 03:00 UTC Dec 3 = 22:00 Dec 2 in New York → not "today" at 09:00 NY.
    const nyNow = at("2026-12-03T14:00:00Z"); // 09:00 in New York
    const p = dayPace([at("2026-12-03T03:00:00Z"), at("2026-12-03T06:00:00Z")], nyNow, 300);
    expect(p.today).toBe(1);
  });

  it("says 0 / 0 for a brand with no history", () => {
    expect(dayPace([], now, 0)).toEqual({ today: 0, usualByNow: 0, pastDays: [0, 0, 0, 0] });
  });

  it("reaches back exactly the weeks it compares", () => {
    expect(localMidnight(now, 0) - windowStart(now, 0)).toBe(SAME_DAYS * 7 * D);
  });
});

describe("clampTzOffset", () => {
  it("accepts real offsets and falls back to UTC on junk", () => {
    expect(clampTzOffset("300")).toBe(300);
    expect(clampTzOffset(-330)).toBe(-330);
    expect(clampTzOffset("abc")).toBe(0);
    expect(clampTzOffset(5000)).toBe(0);
    expect(clampTzOffset(1.5)).toBe(0);
  });
});
