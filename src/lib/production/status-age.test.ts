import { describe, expect, it } from "vitest";
import { statusAge } from "./status-age";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 3_600_000;

describe("statusAge", () => {
  it("says minutes, hours, then days", () => {
    expect(statusAge("Assigned", ago(20 * 60_000), null, NOW)?.label).toBe("20m");
    expect(statusAge("Assigned", ago(30_000), null, NOW)?.label).toBe("1m");
    expect(statusAge("Assigned", ago(5 * H), null, NOW)?.label).toBe("5h");
    expect(statusAge("Assigned", ago(50 * H), null, NOW)?.label).toBe("2d");
  });

  it("calls a hand-off stuck at the list's 3 days, not before", () => {
    const two = statusAge("Review", ago(71 * H), null, NOW)!;
    expect(two).toMatchObject({ label: "2d", waiting: false });
    const three = statusAge("Review", ago(72 * H), null, NOW)!;
    expect(three).toMatchObject({ label: "waiting 3d", waiting: true });
    expect(statusAge("Ready To Publish", ago(5 * 24 * H), null, NOW)?.waiting).toBe(true);
  });

  it("never calls editing work stuck, however long", () => {
    const a = statusAge("Assigned", ago(20 * 24 * H), null, NOW)!;
    expect(a).toMatchObject({ label: "20d", waiting: false });
    expect(statusAge("On Hold", ago(9 * 24 * H), null, NOW)?.waiting).toBe(false);
  });

  it("stays quiet on statuses where a wait means nothing", () => {
    for (const s of ["Idea", "Scheduled", "Published", "Killed", "", null]) {
      expect(statusAge(s, ago(5 * 24 * H), null, NOW)).toBeNull();
    }
  });

  it("stays quiet without a known start", () => {
    expect(statusAge("Review", null, null, NOW)).toBeNull();
    expect(statusAge("Review", "not a date", null, NOW)).toBeNull();
  });

  it("names who moved it by first name only", () => {
    expect(statusAge("Review", "2026-11-29T15:00:00Z", "Ada Lovelace", NOW)?.title).toBe(
      "In Review since Nov 29 · moved by Ada",
    );
    expect(statusAge("Review", "2026-11-29T15:00:00Z", null, NOW)?.title).toBe("In Review since Nov 29");
  });

  it("never goes negative on a clock-skewed future start", () => {
    expect(statusAge("Review", ago(-5 * 60_000), null, NOW)?.label).toBe("1m");
  });
});
