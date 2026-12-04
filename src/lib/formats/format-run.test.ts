import { describe, expect, it } from "vitest";
import {
  FORMAT_RUN_MAX_AGE_MS,
  decodeFormatRun,
  encodeFormatRun,
  positionInFormatRun,
} from "./format-run";

const rows = [
  { id: "a", name: "Tech stack" },
  { id: "b", name: "Playbook" },
  { id: "c", name: "Shorts" },
];

describe("format run", () => {
  it("round-trips for the same brand within the window", () => {
    const raw = encodeFormatRun({ brand: "starter-story", rows }, 1000);
    expect(decodeFormatRun(raw, "starter-story", 2000)?.rows).toEqual(rows);
  });

  it("forgets another brand's list and a stale or future one", () => {
    const raw = encodeFormatRun({ brand: "starter-story", rows }, 1000);
    expect(decodeFormatRun(raw, "matg", 2000)).toBeNull();
    expect(decodeFormatRun(raw, "starter-story", 1000 + FORMAT_RUN_MAX_AGE_MS + 1)).toBeNull();
    expect(decodeFormatRun(raw, "starter-story", 500)).toBeNull();
    expect(decodeFormatRun("{nope", "starter-story", 2000)).toBeNull();
  });

  it("does not read the post page's run (different shape: titles, not names)", () => {
    const postRun = JSON.stringify({ brand: "starter-story", group: "Review", rows: [{ id: "a", title: "x" }, { id: "b", title: "y" }], at: 1000 });
    expect(decodeFormatRun(postRun, "starter-story", 2000)?.rows).toEqual([]);
  });

  it("places a format in its list with its neighbours", () => {
    const run = { brand: "s", rows, at: 0 };
    expect(positionInFormatRun(run, "a")).toEqual({ index: 1, total: 3, prev: null, next: rows[1] });
    expect(positionInFormatRun(run, "b")).toEqual({ index: 2, total: 3, prev: rows[0], next: rows[2] });
    expect(positionInFormatRun(run, "c")?.next).toBeNull();
  });

  it("shows no stepper for a format opened from elsewhere or a one-row list", () => {
    expect(positionInFormatRun({ brand: "s", rows, at: 0 }, "zzz")).toBeNull();
    expect(positionInFormatRun({ brand: "s", rows: [rows[0]], at: 0 }, "a")).toBeNull();
    expect(positionInFormatRun(null, "a")).toBeNull();
  });
});
