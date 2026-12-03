import { describe, it, expect } from "vitest";
import { addDays, buildReport, buildSignals, type ActivityRow, type PmfPerson } from "./report";

const today = "2026-12-03"; // a Thursday
const person = (id: string, name = id): PmfPerson => ({ id, name, role: "admin", contentRole: null, joined: "2026-04-20" });
const view = (userId: string, daysAgo: number, feature: ActivityRow["feature"] = "dashboard"): ActivityRow => ({
  userId,
  day: addDays(today, -daysAgo),
  feature,
  n: 1,
  made: false,
});
const make = (userId: string, daysAgo: number, feature: ActivityRow["feature"] = "edit-post"): ActivityRow => ({
  ...view(userId, daysAgo, feature),
  made: true,
});
// 5 whole weeks of tracking: week 4 is the latest (days 0–6 ago), week 0 the oldest (28–34 ago).
const start = addDays(today, -34);

describe("buildReport", () => {
  it("counts a week as a rolling 7 days ending today", () => {
    const r = buildReport({
      people: [person("a"), person("b"), person("c")],
      rows: [view("a", 0), view("b", 6), view("c", 7)],
      today,
      start,
    });
    expect(r.weeks).toHaveLength(5);
    expect(r.weeks.at(-1)).toMatchObject({ start: "2026-11-27", end: today, active: ["a", "b"] });
    expect(r.weeks.at(-2)?.active).toEqual(["c"]);
    expect(r.headline).toMatchObject({ wau: 2, wauPrev: 1, mau: 3 });
  });

  it("separates people who make content from people who only look", () => {
    const r = buildReport({
      people: [person("maker"), person("both"), person("reader"), person("lurker"), person("gone"), person("never")],
      rows: [
        make("maker", 1),
        view("maker", 1, "production"),
        make("both", 2),
        view("both", 2, "dashboard"),
        view("reader", 3, "content-list"),
        view("lurker", 3, "settings"),
        view("gone", 30, "dashboard"),
      ],
      today,
      start,
    });
    expect(r.segments).toEqual({ both: ["both"], makes: ["maker"], reads: ["reader"], other: ["lurker"] });
    expect(r.headline.makers).toEqual(["both", "maker"]);
    expect(r.headline.readers).toEqual(["lurker", "reader"]);
    const kind = Object.fromEntries(r.people.map((p) => [p.id, p.kind]));
    expect(kind).toEqual({ maker: "makes", both: "both", reader: "reads", lurker: "other", gone: "quiet", never: "never" });
    // A day someone made something is a "makers" day for them, not a readers one.
    expect(r.days.find((d) => d.day === addDays(today, -1))).toMatchObject({ makers: ["maker"], readers: [] });
  });

  it("sorts each week's people into new, retained, back and lost", () => {
    const r = buildReport({
      people: [person("steady"), person("new"), person("back"), person("left")],
      rows: [
        view("steady", 8),
        view("steady", 1),
        view("new", 2),
        view("back", 30),
        view("back", 3),
        view("left", 9),
      ],
      today,
      start,
    });
    expect(r.weeks.at(-1)).toMatchObject({ fresh: ["new"], retained: ["steady"], resurrected: ["back"], lost: ["left"] });
    // The first tracked week has nobody "new": everyone in it was already there.
    expect(r.weeks[0]).toMatchObject({ fresh: [], retained: ["back"] });
  });

  it("measures retention from the week a person was first seen", () => {
    const r = buildReport({
      people: [person("a"), person("b"), person("late")],
      rows: [view("a", 34), view("a", 27), view("a", 0), view("b", 34), view("late", 5)],
      today,
      start,
    });
    expect(r.cohorts[0]).toMatchObject({ size: 2, cells: [1, 0.5, 0, 0, 0.5] });
    expect(r.cohorts.at(-1)).toMatchObject({ size: 1, names: ["late"], cells: [1] });
    // Week 4 only counts people who have had 4 weeks to come back.
    expect(r.pooled.find((p) => p.week === 4)).toEqual({ week: 4, rate: 0.5, base: 2 });
    expect(r.pooled[0]).toEqual({ week: 0, rate: 1, base: 3 });
  });

  it("puts people on the power curve by days active in the last 28", () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => view("daily", i)),
      view("once", 4),
      view("once", 4, "production"), // same day twice is still one day
      view("old", 29), // outside the 28 days
    ];
    const r = buildReport({ people: [person("daily"), person("once"), person("old")], rows, today, start });
    const curve = Object.fromEntries(r.power.map((b) => [b.label, b.people]));
    expect(curve["10–14"]).toEqual(["daily"]);
    expect(curve["1"]).toEqual(["once"]);
    expect(r.power.flatMap((b) => b.people)).not.toContain("old");
    expect(r.people.find((p) => p.id === "daily")?.activeDays).toBe(12);
  });

  it("lists every feature, used or not, with who used it this month", () => {
    const r = buildReport({
      people: [person("a"), person("b")],
      rows: [view("a", 1, "dashboard"), view("b", 2, "dashboard"), view("a", 2, "queue"), view("a", 30, "scheduled")],
      today,
      start,
    });
    expect(r.features[0]).toMatchObject({ key: "dashboard", people: ["a", "b"], uses: 2 });
    expect(r.features.find((f) => f.key === "queue")?.weekly).toEqual([0, 0, 0, 0, 1]);
    // Used 30 days ago: nobody this month, but its weekly history still shows it.
    expect(r.features.find((f) => f.key === "scheduled")).toMatchObject({ people: [], weekly: [1, 0, 0, 0, 0] });
    expect(r.features.find((f) => f.key === "coverage")).toMatchObject({ people: [], uses: 0, weekly: [0, 0, 0, 0, 0] });
    expect(r.medianFeatures).toBe(1.5);
  });

  it("ignores passive marks for features but still counts the person as active", () => {
    const r = buildReport({ people: [person("a")], rows: [view("a", 0, null)], today, start });
    expect(r.headline.wau).toBe(1);
    expect(r.features.every((f) => f.people.length === 0)).toBe(true);
    expect(r.people[0].kind).toBe("other");
  });

  it("leaves out activity from accounts that are not counted and days before tracking", () => {
    const r = buildReport({
      people: [person("a")],
      rows: [view("deactivated", 0), view("a", 40)],
      today,
      start,
    });
    expect(r.headline.mau).toBe(0);
    expect(r.funnel.map((f) => f.n)).toEqual([1, 0, 0, 0, 0, 0]);
  });

  it("works on the first day of tracking", () => {
    const r = buildReport({ people: [person("a")], rows: [view("a", 0)], today, start: today });
    expect(r.weeks).toHaveLength(1);
    expect(r.headline.wau).toBe(1);
    expect(r.headline.stickiness).toBeNull();
  });

  it("averages stickiness over weekdays only, today left out", () => {
    // Active every one of the 28 days: 1 person a weekday, of 1 this month.
    const rows = Array.from({ length: 28 }, (_, i) => view("a", i));
    const r = buildReport({ people: [person("a")], rows, today, start });
    expect(r.headline.dauAvg).toBe(1);
    expect(r.headline.stickiness).toBe(1);
  });
});

describe("buildSignals", () => {
  it("grades each signal and says so when there is not enough history", () => {
    const young = buildReport({ people: [person("a")], rows: [view("a", 0)], today, start: addDays(today, -13) });
    const s = Object.fromEntries(buildSignals(young, null).map((x) => [x.key, x]));
    expect(s.retention).toMatchObject({ status: "na", value: "—" });
    expect(s["made-here"].status).toBe("na");
    expect(s.activation).toMatchObject({ status: "strong", value: "100%" });

    const graded = Object.fromEntries(buildSignals(young, 0.3).map((x) => [x.key, x.status]));
    expect(graded["made-here"]).toBe("ok");
    expect(Object.fromEntries(buildSignals(young, 0.1).map((x) => [x.key, x.status]))["made-here"]).toBe("weak");
  });
});
