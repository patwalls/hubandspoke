import { describe, it, expect } from "vitest";
import { summarizeSurvey, surveyDue } from "./survey";

const now = new Date("2026-12-10T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const base = { email: "a@example.com", accountCreatedAt: daysAgo(60), now };

describe("surveyDue", () => {
  it("asks someone who has not seen it", () => {
    expect(surveyDue({ ...base, row: null })).toBe(true);
  });

  it("never asks again once answered", () => {
    expect(surveyDue({ ...base, row: { answer: "somewhat", dismissedAt: null, dismissCount: 0 } })).toBe(false);
    // Even if they closed it once first.
    expect(surveyDue({ ...base, row: { answer: "very", dismissedAt: daysAgo(30), dismissCount: 1 } })).toBe(false);
  });

  it("waits a week after the pop-up is closed, then asks once more", () => {
    expect(surveyDue({ ...base, row: { answer: null, dismissedAt: daysAgo(6), dismissCount: 1 } })).toBe(false);
    expect(surveyDue({ ...base, row: { answer: null, dismissedAt: daysAgo(7), dismissCount: 1 } })).toBe(true);
  });

  it("stops asking after the second close", () => {
    expect(surveyDue({ ...base, row: { answer: null, dismissedAt: daysAgo(90), dismissCount: 2 } })).toBe(false);
  });

  it("does not ask an account less than a week old", () => {
    expect(surveyDue({ ...base, accountCreatedAt: daysAgo(6), row: null })).toBe(false);
    expect(surveyDue({ ...base, accountCreatedAt: daysAgo(7), row: null })).toBe(true);
  });

  it("never asks a test account", () => {
    expect(surveyDue({ ...base, email: "e2e@local.test", row: null })).toBe(false);
    expect(surveyDue({ ...base, email: "E2E-answer-1@LOCAL.test", row: null })).toBe(false);
    expect(surveyDue({ ...base, email: null, row: null })).toBe(false);
  });
});

describe("summarizeSurvey", () => {
  const rows = (very: number, somewhat: number, not: number, skipped = 0) => [
    ...Array.from({ length: very }, () => ({ answer: "very", segment: "maker" as const })),
    ...Array.from({ length: somewhat }, () => ({ answer: "somewhat", segment: "reader" as const })),
    ...Array.from({ length: not }, () => ({ answer: "not", segment: "reader" as const })),
    ...Array.from({ length: skipped }, () => ({ answer: null, segment: "inactive" as const })),
  ];

  it("measures the share who would be very disappointed, of people who answered", () => {
    const s = summarizeSurvey(rows(5, 3, 2, 4), 35);
    expect(s).toMatchObject({ answers: 10, very: 5, somewhat: 3, not: 2, skipped: 4, asked: 35, veryShare: 0.5, status: "strong" });
    expect(s.bySegment.maker).toMatchObject({ answers: 5, veryShare: 1 });
    expect(s.bySegment.reader).toMatchObject({ answers: 5, very: 0, veryShare: 0 });
    expect(s.bySegment.inactive).toMatchObject({ answers: 0, veryShare: null });
  });

  it("withholds the split of a group too small to stay anonymous", () => {
    const s = summarizeSurvey(
      [
        { answer: "not", segment: "reader" },
        { answer: "very", segment: "reader" },
        ...Array.from({ length: 3 }, () => ({ answer: "very", segment: "maker" as const })),
      ],
      10,
    );
    expect(s.bySegment.reader).toEqual({ answers: 2, very: 0, somewhat: 0, not: 0, veryShare: null, hidden: true });
    expect(s.bySegment.maker).toMatchObject({ answers: 3, very: 3, veryShare: 1 });
    expect(s.bySegment.maker.hidden).toBeUndefined();
    // The overall total still counts everyone.
    expect(s).toMatchObject({ answers: 5, very: 4 });
  });

  it("grades against the 40% bar", () => {
    expect(summarizeSurvey(rows(4, 3, 3), 20).status).toBe("strong"); // exactly 40%
    expect(summarizeSurvey(rows(3, 4, 3), 20).status).toBe("ok");
    expect(summarizeSurvey(rows(2, 4, 4), 20).status).toBe("weak");
  });

  it("does not grade a handful of answers", () => {
    expect(summarizeSurvey(rows(9, 0, 0), 20)).toMatchObject({ status: "na", veryShare: 1 });
    expect(summarizeSurvey([], 20)).toMatchObject({ status: "na", veryShare: null, answers: 0 });
  });

  it("ignores an answer value it does not know", () => {
    expect(summarizeSurvey([{ answer: "maybe", segment: "maker" }], 5)).toMatchObject({ answers: 0, skipped: 1 });
  });
});
