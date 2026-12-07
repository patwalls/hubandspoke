import { describe, it, expect } from "vitest";
import { screenFor, isValidMark, viewKey } from "./screen";

describe("screenFor", () => {
  it("collapses the brand slug and keeps it separately", () => {
    expect(screenFor("/starter-story/queue/clips")).toEqual({
      screen: "/[brand]/queue/clips",
      brand: "starter-story",
    });
  });

  it("treats `all` as a brand, not a top-level route", () => {
    expect(screenFor("/all/content")).toEqual({ screen: "/[brand]/content", brand: "all" });
  });

  it("keeps top-level routes as they are", () => {
    expect(screenFor("/my-work")).toEqual({ screen: "/my-work", brand: null });
    expect(screenFor("/winners-email")).toEqual({ screen: "/winners-email", brand: null });
    expect(screenFor("/settings/users")).toEqual({ screen: "/settings/users", brand: null });
    expect(screenFor("/")).toEqual({ screen: "/", brand: null });
  });

  it("does not mistake the Learning Center or /pmf for a brand", () => {
    // Both were once recorded as `/[brand]/...` with brand "learning-center" / "pmf".
    expect(screenFor("/learning-center/creating-clips")).toEqual({
      screen: "/learning-center/creating-clips",
      brand: null,
    });
    expect(screenFor("/learning-center")).toEqual({ screen: "/learning-center", brand: null });
    expect(screenFor("/pmf")).toEqual({ screen: "/pmf", brand: null });
  });

  it("never stores a content or format id", () => {
    expect(screenFor("/matg/content/1a2b3c4d-1111-2222-3333-444455556666").screen).toBe(
      "/[brand]/content/[id]",
    );
    expect(screenFor("/matg/formats/some-format-slug").screen).toBe("/[brand]/formats/[id]");
    expect(screenFor("/settings/brands/matg").screen).toBe("/settings/brands/[brand]");
  });

  it("keeps only allowlisted, word-shaped query params", () => {
    expect(screenFor("/matg/queue", "?tab=ready&q=secret+search").screen).toBe(
      "/[brand]/queue?tab=ready",
    );
    expect(screenFor("/matg/queue", "?tab=<script>").screen).toBe("/[brand]/queue");
  });
});

it("records an open triage modal without its id", () => {
  expect(screenFor("/matg/queue/clips", "?clip=abc-123&tab=ready").screen).toBe(
    "/[brand]/queue/clips?tab=ready&clip=[id]",
  );
});

describe("isValidMark", () => {
  it("accepts structural marks and rejects free text", () => {
    expect(isValidMark("modal:clip-editor")).toBe(true);
    expect(isValidMark("whats-new:click:2026-10-21-whats-new")).toBe(true);
    expect(isValidMark("hello world")).toBe(false);
    expect(isValidMark("x".repeat(200))).toBe(false);
  });
});

describe("viewKey", () => {
  it("ignores params the server drops (dashboard filters, list sort/search)", () => {
    // Regression: the tracker compared raw URLs, so every dashboard filter pick
    // recorded another "/[brand]" view.
    expect(viewKey("/starter-story", "?viewType=monthly&startDate=2026-11-01")).toBe(
      viewKey("/starter-story", ""),
    );
    expect(viewKey("/matg/content", "?sort=views&dir=desc&q=hook")).toBe(viewKey("/matg/content"));
  });

  it("changes with the route, the brand, a kept tab or an opened dialog", () => {
    const base = viewKey("/starter-story/content/1a2b3c4d-1111-2222-3333-444455556666");
    expect(viewKey("/starter-story/content/1a2b3c4d-1111-2222-3333-444455556666", "?tab=derivatives")).not.toBe(base);
    expect(viewKey("/matg/content/1a2b3c4d-1111-2222-3333-444455556666")).not.toBe(base);
    expect(viewKey("/starter-story/queue", "?clip=abc")).not.toBe(viewKey("/starter-story/queue"));
    expect(viewKey("/starter-story/production")).not.toBe(viewKey("/starter-story"));
  });
});
