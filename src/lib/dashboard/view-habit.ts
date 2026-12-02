/**
 * The brand dashboard remembers a date range / interval you keep picking.
 *
 * Why: the dashboard opens on "Last 90 days · Weekly". A curator re-picks
 * "Last 7 days" + "Daily" on their first visit every day (dashboard:filter
 * marks, 7 of 7 days, 2026-11-23..29) — the same two clicks, daily.
 *
 * The rule (v2, 2026-12-02): only the FIRST pick of each filter in a visit
 * counts — that is the view the person wanted when they arrived. Later picks
 * in the same visit are exploring ("what did the last 30 days look like?")
 * and say nothing about tomorrow. Per filter we keep the days each value was
 * that first pick, over the last 14 days; the value picked first on the most
 * days (≥2) is restored. Picking the default first on more days wins it back.
 *
 * v1 kept one run ("same value, two days, no other pick in between") and any
 * look at another range or interval wiped it: in its first three days it
 * restored the view once while the curator re-picked 7d + Daily on 4 visits.
 *
 * Stored per browser in localStorage (no account setting, no migration).
 * Only rolling presets are remembered for the range ("7d", "30d", …) — never
 * absolute dates, so "Last 7 days" tomorrow means tomorrow's last 7 days.
 * A custom range is recorded as `custom` and never restored.
 */

export type HabitKey = "range" | "viewType";

/** value → the yyyy-MM-dd days it was the visit's first pick. */
export type Habit = Record<string, string[]>;

export type ViewHabits = Partial<Record<HabitKey, Habit>>;

export const VIEW_HABITS_STORAGE_KEY = "hubspoke:dashboard:viewHabits";

/** How far back a first pick still counts. */
export const HABIT_WINDOW_DAYS = 14;

/** A range that isn't a rolling preset: counted, never restored. */
export const CUSTOM = "custom";

const HABIT_KEYS = ["range", "viewType"] as const;

function cutoffDay(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - HABIT_WINDOW_DAYS);
  return d.toISOString().slice(0, 10);
}

function prune(h: Habit, today: string): Habit {
  const cut = cutoffDay(today);
  const out: Habit = {};
  for (const [value, days] of Object.entries(h)) {
    const kept = days.filter((d) => d > cut);
    if (kept.length) out[value] = kept;
  }
  return out;
}

/**
 * Record that the person's first pick of `key` this visit was `value` on
 * `day`. `value === null` (a custom range) is recorded as `custom`. Call it
 * once per filter per visit — later picks in the same visit are exploring.
 */
export function recordPick(
  habits: ViewHabits,
  key: HabitKey,
  value: string | null,
  day: string,
): ViewHabits {
  const v = value ?? CUSTOM;
  const h = prune(habits[key] ?? {}, day);
  const days = h[v] ?? [];
  h[v] = days.includes(day) ? days : [...days, day];
  return { ...habits, [key]: h };
}

/**
 * The values to open the dashboard on: per filter, the value that was the
 * first pick on the most days in the window (≥2 days). Ties go to the value
 * picked most recently. Nothing when that value is the default or custom.
 */
export function habitsToRestore(
  habits: ViewHabits,
  today: string,
  defaults: Record<HabitKey, string>,
): Partial<Record<HabitKey, string>> {
  const out: Partial<Record<HabitKey, string>> = {};
  for (const key of HABIT_KEYS) {
    const h = prune(habits[key] ?? {}, today);
    let best: { value: string; n: number; last: string } | null = null;
    for (const [value, days] of Object.entries(h)) {
      const n = days.length;
      const last = days.reduce((a, b) => (b > a ? b : a), "");
      if (!best || n > best.n || (n === best.n && last > best.last)) best = { value, n, last };
    }
    if (best && best.n >= 2 && best.value !== defaults[key] && best.value !== CUSTOM) {
      out[key] = best.value;
    }
  }
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse what localStorage held; anything malformed reads as no habits.
 * v1 entries (`{ value, firstDay, lastDay }`) carry over as that value
 * picked on those days.
 */
export function parseHabits(raw: string | null): ViewHabits {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object") return {};
    const out: ViewHabits = {};
    for (const key of HABIT_KEYS) {
      const h = (v as Record<string, unknown>)[key];
      if (!h || typeof h !== "object") continue;
      const legacy = h as { value?: unknown; firstDay?: unknown; lastDay?: unknown };
      if (typeof legacy.value === "string") {
        const days = [legacy.firstDay, legacy.lastDay].filter(
          (d): d is string => typeof d === "string" && DAY.test(d),
        );
        if (days.length) out[key] = { [legacy.value]: [...new Set(days)] };
        continue;
      }
      const habit: Habit = {};
      for (const [value, days] of Object.entries(h as Record<string, unknown>)) {
        if (!Array.isArray(days)) continue;
        const ok = days.filter((d): d is string => typeof d === "string" && DAY.test(d));
        if (ok.length) habit[value] = [...new Set(ok)];
      }
      if (Object.keys(habit).length) out[key] = habit;
    }
    return out;
  } catch {
    return {};
  }
}
