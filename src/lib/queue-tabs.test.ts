import { describe, it, expect } from "vitest";
import { buildQueueTabs, queueTabHref, matchQueueTabs, formatQueueTabHref } from "./queue-tabs";

describe("buildQueueTabs", () => {
  const formats = [
    { id: "f1", name: "Repackage Section w/ Hook", slug: "repackage-section-w-hook" },
    { id: "f2", name: "X Quotables", slug: "x-quotables" },
  ];

  it("splices one tab per clippable format after Triggered, before Newsletters/Cross-post", () => {
    const labels = buildQueueTabs(formats, true).map((t) => t.label);
    expect(labels).toEqual([
      "All",
      "Suggested",
      "Triggered",
      "Repackage Section w/ Hook",
      "X Quotables",
      "Newsletters",
      "Cross-post",
      "Repost",
      "History",
    ]);
  });

  it("drops Newsletters on a brand without a newsletter format", () => {
    const tabs = buildQueueTabs([], false);
    expect(tabs.map((t) => t.value)).not.toContain("newsletters");
    expect(tabs).toHaveLength(6);
  });

  it("routes format tabs by their slug and keeps the legacy Suggested slug", () => {
    const tabs = buildQueueTabs(formats, false);
    const href = (label: string) =>
      queueTabHref("starter-story", tabs.find((t) => t.label === label)!.slug);
    expect(href("All")).toBe("/starter-story/queue");
    expect(href("Suggested")).toBe("/starter-story/queue/repurposed");
    expect(href("Triggered")).toBe("/starter-story/queue/triggered");
    expect(href("X Quotables")).toBe("/starter-story/queue/x-quotables");
    expect(href("Cross-post")).toBe("/starter-story/queue/cross-post");
  });
});

describe("matchQueueTabs", () => {
  const tabs = [
    { label: "All", href: "/b/queue" },
    { label: "Suggested", href: "/b/queue/repurposed" },
    { label: "Repackage section w/ hook", href: "/b/queue/repackage-section-w-hook" },
    { label: "Cross-post", href: "/b/queue/cross-post" },
    { label: "Repost", href: "/b/queue/repost" },
  ];

  it("finds a tab by part of its name", () => {
    expect(matchQueueTabs(tabs, "cross").map((t) => t.label)).toEqual(["Cross-post"]);
    expect(matchQueueTabs(tabs, "  CROSS ").map((t) => t.label)).toEqual(["Cross-post"]);
  });

  it("'queue' lists every tab but All, in tab-row order", () => {
    expect(matchQueueTabs(tabs, "queue").map((t) => t.label)).toEqual([
      "Suggested",
      "Repackage section w/ hook",
      "Cross-post",
      "Repost",
    ]);
  });

  it("needs every word: 'queue rep' narrows, a stray word matches nothing", () => {
    expect(matchQueueTabs(tabs, "queue rep").map((t) => t.label)).toEqual([
      "Repackage section w/ hook",
      "Repost",
    ]);
    expect(matchQueueTabs(tabs, "queue zebra")).toEqual([]);
  });

  it("an empty query or the All tab's name offers nothing", () => {
    expect(matchQueueTabs(tabs, "   ")).toEqual([]);
    expect(matchQueueTabs(tabs, "all")).toEqual([]);
  });
});

describe("formatQueueTabHref", () => {
  it("links a clippable format to the tab the Queue builds for it", () => {
    // Same slug rule as buildQueueTabs' per-format tabs (getClippableFormats).
    expect(formatQueueTabHref("starter-story", { name: "Repackage Section w/ Hook", isClippableFormat: true })).toBe(
      "/starter-story/queue/repackage-section-w-hook",
    );
  });

  it("gives no link when the format has no tab of its own", () => {
    expect(formatQueueTabHref("starter-story", { name: "Framework Carousel", isClippableFormat: false })).toBeNull();
    expect(formatQueueTabHref("starter-story", { name: "!!!", isClippableFormat: true })).toBeNull();
    expect(formatQueueTabHref("starter-story", { name: null, isClippableFormat: true })).toBeNull();
  });
});
