/**
 * The brand dashboard remembers a date range / interval you keep picking.
 *
 * Why: the dashboard opens on "Last 90 days · Weekly". A curator re-picks
 * "Last 7 days" + "Daily" on their first visit every day (dashboard:filter
 * marks, 7 of 7 days, 2026-11-23..29) — the same two clicks, daily.
 *
 * Why "on two different days" and not "your last pick": someone who opens
 * "Last 30 days" once to look something up shouldn't find the dashboard stuck
 * there tomorrow. A habit is the same value picked on two different days with
 * no other pick of that filter in between. Picking the default again (or
 * anything else) forgets it, so the way out is the pill people already use.
 *
 * Stored per browser in localStorage (no account setting, no migration).
 * Only rolling presets are remembered for the range ("7d", "30d", …) — never
 * absolute dates, so "Last 7 days" tomorrow means tomorrow's last 7 days.
 */

export type HabitKey = "range" | "viewType";

export interface Habit {
  value: string;
  /** yyyy-MM-dd of the first pick in this run of the same value. */
  firstDay: string;
  /** yyyy-MM-dd of the latest pick. */
  lastDay: string;
}

export type ViewHabits = Partial<Record<HabitKey, Habit>>;

export const VIEW_HABITS_STORAGE_KEY = "hubspoke:dashboard:viewHabits";

/**
 * Record that the person picked `value` for `key` on `day`.
 * `value === null` (a custom range, nothing rememberable) or the default
 * value forgets the habit.
 */
export function recordPick(
  habits: ViewHabits,
  key: HabitKey,
  value: string | null,
  defaultValue: string,
  day: string,
): ViewHabits {
  const next: ViewHabits = { ...habits };
  if (value === null || value === defaultValue) {
    delete next[key];
    return next;
  }
  const prev = habits[key];
  next[key] =
    prev && prev.value === value
      ? { value, firstDay: prev.firstDay, lastDay: day > prev.lastDay ? day : prev.lastDay }
      : { value, firstDay: day, lastDay: day };
  return next;
}

/** The values to open the dashboard on: habits picked on ≥2 different days. */
export function habitsToRestore(habits: ViewHabits): Partial<Record<HabitKey, string>> {
  const out: Partial<Record<HabitKey, string>> = {};
  for (const key of ["range", "viewType"] as const) {
    const h = habits[key];
    if (h && h.firstDay !== h.lastDay) out[key] = h.value;
  }
  return out;
}

/** Parse what localStorage held; anything malformed reads as no habits. */
export function parseHabits(raw: string | null): ViewHabits {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object") return {};
    const out: ViewHabits = {};
    for (const key of ["range", "viewType"] as const) {
      const h = (v as Record<string, unknown>)[key] as Partial<Habit> | undefined;
      if (
        h &&
        typeof h.value === "string" &&
        typeof h.firstDay === "string" &&
        typeof h.lastDay === "string"
      ) {
        out[key] = { value: h.value, firstDay: h.firstDay, lastDay: h.lastDay };
      }
    }
    return out;
  } catch {
    return {};
  }
}
