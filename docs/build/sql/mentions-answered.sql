-- Mentions of someone else in post comments (30 d): how many the mentioned person replied to / acted on within 24 h. Project mentions-land (done-when read).
WITH m AS (
  SELECT c.id, c.content_item_id, c.user_id AS author, c.created_at,
         (regexp_match(c.body, 'data-id="([0-9a-f-]{36})"'))[1]::uuid AS mentioned
  FROM content_comments c
  WHERE c.created_at > now()-interval '30 days' AND c.notion_comment_id IS NULL
    AND c.body LIKE '%data-type="mention"%'
)
SELECT count(*) mentions,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM content_comments r WHERE r.content_item_id=m.content_item_id AND r.user_id=m.mentioned AND r.created_at>m.created_at AND r.created_at<m.created_at+interval '24 hours')) replied_24h,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM content_events e WHERE e.content_item_id=m.content_item_id AND e.user_id=m.mentioned AND e.created_at>m.created_at AND e.created_at<m.created_at+interval '24 hours')) acted_24h,
  count(DISTINCT mentioned) people_mentioned
FROM m WHERE mentioned IS NOT NULL AND mentioned <> author;
