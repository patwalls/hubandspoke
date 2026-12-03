import { describe, it, expect } from "vitest";
import { FEATURES, featureForContentEvent, featureForUsage } from "./features";

// Every shape below is a real `usage_events` row from production (2026-12).
describe("featureForUsage: route views", () => {
  it.each([
    ["/[brand]", null, "dashboard"],
    ["/", null, "dashboard"],
    ["/[brand]/content", null, "content-list"],
    ["/[brand]/content/[id]", null, "post-page"],
    ["/[brand]/content/[id]?tab=derivatives", null, "post-page"],
    ["/[brand]/content/[id]?tab=cross-post", null, "cross-post"],
    ["/[brand]/content/[id]?tab=repost", null, "repost"],
    ["/[brand]/production", null, "production"],
    ["/[brand]/queue", null, "queue"],
    ["/[brand]/queue?clip=[id]", null, "queue"],
    ["/[brand]/queue/repackage-section-w-hook?clip=[id]", null, "queue"],
    ["/[brand]/queue/triggered?item=[id]", null, "queue"],
    ["/[brand]/queue/cross-post?candidate=[id]", null, "cross-post"],
    ["/[brand]/queue/repost", null, "repost"],
    ["/[brand]/queue/newsletters", null, "newsletters"],
    ["/[brand]/newsletters", null, "newsletters"],
    ["/[brand]/formats/[id]?tab=content", null, "formats"],
    ["/[brand]/accounts/brand-assets", null, "accounts"],
    ["/[brand]/scheduled", null, "scheduled"],
    ["/[brand]/publish", null, "publish"],
    ["/settings/brands", null, "settings"],
    ["/my-work/answer/[id]", null, "my-work"],
    ["/developers", null, "developers"],
    ["/learning-center/creating-clips", null, "learning-center"],
  ])("%s → %s", (screen, brand, feature) => {
    expect(featureForUsage("view", screen, brand)).toBe(feature);
  });

  it("reads old Learning Center rows that were stored as a brand", () => {
    // Before `learning-center` was a known top-level route, screenFor wrote
    // its pages as `/[brand]/<slug>` with the root in `brand`.
    expect(featureForUsage("view", "/[brand]/welcome-to-hub-spoke", "academy")).toBe("learning-center");
    expect(featureForUsage("view", "/[brand]/[id]", "academy")).toBe("learning-center");
    expect(featureForUsage("view", "/[brand]", "learning-center")).toBe("learning-center");
  });

  it("gives an unknown page no feature rather than guessing", () => {
    expect(featureForUsage("view", "/[brand]/something-new")).toBeNull();
    expect(featureForUsage("view", "/winners-email")).toBeNull();
  });
});

describe("featureForUsage: marks", () => {
  it.each([
    ["modal:clip-editor", "clip-editor"],
    ["clip-editor:peek", "clip-editor"],
    ["content:edit-clip:popover", "clip-editor"],
    ["modal:design-editor", "design-editor"],
    ["home:winners:expand", "winners"],
    ["content:why-it-won", "winners"],
    ["notifications:bell", "notifications"],
    ["search:open", "search"],
    ["my-work:header", "my-work"],
    ["my-work:next-card:open", "my-work"],
    ["handoff:send-to-review", "review"],
    ["media:download", "media-download"],
    ["cross-post:instant-submit", "cross-post"],
    ["publish:open-next:same-post", "publish"],
    ["whats-new:pill:2026-11-21-peek-approve", "whats-new"],
    ["formats:editor-rules:add", "formats"],
  ])("%s → %s", (mark, feature) => {
    expect(featureForUsage("action", mark)).toBe(feature);
  });

  it("does not count a mark that only says something was shown", () => {
    for (const mark of [
      "home:winners", // the strip rendered
      "whats-new:popup", // the popup appeared
      "my-work:next-card", // the next card rendered
      "my-work:next-card:same-source",
      "formats:editor-rules", // the rules box rendered
      "production:wait:under-1s", // a timing
      "content:read:dwell-10s",
      "auth:sign-in",
    ]) {
      expect(featureForUsage("action", mark), mark).toBeNull();
    }
  });
});

describe("featureForContentEvent", () => {
  it("splits making actions by what was done", () => {
    expect(featureForContentEvent("status_change")).toBe("move-work");
    expect(featureForContentEvent("editor_change")).toBe("move-work");
    expect(featureForContentEvent("killed")).toBe("triage");
    expect(featureForContentEvent("cross_post_dismissed")).toBe("triage");
    expect(featureForContentEvent("cross_post_created")).toBe("cross-post");
    expect(featureForContentEvent("repost_created")).toBe("repost");
    expect(featureForContentEvent("tool_action", "clip-editor")).toBe("clip-editor");
    expect(featureForContentEvent("tool_action", "design-editor")).toBe("design-editor");
    expect(featureForContentEvent("tool_action", "typefully")).toBe("edit-post");
    expect(featureForContentEvent("content_changed")).toBe("edit-post");
  });
});

it("has no duplicate feature keys", () => {
  expect(new Set(FEATURES.map((f) => f.key)).size).toBe(FEATURES.length);
});
