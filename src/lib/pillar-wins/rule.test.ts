import { describe, it, expect } from "vitest";
import { pillarWins, pillarWinLabel, median, fromWinningVideo, pillarWinLine, worthCutting, worthCuttingLine, type PillarWin } from "./rule";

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

const win = (ratio: number, clips = 3): PillarWin => ({ clips, median: ratio * 100, usual: 100, ratio });

describe("fromWinningVideo (M2 filter)", () => {
  const wins = { hot: win(3) };
  it("keeps rows cut from a winning video and drops the rest", () => {
    expect(fromWinningVideo({ pillarContentItemId: "hot" }, wins)).toBe(true);
    expect(fromWinningVideo({ pillarContentItemId: "cold" }, wins)).toBe(false);
  });
  it("a row with no long video never matches", () => {
    expect(fromWinningVideo({ pillarContentItemId: null }, wins)).toBe(false);
    expect(fromWinningVideo({}, wins)).toBe(false);
  });
});

describe("pillarWinLine (M3 Clip ideas tab)", () => {
  it("says how much the clips won and how many ideas are left", () => {
    expect(pillarWinLine(win(4.96), 7)).toBe("Clips from this video got 5× this brand's usual clip. 7 ideas left to cut.");
    expect(pillarWinLine(win(2.5), 1)).toBe("Clips from this video got 2.5× this brand's usual clip. 1 idea left to cut.");
  });
  it("one published clip reads as one clip", () => {
    expect(pillarWinLine(win(95, 1), 19)).toBe("This video's clip got 95× this brand's usual clip. 19 ideas left to cut.");
  });
  it("nothing left: points at generating more instead of a zero count", () => {
    expect(pillarWinLine(win(3), 0)).toBe("Clips from this video got 3× this brand's usual clip. Every idea here is used; worth generating more.");
  });
});

describe("worthCutting (M4 email)", () => {
  const wins = { a: win(2), b: win(9), c: win(5), d: win(5) };
  const videos = [
    { pillarId: "a", title: "A", ideasLeft: 4 },
    { pillarId: "b", title: "B", ideasLeft: 0 },
    { pillarId: "c", title: " ", ideasLeft: 2 },
    { pillarId: "d", title: "D", ideasLeft: 6 },
    { pillarId: "z", title: "Not a win", ideasLeft: 10 },
  ];
  it("biggest win first, ties by most ideas left; videos with nothing left or no win drop out", () => {
    expect(worthCutting(wins, videos, 5).map((v) => v.pillarId)).toEqual(["d", "c", "a"]);
  });
  it("caps at the limit and names untitled videos", () => {
    const top = worthCutting(wins, videos, 2);
    expect(top.map((v) => v.title)).toEqual(["D", "Untitled"]);
  });
  it("reads as one line", () => {
    expect(worthCuttingLine({ pillarId: "x", title: "How I built $1M", win: win(4.4), ideasLeft: 16 })).toBe(
      "How I built $1M — clips 4.4× usual, 16 ideas left",
    );
    expect(worthCuttingLine({ pillarId: "x", title: "T", win: win(12.6), ideasLeft: 1 })).toBe("T — clips 13× usual, 1 idea left");
  });
});
