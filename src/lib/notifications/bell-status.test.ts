import { describe, it, expect } from "vitest";
import { bellStatus } from "./bell-status";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

describe("bellStatus", () => {
  it("says 'now' when the post moved after the notification", () => {
    expect(bellStatus("Published", ago(2), ago(30), NOW)?.label).toBe("now Published");
    expect(bellStatus("Ready To Publish", ago(5), ago(30), NOW)?.label).toBe(
      "now Ready To Publish · 5h",
    );
  });

  it("says 'still' with the age when it has sat since", () => {
    const s = bellStatus("Review", ago(30), ago(2), NOW);
    expect(s?.label).toBe("still in Review · 1d");
    expect(s?.waiting).toBe(false);
  });

  it("flags a stuck hand-off like the list and the post page", () => {
    const s = bellStatus("Review", ago(4 * 24 + 1), ago(24), NOW);
    expect(s?.label).toBe("still in Review · waiting 4d");
    expect(s?.waiting).toBe(true);
  });

  it("says nothing new for a finished post that hasn't moved (a win on a Published post)", () => {
    expect(bellStatus("Published", ago(48), ago(2), NOW)).toBeNull();
    expect(bellStatus("Killed", ago(48), ago(2), NOW)).toBeNull();
  });

  it("stays quiet when the start of the status is unknown", () => {
    expect(bellStatus("Review", null, ago(2), NOW)).toBeNull();
    expect(bellStatus(null, ago(2), ago(1), NOW)).toBeNull();
    expect(bellStatus("Review", "not a date", ago(1), NOW)).toBeNull();
  });
});
