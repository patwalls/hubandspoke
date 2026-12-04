/**
 * The Formats list you opened a format from, remembered for the format page.
 *
 * People survey formats one at a time: open a format, read it, go back to the
 * list, open the next. So when a format is opened from the list, the list's
 * rows (in the order on screen, after filters and sort) are kept in
 * sessionStorage (tab-scoped) and the format page shows "3 of 18 ‹ ›" beside
 * its back link, with j / k. Same idea as the post page's run over the In
 * Production / Content lists (src/lib/production/run.ts), kept separate so
 * opening a format never replaces the post run (and vice versa).
 */
export const FORMAT_RUN_KEY = "hs:format-run";
export const FORMAT_RUN_MAX_AGE_MS = 3 * 60 * 60 * 1000;
/** A brand has a few dozen formats; the cap only keeps a bad write small. */
export const FORMAT_RUN_MAX_ROWS = 500;

export interface FormatRunRow {
  id: string;
  name: string;
}

export interface FormatRun {
  brand: string;
  rows: FormatRunRow[];
  at: number;
}

export interface FormatRunPosition {
  /** 1-based, for "3 of 18". */
  index: number;
  total: number;
  prev: FormatRunRow | null;
  next: FormatRunRow | null;
}

export function encodeFormatRun(run: Omit<FormatRun, "at">, now: number): string {
  return JSON.stringify({ brand: run.brand, rows: run.rows.slice(0, FORMAT_RUN_MAX_ROWS), at: now } satisfies FormatRun);
}

/** The remembered run, or null when missing, malformed, stale or from another brand. */
export function decodeFormatRun(raw: string | null, brand: string, now: number): FormatRun | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<FormatRun>;
    if (typeof v.at !== "number" || now - v.at > FORMAT_RUN_MAX_AGE_MS || now < v.at) return null;
    if (v.brand !== brand || !Array.isArray(v.rows)) return null;
    const rows = v.rows.filter(
      (r): r is FormatRunRow => !!r && typeof r.id === "string" && typeof r.name === "string",
    );
    return { brand: v.brand, rows, at: v.at };
  } catch {
    return null;
  }
}

/** Where `formatId` sits in the run, or null when it isn't in it (opened
 *  from somewhere else: a link on a post, a parent → child hop) or the list
 *  had a single row. */
export function positionInFormatRun(run: FormatRun | null, formatId: string): FormatRunPosition | null {
  if (!run || run.rows.length < 2) return null;
  const i = run.rows.findIndex((r) => r.id === formatId);
  if (i < 0) return null;
  return {
    index: i + 1,
    total: run.rows.length,
    prev: run.rows[i - 1] ?? null,
    next: run.rows[i + 1] ?? null,
  };
}

export function rememberFormatRun(run: Omit<FormatRun, "at">): void {
  try {
    window.sessionStorage.setItem(FORMAT_RUN_KEY, encodeFormatRun(run, Date.now()));
  } catch {
    // Private mode / storage full: the format page just shows no stepper.
  }
}

export function readFormatRun(brand: string): FormatRun | null {
  try {
    return decodeFormatRun(window.sessionStorage.getItem(FORMAT_RUN_KEY), brand, Date.now());
  } catch {
    return null;
  }
}
