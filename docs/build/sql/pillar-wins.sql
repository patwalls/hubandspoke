-- clips-win-by-video: per brand, the published-clip "usual" (median views, 90 d) and how many
-- long videos' clips beat it by 1.5x (the queue chip), and how many of those still have open ideas.
WITH c AS (SELECT p.brand, p.pillar_content_item_id pid, p.views FROM production_items p
  WHERE p.source_clip_idea_id IS NOT NULL AND p.pillar_content_item_id IS NOT NULL AND p.status='Published' AND p.deleted_at IS NULL
    AND p.views IS NOT NULL AND COALESCE(p.published_at, p.published_date::timestamptz) > now()-interval '90 days'),
u AS (SELECT brand, count(*) n, percentile_cont(0.5) WITHIN GROUP (ORDER BY views) usual FROM c GROUP BY 1),
pl AS (SELECT brand, pid, count(*) n, percentile_cont(0.5) WITHIN GROUP (ORDER BY views) med FROM c GROUP BY 1,2)
SELECT u.brand, u.n clips, u.usual::int, count(pl.*) pillars, count(*) FILTER (WHERE pl.med >= 1.5*u.usual) wins,
  count(*) FILTER (WHERE pl.med >= 1.5*u.usual AND EXISTS (SELECT 1 FROM clip_ideas ci WHERE ci.source_production_item_id=pl.pid AND ci.status='suggested')) wins_with_open
FROM u JOIN pl USING (brand) WHERE u.n >= 10 GROUP BY 1,2,3 ORDER BY 2 DESC;

-- Landed? The chip's marks since it shipped.
SELECT screen, count(*), count(DISTINCT user_id) people FROM usage_events
WHERE screen LIKE 'queue:pillar-wins:%' GROUP BY 1;

-- M4: the Monday email's "videos still worth cutting" per brand (getVideosWorthCutting): winning
-- videos with suggested ideas left, biggest win first, top 3.
WITH c AS (SELECT p.brand, p.pillar_content_item_id pid, p.views FROM production_items p
  WHERE p.source_clip_idea_id IS NOT NULL AND p.pillar_content_item_id IS NOT NULL AND p.status='Published' AND p.deleted_at IS NULL
    AND p.views IS NOT NULL AND COALESCE(p.published_at, p.published_date::timestamptz) > now()-interval '90 days'),
u AS (SELECT brand, count(*) n, percentile_cont(0.5) WITHIN GROUP (ORDER BY views) usual FROM c GROUP BY 1),
w AS (SELECT c.brand, c.pid, percentile_cont(0.5) WITHIN GROUP (ORDER BY c.views) / max(u.usual) ratio FROM c JOIN u USING (brand)
  WHERE u.n >= 10 AND u.usual > 0 GROUP BY 1,2),
r AS (SELECT w.brand, left(v.title,50) title, round(w.ratio::numeric,1) ratio,
  (SELECT count(*) FROM clip_ideas ci WHERE ci.source_production_item_id=w.pid AND ci.status='suggested') ideas_left,
  row_number() OVER (PARTITION BY w.brand ORDER BY w.ratio DESC) rn
  FROM w JOIN production_items v ON v.id=w.pid AND v.deleted_at IS NULL WHERE w.ratio >= 1.5
    AND EXISTS (SELECT 1 FROM clip_ideas ci WHERE ci.source_production_item_id=w.pid AND ci.status='suggested'))
SELECT * FROM (SELECT brand, title, ratio, ideas_left, row_number() OVER (PARTITION BY brand ORDER BY ratio DESC, ideas_left DESC) k FROM r) x
WHERE k <= 3 ORDER BY brand, k;

-- M2/M3 landed? Filter + Clip ideas line marks.
SELECT screen, count(*), count(DISTINCT user_id) people FROM usage_events
WHERE screen IN ('queue:pillar-wins:filter', 'content:pillar-wins:shown') GROUP BY 1;
