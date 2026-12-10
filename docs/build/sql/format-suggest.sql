-- Did the post page's format suggestion (2026-12-10) and the bulk Suggest formats
-- review (formats:suggest:*, M3) replace hand format picks? Bulk accepts are
-- logged as a person's edit too: read them with the formats:suggest:accept marks.
-- Per ISO week: the suggestion's marks (shown / apply, by reason) next to formats
-- people set by hand on an empty field (hand:filled-empty) or changed (hand:changed).
SELECT to_char(created_at, 'IYYY-"W"IW') AS wk, screen AS what,
       count(*) AS n, count(DISTINCT user_id) AS people
FROM usage_events
WHERE (screen LIKE 'content:format-suggest:%' OR screen LIKE 'formats:suggest:%') AND created_at > now() - interval '60 days'
GROUP BY 1, 2
UNION ALL
SELECT to_char(created_at, 'IYYY-"W"IW'),
       CASE WHEN payload->>'from' IS NULL THEN 'hand:filled-empty' ELSE 'hand:changed' END,
       count(*), count(DISTINCT user_id)
FROM content_events
WHERE event_type = 'content_changed' AND user_id IS NOT NULL
  AND payload->'target'->>'field' = 'format' AND payload->>'to' IS NOT NULL
  AND created_at > now() - interval '60 days'
GROUP BY 1, 2
ORDER BY 1 DESC, 2
