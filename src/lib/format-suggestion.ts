/**
 * The one-click format a post with no format is offered on its page.
 *
 * Synced posts arrive with no format, and a curator later sets it by hand —
 * the same value every time (a channel's long videos are all one format), or
 * once per platform copy of the same post (four copies, four picks). This
 * picks the value they would pick, from two structural signals:
 *
 * 1. "copy" — another post in the brand with the same title, published within
 *    a few days (the same post on another platform), already has a format.
 * 2. "usual" — the formats people set by hand on the same account and post
 *    type lately all agree (at least MIN_USUAL of them).
 *
 * Only names in the brand's format list are offered (a renamed or deleted
 * format is never suggested). Nothing is ever set without a click.
 */

/** "ai": a stored pick from the bulk "Suggest formats" sort
 *  (`@/lib/formats/bulk-suggest`), shown when neither rule fires. */
export type FormatSuggestionReason = "copy" | "usual" | "ai";

export interface FormatSuggestion {
  name: string;
  reason: FormatSuggestionReason;
  /** The model's one-line reason, for "ai". */
  why?: string | null;
}

/** How many agreeing recent posts make a format the account's "usual". */
export const MIN_USUAL = 3;

/** Titles shorter than this are too generic to call two posts copies. */
export const MIN_COPY_TITLE_LENGTH = 12;

/** Same-title posts count as copies when published within this many days. */
export const COPY_WINDOW_DAYS = 3;

/** How far back the account's usual format looks. */
export const USUAL_WINDOW_DAYS = 90;

/** The most recent hand-set formats the "usual" rule reads. */
export const USUAL_SAMPLE = 10;

/** The comparable form of a title ("  We Interviewed… " → "we interviewed…"). */
export function copyTitleKey(title: string | null | undefined): string | null {
  const key = (title ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return key.length >= MIN_COPY_TITLE_LENGTH ? key : null;
}

export function pickFormatSuggestion(input: {
  /** Formats of same-title copies, newest first (nulls allowed). */
  copyFormats: ReadonlyArray<string | null>;
  /** Formats set by hand on the account+post type lately, newest first. */
  recentAccountFormats: ReadonlyArray<string | null>;
  /** The brand's format names — anything else is never offered. */
  brandFormatNames: ReadonlyArray<string>;
}): FormatSuggestion | null {
  const known = new Set(input.brandFormatNames);

  const copy = input.copyFormats.find((f): f is string => !!f && known.has(f));
  if (copy) return { name: copy, reason: "copy" };

  const recent = input.recentAccountFormats.filter((f): f is string => !!f);
  if (recent.length < MIN_USUAL) return null;
  const first = recent[0];
  if (!known.has(first)) return null;
  if (recent.some((f) => f !== first)) return null;
  return { name: first, reason: "usual" };
}
