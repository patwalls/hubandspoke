/**
 * "Today so far vs a usual day by now" — the brand dashboard's Production
 * tile line (day-so-far M1).
 *
 * Why: a curator opens the dashboard many times a day and re-picks
 * Last 7 days + Daily to read how many posts went out today against the
 * last few days. This answers it on the tile: posts published since local
 * midnight, against the median of the same weekday over the last
 * `SAME_DAYS` weeks counted up to the same local time of day. No goal to
 * set — the brand's own history is the bar.
 *
 * Pure: the route feeds it publish times (epoch ms) and the browser's
 * `Date#getTimezoneOffset()` (minutes, positive west of UTC), so "today"
 * is the person's day, not the server's UTC day.
 */

/** How many past same-weekdays make the "usual". */
export const SAME_DAYS = 4;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TZ_OFFSET = 14 * 60;

export interface DayPace {
  /** Published since local midnight, up to now. */
  today: number;
  /** Median of the past SAME_DAYS same weekdays, midnight → same time of day. */
  usualByNow: number;
  /** Each past same weekday's count by this time, newest first (tooltip). */
  pastDays: number[];
  /**
   * Per post type (day-so-far M2: the hover answers "which platform is
   * behind"). Only types posted today or on a usual day by now; most today
   * first. Each `usualByNow` is that type's own median, so they need not add
   * up to the total's.
   */
  platforms?: PlatformPace[];
}

export interface PlatformPace {
  postType: string;
  today: number;
  usualByNow: number;
}

/** A tz offset we trust: whole minutes within ±14 h, else UTC. */
export function clampTzOffset(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || Math.abs(n) > MAX_TZ_OFFSET) return 0;
  return n;
}

/** Local midnight (as epoch ms) of the day containing `now` in that tz. */
export function localMidnight(now: number, tzOffsetMinutes: number): number {
  const shift = tzOffsetMinutes * 60 * 1000;
  const local = now - shift; // wall clock as if it were UTC
  return local - (((local % DAY_MS) + DAY_MS) % DAY_MS) + shift;
}

/** The earliest publish time the pace needs (query lower bound). */
export function windowStart(now: number, tzOffsetMinutes: number): number {
  return localMidnight(now, tzOffsetMinutes) - SAME_DAYS * 7 * DAY_MS;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export function dayPace(times: number[], now: number, tzOffsetMinutes: number): DayPace {
  const midnight = localMidnight(now, tzOffsetMinutes);
  const sinceMidnight = now - midnight;
  const countIn = (from: number, to: number) => times.filter((t) => t >= from && t <= to).length;
  const pastDays: number[] = [];
  for (let w = 1; w <= SAME_DAYS; w++) {
    const start = midnight - w * 7 * DAY_MS;
    pastDays.push(countIn(start, start + sinceMidnight));
  }
  return { today: countIn(midnight, now), usualByNow: median(pastDays), pastDays };
}

/** A publish time and what kind of post it was (`production_items.post_type`). */
export interface TypedTime {
  t: number;
  postType: string | null;
}

/** dayPace for the whole brand plus the same split by post type. */
export function dayPaceByPlatform(rows: TypedTime[], now: number, tzOffsetMinutes: number): DayPace {
  const total = dayPace(rows.map((r) => r.t), now, tzOffsetMinutes);
  const byType = new Map<string, number[]>();
  for (const r of rows) {
    const key = r.postType ?? "other";
    const list = byType.get(key) ?? [];
    list.push(r.t);
    byType.set(key, list);
  }
  const platforms: PlatformPace[] = [];
  for (const [postType, times] of byType) {
    const p = dayPace(times, now, tzOffsetMinutes);
    if (p.today === 0 && p.usualByNow === 0) continue;
    platforms.push({ postType, today: p.today, usualByNow: p.usualByNow });
  }
  platforms.sort(
    (a, b) => b.today - a.today || b.usualByNow - a.usualByNow || a.postType.localeCompare(b.postType),
  );
  return { ...total, platforms };
}
