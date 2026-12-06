import { describe, expect, it } from "vitest";
import { DEFAULT_SORT, nextListSort, parseListSort } from "./sort-state";

describe("parseListSort", () => {
  it("reads a sort that came back in the URL", () => {
    expect(parseListSort("vsP75", "asc")).toEqual({ key: "vsP75", dir: "asc" });
  });

  it("falls back to newest first for a bare URL", () => {
    expect(parseListSort(null, null)).toEqual(DEFAULT_SORT);
  });

  it("ignores a column or direction the table doesn't have", () => {
    expect(parseListSort("password", "sideways")).toEqual(DEFAULT_SORT);
    expect(parseListSort("views", "up")).toEqual({ key: "views", dir: "desc" });
  });
});

describe("nextListSort", () => {
  it("flips direction on the same column", () => {
    expect(nextListSort({ key: "views", dir: "desc" }, "views")).toEqual({ key: "views", dir: "asc" });
  });

  it("starts a new column high-to-low", () => {
    expect(nextListSort({ key: "views", dir: "asc" }, "likes")).toEqual({ key: "likes", dir: "desc" });
  });
});
