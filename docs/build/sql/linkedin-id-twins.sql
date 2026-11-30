-- LinkedIn posts still counted twice (one-post-one-row M5 done-when read).
-- A pasted row's share/ugcPost id and a live sync-made row's activity id made within 60 s
-- of each other are one post (id >> 22 = ms; 179/179 judged the same on 2026-11-30, nothing
-- between 11 s and 6 min). Beats sync-twins.sql's ±30 min publish window for LinkedIn,
-- which counts neighbouring posts as twins.
-- done-when: twins = 0 beyond the newest sync (each sync folds up to 40).
WITH q AS (
  SELECT id, account_id, status, published_at,
         (regexp_match(published_link, '(?:urn(?::|%3A)li(?::|%3A)(?:share|ugcPost)(?::|%3A)|-(?:share|ugcPost)-)(\d{15,20})'))[1]::numeric AS pid
    FROM production_items
   WHERE post_type = 'linkedin' AND deleted_at IS NULL
     AND created_via IS DISTINCT FROM 'sync:account-content'),
s AS (
  SELECT id, account_id, platform_content_id::numeric AS sid
    FROM production_items
   WHERE post_type = 'linkedin' AND deleted_at IS NULL
     AND created_via = 'sync:account-content' AND platform_content_id ~ '^\d{15,20}$')
SELECT date_trunc('week', q.published_at)::date AS week,
       count(DISTINCT q.id) FILTER (WHERE q.pid IS NOT NULL) AS pasted_with_id,
       count(DISTINCT q.id) FILTER (WHERE s.id IS NOT NULL) AS still_twinned,
       count(DISTINCT q.id) FILTER (WHERE s.id IS NOT NULL AND q.status IS DISTINCT FROM 'Published') AS twinned_not_published
  FROM q
  LEFT JOIN s ON s.account_id = q.account_id
             AND abs(floor(s.sid / 4194304) - floor(q.pid / 4194304)) <= 60000
 WHERE q.published_at > now() - interval '35 days'
 GROUP BY 1
 ORDER BY 1 DESC;
