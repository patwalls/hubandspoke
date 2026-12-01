import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { pillarWins, PILLAR_WINS_WINDOW_DAYS, type PillarWin } from "./rule";

/**
 * The brand's published clips (items cut from a clip idea, tied to their long
 * video) in the last 90 days, by views → the videos whose clips win.
 * Same shape as docs/build/sql/pillar-wins.sql.
 */
export async function getPillarWins(brand: string): Promise<Record<string, PillarWin>> {
  const rows = (await db.execute(sql`
    SELECT pi.pillar_content_item_id AS pillar_id, pi.views
    FROM production_items pi
    WHERE pi.brand = ${brand}
      AND pi.status = 'Published'
      AND pi.deleted_at IS NULL
      AND pi.source_clip_idea_id IS NOT NULL
      AND pi.pillar_content_item_id IS NOT NULL
      AND pi.views IS NOT NULL
      AND COALESCE(pi.published_at, pi.published_date::timestamptz) > now() - make_interval(days => ${PILLAR_WINS_WINDOW_DAYS})
  `)) as unknown as Array<{ pillar_id: string; views: number | string }>;
  return pillarWins(rows.map((r) => ({ pillarId: r.pillar_id, views: Number(r.views) })));
}
