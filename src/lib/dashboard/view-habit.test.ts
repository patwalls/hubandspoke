import { describe, it, expect } from "vitest";
import { recordPick, habitsToRestore, parseHabits, type ViewHabits } from "./view-habit";

describe("dashboard view habits", () => {
  it("a value picked on one day only is not restored (a one-off look doesn't stick)", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "30d", "90d", "2026-11-28");
    h = recordPick(h, "range", "30d", "90d", "2026-11-28");
    expect(habitsToRestore(h)).toEqual({});
  });

  it("the same value picked on two different days opens the dashboard on it", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "7d", "90d", "2026-11-28");
    h = recordPick(h, "viewType", "daily", "weekly", "2026-11-28");
    h = recordPick(h, "range", "7d", "90d", "2026-11-29");
    h = recordPick(h, "viewType", "daily", "weekly", "2026-11-29");
    expect(habitsToRestore(h)).toEqual({ range: "7d", viewType: "daily" });
  });

  it("picking something else restarts the run; picking the default forgets it", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "7d", "90d", "2026-11-27");
    h = recordPick(h, "range", "7d", "90d", "2026-11-28");
    h = recordPick(h, "range", "30d", "90d", "2026-11-29");
    expect(habitsToRestore(h)).toEqual({});
    h = recordPick(h, "viewType", "daily", "weekly", "2026-11-27");
    h = recordPick(h, "viewType", "daily", "weekly", "2026-11-28");
    h = recordPick(h, "viewType", "weekly", "weekly", "2026-11-29");
    expect(h.viewType).toBeUndefined();
  });

  it("a custom range (null) forgets the range habit but keeps the interval", () => {
    let h: ViewHabits = {
      range: { value: "7d", firstDay: "2026-11-27", lastDay: "2026-11-28" },
      viewType: { value: "daily", firstDay: "2026-11-27", lastDay: "2026-11-28" },
    };
    h = recordPick(h, "range", null, "90d", "2026-11-29");
    expect(habitsToRestore(h)).toEqual({ viewType: "daily" });
  });

  it("malformed storage reads as no habits", () => {
    expect(parseHabits(null)).toEqual({});
    expect(parseHabits("{nope")).toEqual({});
    expect(parseHabits('{"range":{"value":7}}')).toEqual({});
    const ok = { range: { value: "7d", firstDay: "2026-11-27", lastDay: "2026-11-28" } };
    expect(parseHabits(JSON.stringify(ok))).toEqual(ok);
  });
});
