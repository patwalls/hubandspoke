-- Posts still saved with a share-sheet short link (one-post-one-row M3).
-- done-when: no tiktok.com/t / lnkd.in row older than a day keeps a short link with no
-- platform_content_id (the sync sweep follows them every TikTok / LinkedIn sync).
SELECT post_type,
       count(*) AS short_links,
       count(*) FILTER (WHERE published_at < now() - interval '1 day') AS older_than_a_day,
       max(published_at)::date AS newest
  FROM production_items
 WHERE deleted_at IS NULL
   AND platform_content_id IS NULL
   AND post_type IN ('tiktok', 'linkedin')
   AND published_link ~* '(tiktok\.com/t/|vm\.tiktok\.com/|vt\.tiktok\.com/|lnkd\.in/)'
 GROUP BY 1
 ORDER BY 1;
