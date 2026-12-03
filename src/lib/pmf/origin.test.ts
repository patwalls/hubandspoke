import { describe, it, expect } from "vitest";
import { buildOrigin, howLabel, originOf } from "./origin";

describe("originOf", () => {
  it("calls a sync-created row pulled in, everything else made here", () => {
    for (const via of ["sync:account-content", "sync:beehiiv", "sync:hubspot", "sync:klaviyo"]) {
      expect(originOf(via), via).toBe("pulled");
    }
    for (const via of [
      "service:clip-idea-generate",
      "api:cross-post",
      "cron:threshold-monitor-sweep",
      "api:repost",
      "api:repurpose",
      "api:create",
      "newsletter-slots-sweep",
      "design-editor",
      "clip-editor",
    ]) {
      expect(originOf(via), via).toBe("made");
    }
  });

  it("does not guess for rows from before provenance was recorded", () => {
    expect(originOf(null)).toBe("unknown");
  });
});

describe("howLabel", () => {
  it("names a new sync or a new in-app source without a code change", () => {
    expect(howLabel("sync:substack")).toBe("Other feeds");
    expect(howLabel("api:something-new")).toBe("Other, made here");
    expect(howLabel("api:cross-post")).toBe("Cross-posts");
  });
});

describe("buildOrigin", () => {
  const today = "2026-12-03";
  const labels = new Map([["matg", "MATG"]]);

  it("splits the last 28 days, the 28 before, and each rolling week", () => {
    const r = buildOrigin(
      [
        { day: "2026-12-03", brand: "matg", createdVia: "api:cross-post", n: 3 },
        { day: "2026-11-27", brand: "matg", createdVia: "sync:account-content", n: 9 }, // exactly 6 days ago: latest week
        { day: "2026-11-26", brand: "other", createdVia: "sync:account-content", n: 4 }, // 7 days ago: the week before
        { day: "2026-11-06", brand: "matg", createdVia: "api:repost", n: 1 }, // 27 days ago: still this month
        { day: "2026-11-05", brand: "matg", createdVia: "api:repost", n: 5 }, // 28 days ago: previous month
        { day: "2026-11-20", brand: "matg", createdVia: null, n: 100 }, // unknown origin: left out
        { day: "2026-12-04", brand: "matg", createdVia: "api:repost", n: 100 }, // tomorrow: left out
      ],
      today,
      labels,
      4,
    );
    expect(r.month).toEqual({ made: 4, pulled: 13, share: 4 / 17 });
    expect(r.prevMonth).toEqual({ made: 5, pulled: 0, share: 1 });
    expect(r.weeks.map((w) => [w.made, w.pulled])).toEqual([[1, 0], [0, 0], [0, 4], [3, 9]]);
    expect(r.weeks.at(-1)).toMatchObject({ start: "2026-11-27", end: "2026-12-03" });
    expect(r.weeks[0]).toMatchObject({ start: "2026-11-06", end: "2026-11-12" });
    expect(r.byBrand).toEqual([
      { brand: "matg", label: "MATG", made: 4, pulled: 9, share: 4 / 13 },
      { brand: "other", label: "other", made: 0, pulled: 4, share: 0 },
    ]);
    expect(r.byHow[0]).toEqual({ label: "Social feeds", origin: "pulled", n: 13 });
  });

  it("has no share when nothing was published", () => {
    expect(buildOrigin([], today, labels, 2).month.share).toBeNull();
  });
});
