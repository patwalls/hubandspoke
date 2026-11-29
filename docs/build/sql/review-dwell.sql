-- Review dwell (project review-doesnt-wait): how long finished posts sit in Review.
-- Part 1, weekly: every entry into Review in the last 8 weeks, when it left and where to.
-- Part 2 (review-stuck.sql): posts still in Review, by how long. Team totals only.
WITH ins AS (
  SELECT e.content_item_id, e.created_at AS t_in
    FROM content_events e
   WHERE e.event_type = 'status_change' AND e.payload->>'to' = 'Review'
     AND e.created_at > now() - interval '56 days'
), outs AS (
  SELECT i.content_item_id, i.t_in, o.created_at AS t_out, o.payload->>'to' AS dest
    FROM ins i
    LEFT JOIN LATERAL (
      SELECT created_at, payload FROM content_events o
       WHERE o.content_item_id = i.content_item_id AND o.event_type = 'status_change'
         AND o.payload->>'from' = 'Review' AND o.created_at > i.t_in
       ORDER BY o.created_at LIMIT 1
    ) o ON true
)
SELECT date_trunc('week', t_in)::date AS week,
       count(*) AS entered,
       count(t_out) AS left_review,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM t_out - t_in) / 3600))::numeric, 1) AS p50_h,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM t_out - t_in) / 3600))::numeric, 1) AS p90_h,
       count(*) FILTER (WHERE dest = 'Published') AS to_published,
       count(*) FILTER (WHERE dest = 'Ready To Publish') AS to_rtp,
       count(*) FILTER (WHERE dest = 'Scheduled') AS to_scheduled,
       count(*) FILTER (WHERE t_out - t_in > interval '24 hours') AS over_24h
  FROM outs
 GROUP BY 1
 ORDER BY 1 DESC;
