-- Posts counted twice: a row a person published (pasted link) plus a second row the account sync
-- added for the same post, same account + post type, published within 30 minutes of each other.
-- one-post-one-row done-when: after the 2026-11-30 fix, pasted LinkedIn/Facebook/TikTok posts with a twin < 5%.
SELECT q.post_type,
       date_trunc('week', q.published_at)::date AS week,
       count(*) AS pasted_published,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM production_items s
          WHERE s.account_id = q.account_id AND s.post_type = q.post_type
            AND s.created_via = 'sync:account-content' AND s.deleted_at IS NULL AND s.id <> q.id
            AND s.published_at BETWEEN q.published_at - interval '30 minutes' AND q.published_at + interval '30 minutes'
       )) AS with_sync_twin
  FROM production_items q
 WHERE q.created_via IS DISTINCT FROM 'sync:account-content'
   AND q.deleted_at IS NULL
   AND q.status = 'Published'
   AND q.account_id IS NOT NULL
   AND q.published_at > now() - interval '35 days'
   AND q.post_type IN ('linkedin', 'facebook_post', 'tiktok', 'instagram_reel', 'youtube_shorts')
 GROUP BY 1, 2
 ORDER BY 1, 2 DESC;
