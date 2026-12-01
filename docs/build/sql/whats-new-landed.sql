-- Did the "New" pills land? (whats-new-in-place done-when)
-- Per pill card: visits it was shown on, by how many people, and how many of
-- those sightings were followed by the control's own mark within the same
-- visit (10 min, matching HINT_SIGHTING_GAP_MS), plus the control's uses
-- since the pill shipped by anyone. Add a row to `pill` when a new
-- HINT_CARDS entry (src/lib/whats-new/hint-ids.ts) gets a pill.
-- Done-when: control used by >=3 people within 14 d, and used_same_visit
-- >= 25% of shown.
WITH pill(card_id, control, pill_from) AS (
  VALUES
    -- Quick review label + its pill folded 2026-12-01 (idea 7bd3a3): 14 shown / 6 people / 0 used.
    ('2026-11-21-peek-approve',        'production:peek:quick-review', timestamptz '2026-11-29 19:55'),
    ('2026-11-22-publish-kit-on-post', 'content:caption-copied',       timestamptz '2026-11-30 00:22')
),
shown AS (
  SELECT p.card_id, p.control, e.user_id, e.created_at
  FROM pill p
  JOIN usage_events e ON e.screen = 'whats-new:pill:' || p.card_id
)
SELECT p.card_id,
       p.control,
       (SELECT count(*) FROM shown s WHERE s.card_id = p.card_id) AS shown,
       (SELECT count(DISTINCT s.user_id) FROM shown s WHERE s.card_id = p.card_id) AS shown_people,
       (SELECT count(*) FROM shown s
         WHERE s.card_id = p.card_id
           AND EXISTS (SELECT 1 FROM usage_events u
                        WHERE u.user_id = s.user_id AND u.screen = s.control
                          AND u.created_at BETWEEN s.created_at AND s.created_at + interval '10 minutes')) AS used_same_visit,
       (SELECT count(*) FROM usage_events u WHERE u.screen = p.control AND u.created_at >= p.pill_from) AS control_uses,
       (SELECT count(DISTINCT u.user_id) FROM usage_events u WHERE u.screen = p.control AND u.created_at >= p.pill_from) AS control_people,
       (SELECT count(*) FROM usage_events u WHERE u.screen = 'whats-new:click:' || p.card_id) AS popup_clicks_ever
FROM pill p
ORDER BY p.pill_from;
