import { describe, it, expect } from "vitest";
import { doneLabel, splitOpenFirst, FOLD_MIN_DONE } from "./open-first";

const row = (id: string, status: string | null) => ({ id, status });
const done = (n: number, status = "Published") =>
  Array.from({ length: n }, (_, i) => row(`d${i}`, status));

describe("splitOpenFirst", () => {
  it("puts open rows first and keeps the incoming order within each group", () => {
    const rows = [
      row("p1", "Published"),
      row("i1", "Idea"),
      row("p2", "Published"),
      row("k1", "Killed"),
      row("r1", "Review"),
      row("p3", "Published"),
      row("p4", "Published"),
      row("n1", null),
    ];
    const split = splitOpenFirst(rows)!;
    expect(split.open.map((r) => r.id)).toEqual(["i1", "r1", "n1"]);
    expect(split.done.map((r) => r.id)).toEqual(["p1", "p2", "k1", "p3", "p4"]);
    expect(split.published).toBe(4);
    expect(split.killed).toBe(1);
  });

  it("does not fold a short list", () => {
    expect(splitOpenFirst([row("i", "Idea"), ...done(FOLD_MIN_DONE - 1)])).toBeNull();
  });

  it("does not fold when nothing is open (the table would be empty)", () => {
    expect(splitOpenFirst(done(30))).toBeNull();
  });

  it("does not treat a status that merely contains 'Published' as done", () => {
    const split = splitOpenFirst([row("x", "Ready to Publish"), ...done(FOLD_MIN_DONE)])!;
    expect(split.open.map((r) => r.id)).toEqual(["x"]);
  });
});

describe("doneLabel", () => {
  it("names only the groups that exist", () => {
    expect(doneLabel({ published: 23, killed: 0 })).toBe("23 published");
    expect(doneLabel({ published: 23, killed: 2 })).toBe("23 published · 2 killed");
    expect(doneLabel({ published: 0, killed: 6 })).toBe("6 killed");
  });
});
