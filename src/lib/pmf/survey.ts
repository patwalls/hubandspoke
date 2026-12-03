/**
 * The product-market-fit survey: one question, asked once per round in a
 * pop-up (src/components/pmf/pmf-survey-dialog.tsx), results on /pmf.
 *
 * The question is Sean Ellis's: "How would you feel if you could no longer
 * use the product?" The number that matters is the share who answer "very
 * disappointed"; 40% is his bar for product-market fit.
 */

/** Which run of the survey. Change it to ask everyone again. */
export const SURVEY_ROUND = "2026-12";

export const SURVEY_QUESTION = "How would you feel if you could no longer use Hub & Spoke?";

export const SURVEY_ANSWERS = [
  { value: "very", label: "Very disappointed" },
  { value: "somewhat", label: "Somewhat disappointed" },
  { value: "not", label: "Not disappointed" },
] as const;

export type SurveyAnswer = (typeof SURVEY_ANSWERS)[number]["value"];

export function isSurveyAnswer(v: unknown): v is SurveyAnswer {
  return SURVEY_ANSWERS.some((a) => a.value === v);
}

/** The bar: 40% "very disappointed". */
export const SURVEY_BAR = 0.4;
/** Below this many answers the share is shown but not graded. */
export const SURVEY_MIN_ANSWERS = 10;

const DAY_MS = 86_400_000;
/** Closing the pop-up without answering hides it for this long... */
export const SNOOZE_DAYS = 7;
/** ...and after this many closes it stops asking for the round. */
export const MAX_DISMISSALS = 2;
/** A brand-new account has nothing to miss yet. */
export const MIN_ACCOUNT_AGE_DAYS = 7;

export interface SurveyRow {
  answer: string | null;
  dismissedAt: Date | null;
  dismissCount: number;
}

/** Should the pop-up open for this person now? */
export function surveyDue(input: {
  row: SurveyRow | null;
  email: string | null | undefined;
  accountCreatedAt: Date | null;
  now: Date;
}): boolean {
  const { row, email, accountCreatedAt, now } = input;
  // Test accounts (the e2e user) are never asked and never counted.
  if (!email || email.toLowerCase().endsWith("@local.test")) return false;
  if (accountCreatedAt && now.getTime() - accountCreatedAt.getTime() < MIN_ACCOUNT_AGE_DAYS * DAY_MS) return false;
  if (!row) return true;
  if (row.answer) return false;
  if (row.dismissCount >= MAX_DISMISSALS) return false;
  if (!row.dismissedAt) return true;
  return now.getTime() - row.dismissedAt.getTime() >= SNOOZE_DAYS * DAY_MS;
}

export type SurveySegment = "maker" | "reader" | "inactive";

export interface SurveyTally {
  answers: number;
  very: number;
  somewhat: number;
  not: number;
  /** very / answers, or null with no answers. */
  veryShare: number | null;
  /** A group this small would give away who said what: its split is withheld. */
  hidden?: boolean;
}

export interface SurveySummary extends SurveyTally {
  round: string;
  /** Accounts that could be asked. */
  asked: number;
  /** Closed the pop-up without answering (so far). */
  skipped: number;
  /** "strong" at the 40% bar, "na" until there are enough answers. */
  status: "strong" | "ok" | "weak" | "na";
  /** The same split for people who make content and people who only look. */
  bySegment: Record<SurveySegment, SurveyTally>;
}

function tally(answers: (string | null)[]): SurveyTally {
  const t = { answers: 0, very: 0, somewhat: 0, not: 0 };
  for (const a of answers) {
    if (!isSurveyAnswer(a)) continue;
    t.answers += 1;
    t[a] += 1;
  }
  return { ...t, veryShare: t.answers > 0 ? t.very / t.answers : null };
}

/** A segment's split is only shown once this many people in it have answered. */
export const SEGMENT_MIN_ANSWERS = 3;

function segmentTally(answers: (string | null)[]): SurveyTally {
  const t = tally(answers);
  if (t.answers > 0 && t.answers < SEGMENT_MIN_ANSWERS) {
    return { answers: t.answers, very: 0, somewhat: 0, not: 0, veryShare: null, hidden: true };
  }
  return t;
}

/** Totals for /pmf. Rows carry a segment, never a name. */
export function summarizeSurvey(
  rows: { answer: string | null; segment: SurveySegment }[],
  asked: number,
  round = SURVEY_ROUND,
): SurveySummary {
  const all = tally(rows.map((r) => r.answer));
  const seg = (s: SurveySegment) => segmentTally(rows.filter((r) => r.segment === s).map((r) => r.answer));
  const status =
    all.answers < SURVEY_MIN_ANSWERS || all.veryShare === null
      ? "na"
      : all.veryShare >= SURVEY_BAR
        ? "strong"
        : all.veryShare >= 0.25
          ? "ok"
          : "weak";
  return {
    ...all,
    round,
    asked,
    skipped: rows.filter((r) => !isSurveyAnswer(r.answer)).length,
    status,
    bySegment: { maker: seg("maker"), reader: seg("reader"), inactive: seg("inactive") },
  };
}
