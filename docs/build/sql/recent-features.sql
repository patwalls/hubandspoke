-- Features shipped 11-19..11-27 that had 0 uses (idea 7bd3a3, project
-- recent-features-earn-it). One row per control: its marks since its way in
-- last changed, and the verdict the rule gives.
-- Rule: a control on a daily screen earns its place at >= 3 people in the last
-- 7 days once its way in has had 7 days (judge_from). Under that → fold it
-- behind its screen's ⋯ or list it in docs/features.md → Planned removal
-- (removal is Pat's call). `exempt` rows aren't judged by use: an off switch
-- or a default that does the job is working when nobody touches it.
WITH c(control, mark_like, screen, way_in_from, judge_from, note) AS (
  VALUES
    ('Row peek (eye / Space)',       'production:peek%',              'In Production',   timestamptz '2026-11-21', date '2026-12-07', 'Quick review label folded 12-01: Review is cleared on the post page'),
    ('Download all slides',          'media:download-all',            'post page',       timestamptz '2026-11-28', date '2026-12-07', 'moved into the slide hover overlay 11-28'),
    ('Compare brands link',          'dashboard:compare-brands:open', 'dashboard',       timestamptz '2026-12-02', date '2026-12-09', 'never shown on MATG until #284 (12-01)'),
    ('Brand pace strip',             'all:brand-pace:open',           '/all',            timestamptz '2026-12-02', date '2026-12-09', 'way in = Compare brands link'),
    ('Cmd+K search',                 'search:open',                   'every page',      timestamptz '2026-11-21', date '2026-12-07', 'keyboard only, no visible control'),
    ('Queue "Show older"',           'queue:age:older',               'queue',           timestamptz '2026-11-22', NULL::date,        'exempt: the recent-only default is the feature'),
    ('Winners email off switch',     'winners-email%',                '/winners-email',  timestamptz '2026-11-26', NULL::date,        'exempt: 0 = nobody turned it off'),
    ('Editor pill counts',           'production:editor-filter:%',    'In Production',   timestamptz '2026-11-21', NULL::date,        'exempt: the count is read, not clicked; pill predates it')
)
SELECT c.control, c.screen,
       (SELECT count(*) FROM usage_events u WHERE u.screen LIKE c.mark_like) AS uses_ever,
       (SELECT count(*) FROM usage_events u WHERE u.screen LIKE c.mark_like AND u.created_at >= c.way_in_from) AS uses_since_way_in,
       (SELECT count(DISTINCT u.user_id) FROM usage_events u WHERE u.screen LIKE c.mark_like AND u.created_at >= now() - interval '7 days') AS people_7d,
       c.judge_from,
       CASE
         WHEN c.judge_from IS NULL THEN 'exempt'
         WHEN current_date < c.judge_from THEN 'wait'
         WHEN (SELECT count(DISTINCT u.user_id) FROM usage_events u WHERE u.screen LIKE c.mark_like AND u.created_at >= now() - interval '7 days') >= 3 THEN 'keep'
         ELSE 'fold or list'
       END AS verdict,
       c.note
FROM c
ORDER BY c.judge_from NULLS LAST, c.control;
