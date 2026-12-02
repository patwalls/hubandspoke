-- watch-the-moment: per week, clip-editor opens that were "peeks" (a never-opened idea — its clip_edits row created at the open —
-- closed within 3 min by another open, nothing saved) vs all opens, and the queue's ▶ preview opens / hand-offs to the editor.
WITH o AS (
  SELECT user_id, created_at, lead(created_at) OVER (PARTITION BY user_id ORDER BY created_at) AS nxt
  FROM usage_events WHERE screen = 'modal:clip-editor' AND created_at > now() - interval '42 days'
), tagged AS (
  SELECT o.*,
    EXISTS (SELECT 1 FROM clip_edits e WHERE e.created_by_user_id = o.user_id
            AND e.created_at BETWEEN o.created_at - interval '5 seconds' AND o.created_at + interval '20 seconds') AS new_idea,
    EXISTS (SELECT 1 FROM clip_edits e WHERE e.created_by_user_id = o.user_id AND e.revision > 1
            AND e.updated_at BETWEEN o.created_at AND coalesce(o.nxt, o.created_at + interval '1 hour')) AS saved
  FROM o
)
SELECT w.week,
  coalesce(t.opens, 0) AS editor_opens,
  coalesce(t.peeks, 0) AS peek_opens,
  coalesce(m.moment_open, 0) AS moment_open,
  coalesce(m.moment_people, 0) AS moment_people,
  coalesce(m.to_editor, 0) AS moment_to_editor
FROM (SELECT generate_series(date_trunc('week', now() - interval '35 days'), date_trunc('week', now()), interval '1 week') AS week) w
LEFT JOIN (
  SELECT date_trunc('week', created_at) AS week, count(*) AS opens,
         count(*) FILTER (WHERE new_idea AND NOT saved AND nxt - created_at < interval '3 minutes') AS peeks
  FROM tagged GROUP BY 1
) t ON t.week = w.week
LEFT JOIN (
  SELECT date_trunc('week', created_at) AS week,
         count(*) FILTER (WHERE screen = 'queue:moment:open') AS moment_open,
         count(DISTINCT user_id) FILTER (WHERE screen = 'queue:moment:open') AS moment_people,
         count(*) FILTER (WHERE screen = 'queue:moment:to-editor') AS to_editor
  FROM usage_events WHERE screen LIKE 'queue:moment:%' AND created_at > now() - interval '42 days' GROUP BY 1
) m ON m.week = w.week
ORDER BY w.week;
