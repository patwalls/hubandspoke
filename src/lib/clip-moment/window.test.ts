import { describe, it, expect } from "vitest";
import { momentWindow, playFrom, pastMoment, momentLabel, MIN_MOMENT_SEC } from "./window";

describe("momentWindow", () => {
  it("plays the idea's own span", () => {
    expect(momentWindow(10, 26)).toEqual({ start: 10, end: 26 });
  });
  it("survives an LLM's bad numbers: negative start, end before start", () => {
    expect(momentWindow(-4, 12)).toEqual({ start: 0, end: 12 });
    expect(momentWindow(30, 20)).toEqual({ start: 30, end: 30 + MIN_MOMENT_SEC });
  });
  it("stops at the end of the video, and has nothing to play past it", () => {
    expect(momentWindow(50, 90, 60)).toEqual({ start: 50, end: 60 });
    expect(momentWindow(70, 90, 60)).toBeNull();
  });
  it("ignores an unknown duration", () => {
    expect(momentWindow(5, 9, 0)).toEqual({ start: 5, end: 9 });
    expect(momentWindow(Number.NaN, 9)).toBeNull();
  });
});

describe("playFrom / pastMoment", () => {
  const w = { start: 10, end: 26 };
  it("a play press after the moment finished starts it over", () => {
    expect(playFrom(26, w)).toBe(10);
    expect(playFrom(25.95, w)).toBe(10);
    expect(playFrom(0, w)).toBe(10);
  });
  it("a play press mid-moment resumes where it was", () => {
    expect(playFrom(10, w)).toBeNull();
    expect(playFrom(18, w)).toBeNull();
  });
  it("pauses once the end is reached", () => {
    expect(pastMoment(25.9, w)).toBe(false);
    expect(pastMoment(26, w)).toBe(true);
  });
});

describe("momentLabel", () => {
  it("reads like a timecode", () => {
    expect(momentLabel({ start: 10, end: 26 })).toBe("0:10–0:26 · 16 s");
    expect(momentLabel({ start: 3725, end: 3790 })).toBe("1:02:05–1:03:10 · 65 s");
  });
});
