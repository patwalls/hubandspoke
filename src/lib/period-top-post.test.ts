import { describe, expect, it } from "vitest";
import { TITLE_MAX, oneLineTitle, topPostByPeriod, type TopPostInput } from "./period-top-post";

const post = (o: Partial<TopPostInput>): TopPostInput => ({
  id: "a",
  title: "A post",
  views: 100,
  viewsEstimated: false,
  handle: "starter_story",
  periodLabel: "W1",
  ...o,
});

describe("topPostByPeriod", () => {
  it("names the most-viewed post of each period", () => {
    const top = topPostByPeriod([
      post({ id: "a", views: 100, periodLabel: "W1" }),
      post({ id: "b", views: 900, periodLabel: "W1", title: "The big one" }),
      post({ id: "c", views: 50, periodLabel: "W2" }),
    ]);
    expect(top.W1).toMatchObject({ id: "b", title: "The big one", views: 900 });
    expect(top.W2.id).toBe("c");
  });

  it("leaves out a period where nothing has views yet, and posts outside the range", () => {
    const top = topPostByPeriod([
      post({ id: "a", views: 0, periodLabel: "W1" }),
      post({ id: "b", views: null, periodLabel: "W1" }),
      post({ id: "c", views: 5000, periodLabel: null }),
    ]);
    expect(top).toEqual({});
  });

  it("keeps the estimate flag, so the tooltip can mark likes-based views", () => {
    // Prod, Nov 2026: three of Starter Story's weekly tops were YouTube
    // community posts whose views are likes × a multiplier.
    const top = topPostByPeriod([post({ id: "a", views: 232800, viewsEstimated: true })]);
    expect(top.W1.viewsEstimated).toBe(true);
  });

  it("breaks a tie the same way every load", () => {
    const one = topPostByPeriod([post({ id: "b", views: 10 }), post({ id: "a", views: 10 })]);
    const two = topPostByPeriod([post({ id: "a", views: 10 }), post({ id: "b", views: 10 })]);
    expect(one.W1.id).toBe("a");
    expect(two.W1.id).toBe("a");
  });
});

describe("oneLineTitle", () => {
  it("folds a caption's line breaks into one line", () => {
    expect(oneLineTitle("8 years ago today:\n\nI woke up at 6AM")).toBe("8 years ago today: I woke up at 6AM");
  });

  it("trims a long post to fit the tooltip", () => {
    const t = oneLineTitle("x".repeat(258));
    expect(t.length).toBe(TITLE_MAX);
    expect(t.endsWith("…")).toBe(true);
  });

  it("says Untitled rather than nothing", () => {
    expect(oneLineTitle("  ")).toBe("Untitled");
    expect(oneLineTitle(null)).toBe("Untitled");
  });
});
