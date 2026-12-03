import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dayPaceByPlatform, windowStart, type DayPace } from "./pace";

/**
 * Today so far vs a usual day by now for one brand (or `all`), in total and
 * per post type. Same counting
 * rules as the Production tile's week-over-week badge
 * (`getWeekOverWeekComparison` in src/lib/db/queries.ts): Published, not
 * deleted, by published_at (falling back to published_date).
 */
export async function getDayPace(
  brand: string,
  tzOffsetMinutes: number,
  now: Date = new Date(),
): Promise<DayPace> {
  const from = new Date(windowStart(now.getTime(), tzOffsetMinutes)).toISOString();
  const brandFilter = brand === "all" ? sql`true` : sql`pi.brand = ${brand}`;
  const rows = (await db.execute(sql`
    SELECT (EXTRACT(EPOCH FROM COALESCE(pi.published_at, pi.published_date::timestamptz)) * 1000)::bigint AS t,
           pi.post_type
    FROM production_items pi
    WHERE ${brandFilter}
      AND pi.status = 'Published'
      AND pi.deleted_at IS NULL
      AND COALESCE(pi.published_at, pi.published_date::timestamptz) >= ${from}::timestamptz
      AND COALESCE(pi.published_at, pi.published_date::timestamptz) <= ${now.toISOString()}::timestamptz
  `)) as unknown as Array<{ t: string | number; post_type: string | null }>;
  return dayPaceByPlatform(
    rows.map((r) => ({ t: Number(r.t), postType: r.post_type })),
    now.getTime(),
    tzOffsetMinutes,
  );
}
