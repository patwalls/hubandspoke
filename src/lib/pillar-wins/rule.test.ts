import { describe, it, expect } from "vitest";
import { pillarWins, pillarWinLabel, median } from "./rule";

const rows = (pillarId: string, ...views: number[]) => views.map((v) => ({ pillarId, views: v }));

describe("pillarWins", () => {
  it("flags a video whose clips beat the brand's usual clip by 1.5× or more", () => {
    const wins = pillarWins([...rows("usual", 100, 100, 100, 100, 100, 100, 100, 100), ...rows("hot", 400, 600)]);
    expect(Object.keys(wins)).toEqual(["hot"]);
    expect(wins.hot).toMatchObject({ clips: 2, median: 500, usual: 100, ratio: 5 });
  });

  it("does not flag a video just under the bar", () => {
    const wins = pillarWins([...rows("usual", ...Array(9).fill(100)), ...rows("warm", 149)]);
    expect(wins).toEqual({});
  });

  it("says nothing while the brand has too few clips for a usual", () => {
    expect(pillarWins([...rows("a", 1, 1, 1), ...rows("hot", 1000, 1000, 1000, 1000, 1000)])).toEqual({});
  });

  it("one big clip is enough (a single 400K clip on a 4K-usual brand)", () => {
    const wins = pillarWins([...rows("usual", ...Array(12).fill(4000)), ...rows("diamond", 418_000)]);
    expect(wins.diamond.clips).toBe(1);
    expect(pillarWinLabel(wins.diamond).text).toBe("clips 105× usual");
  });

  it("a brand whose clips all have 0 views shows nothing", () => {
    expect(pillarWins(rows("a", ...Array(12).fill(0)))).toEqual({});
  });
});

describe("pillarWinLabel", () => {
  it("rounds to one decimal under 10× and reads in plain words", () => {
    const l = pillarWinLabel({ clips: 3, median: 4400, usual: 1500, ratio: 4400 / 1500 });
    expect(l.text).toBe("clips 2.9× usual");
    expect(l.title).toContain("median of 4.4K views");
    expect(l.title).toContain("usually get 1.5K");
  });
});

describe("median", () => {
  it("averages the middle two of an even list", () => {
    expect(median([1, 3, 2, 10])).toBe(2.5);
  });
});
