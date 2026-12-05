import { describe, it, expect } from "vitest";
import { buildQueueTabs, queueTabHref } from "./queue-tabs";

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
