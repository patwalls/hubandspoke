-- Queue waypoint hops (queue-tabs-from-anywhere M0): a /[brand]/queue (All tab) view followed by
-- a specific queue tab by the same person within 20 s = the All tab used only as a waypoint.
-- 14 days, per person (first names only) and per tab they were heading to.
WITH v AS (
  SELECT user_id, screen, created_at,
         lead(screen)     OVER w AS next_screen,
         lead(created_at) OVER w AS next_at
    FROM usage_events
   WHERE kind = 'view' AND created_at > now() - interval '14 days'
  WINDOW w AS (PARTITION BY user_id ORDER BY created_at)
)
SELECT split_part(u.name, ' ', 1) AS who,
       count(*) FILTER (WHERE v.screen = '/[brand]/queue') AS all_tab_opens,
       count(*) FILTER (WHERE v.screen = '/[brand]/queue'
                          AND v.next_screen LIKE '/[brand]/queue/%'
                          AND v.next_at - v.created_at < interval '20 seconds') AS waypoint_hops,
       count(*) FILTER (WHERE v.screen LIKE '/[brand]/queue/%') AS tab_opens,
       string_agg(DISTINCT split_part(v.next_screen, '?', 1), ', ')
         FILTER (WHERE v.screen = '/[brand]/queue'
                   AND v.next_screen LIKE '/[brand]/queue/%'
                   AND v.next_at - v.created_at < interval '20 seconds') AS heading_to
  FROM v JOIN users u ON u.id = v.user_id
 WHERE v.screen LIKE '/[brand]/queue%'
 GROUP BY 1
 ORDER BY waypoint_hops DESC;
