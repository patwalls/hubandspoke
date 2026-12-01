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
