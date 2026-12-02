import { describe, it, expect } from "vitest";
import { recordPick, habitsToRestore, parseHabits, type ViewHabits } from "./view-habit";

const DEFAULTS = { range: "90d", viewType: "weekly" } as const;

describe("dashboard view habits", () => {
  it("a value picked first on one day only is not restored (a one-off look doesn't stick)", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "30d", "2026-11-28");
    h = recordPick(h, "range", "30d", "2026-11-28");
    expect(habitsToRestore(h, "2026-11-29", DEFAULTS)).toEqual({});
  });

  it("the same first pick on two different days opens the dashboard on it", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "7d", "2026-11-28");
    h = recordPick(h, "viewType", "daily", "2026-11-28");
    h = recordPick(h, "range", "7d", "2026-11-29");
    h = recordPick(h, "viewType", "daily", "2026-11-29");
    expect(habitsToRestore(h, "2026-11-30", DEFAULTS)).toEqual({ range: "7d", viewType: "daily" });
  });

  // The bug v1 had (2026-11-29..12-02): the curator opened on 7d + Daily
  // every day, but one look at 30d / Monthly / Weekly on another visit
  // wiped the habit, so it restored once in four days. A visit's first pick
  // is what counts, and the value picked first on the most days wins.
  it("a look at another range or interval on another visit doesn't wipe the habit", () => {
    let h: ViewHabits = {};
    // 11-30: arrives, picks 7d + Daily; later visit starts on 30d.
    h = recordPick(h, "range", "7d", "2026-11-30");
    h = recordPick(h, "viewType", "daily", "2026-11-30");
    h = recordPick(h, "range", "30d", "2026-11-30");
    h = recordPick(h, "viewType", "weekly", "2026-11-30");
    // 12-01: 7d + Daily again, then a visit that opens on 30d · Monthly.
    h = recordPick(h, "range", "7d", "2026-12-01");
    h = recordPick(h, "viewType", "daily", "2026-12-01");
    h = recordPick(h, "range", "30d", "2026-12-01");
    h = recordPick(h, "viewType", "monthly", "2026-12-01");
    // 12-02: 7d first again.
    h = recordPick(h, "range", "7d", "2026-12-02");
    expect(habitsToRestore(h, "2026-12-02", DEFAULTS)).toEqual({ range: "7d", viewType: "daily" });
  });

  it("ties go to the value picked most recently", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "7d", "2026-11-27");
    h = recordPick(h, "range", "7d", "2026-11-28");
    h = recordPick(h, "range", "30d", "2026-11-29");
    h = recordPick(h, "range", "30d", "2026-11-30");
    expect(habitsToRestore(h, "2026-11-30", DEFAULTS)).toEqual({ range: "30d" });
  });

  it("picking the default first on more days wins it back (restores nothing)", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "viewType", "daily", "2026-11-27");
    h = recordPick(h, "viewType", "daily", "2026-11-28");
    h = recordPick(h, "viewType", "weekly", "2026-11-29");
    h = recordPick(h, "viewType", "weekly", "2026-11-30");
    h = recordPick(h, "viewType", "weekly", "2026-12-01");
    expect(habitsToRestore(h, "2026-12-01", DEFAULTS)).toEqual({});
  });

  it("a custom range is counted but never restored", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", null, "2026-11-27");
    h = recordPick(h, "range", null, "2026-11-28");
    h = recordPick(h, "viewType", "daily", "2026-11-27");
    h = recordPick(h, "viewType", "daily", "2026-11-28");
    expect(habitsToRestore(h, "2026-11-29", DEFAULTS)).toEqual({ viewType: "daily" });
  });

  it("first picks older than two weeks stop counting", () => {
    let h: ViewHabits = {};
    h = recordPick(h, "range", "7d", "2026-11-01");
    h = recordPick(h, "range", "7d", "2026-11-02");
    expect(habitsToRestore(h, "2026-11-10", DEFAULTS)).toEqual({ range: "7d" });
    expect(habitsToRestore(h, "2026-11-30", DEFAULTS)).toEqual({});
    // …and are dropped from storage on the next pick.
    h = recordPick(h, "range", "30d", "2026-11-30");
    expect(h.range).toEqual({ "30d": ["2026-11-30"] });
  });

  it("habits saved by the old rule carry over", () => {
    const old = {
      range: { value: "7d", firstDay: "2026-11-27", lastDay: "2026-11-28" },
      viewType: { value: "daily", firstDay: "2026-11-28", lastDay: "2026-11-28" },
    };
    const h = parseHabits(JSON.stringify(old));
    expect(h).toEqual({ range: { "7d": ["2026-11-27", "2026-11-28"] }, viewType: { daily: ["2026-11-28"] } });
    expect(habitsToRestore(h, "2026-11-29", DEFAULTS)).toEqual({ range: "7d" });
  });

  it("malformed storage reads as no habits", () => {
    expect(parseHabits(null)).toEqual({});
    expect(parseHabits("{nope")).toEqual({});
    expect(parseHabits('{"range":{"value":7}}')).toEqual({});
    expect(parseHabits('{"range":{"7d":"2026-11-27"}}')).toEqual({});
    const ok = { range: { "7d": ["2026-11-27", "2026-11-28"] } };
    expect(parseHabits(JSON.stringify(ok))).toEqual(ok);
  });
});
