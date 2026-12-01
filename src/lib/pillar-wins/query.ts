import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { pillarWins, worthCutting, PILLAR_WINS_WINDOW_DAYS, type PillarWin, type WorthCutting } from "./rule";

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

/**
 * M4 (Monday email): the brand's winning videos that still have ideas waiting
 * in the queue ("suggested" clip ideas = the queue's Idea rows), biggest win
 * first.
 */
export async function getVideosWorthCutting(brand: string, limit: number): Promise<WorthCutting[]> {
  const wins = await getPillarWins(brand);
  const ids = Object.keys(wins);
  if (ids.length === 0) return [];
  const rows = (await db.execute(sql`
    SELECT p.id AS pillar_id, p.title,
           (SELECT count(*)::int FROM clip_ideas ci
             WHERE ci.source_production_item_id = p.id AND ci.status = 'suggested') AS ideas_left
    FROM production_items p
    WHERE p.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      AND p.deleted_at IS NULL
  `)) as unknown as Array<{ pillar_id: string; title: string | null; ideas_left: number | string }>;
  return worthCutting(
    wins,
    rows.map((r) => ({ pillarId: r.pillar_id, title: r.title, ideasLeft: Number(r.ideas_left) })),
    limit,
  );
}
