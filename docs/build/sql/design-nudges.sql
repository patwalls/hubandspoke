-- Design nudges: which element field (x/y/w/h/style…) people change between
-- a design's exports, by format, counted over distinct designs. A field that
-- repeats with the SAME value on many designs is a template default to learn
-- (designs-right-first-export M3, dropped 2026-11-28: none did over 60 d).
-- Quick re-export pairs (< 30 min); for first→last export per design, swap lag()
-- for first_value() over the latest render.
WITH r AS (
  SELECT r.id, r.design_doc_id, r.created_at, r.doc,
         lag(r.doc) OVER w AS prev_doc, lag(r.created_at) OVER w AS prev_at
  FROM design_renders r
  WHERE r.created_at > now() - interval '60 days'
  WINDOW w AS (PARTITION BY r.design_doc_id ORDER BY r.created_at)
), pairs AS (
  SELECT * FROM r WHERE prev_doc IS NOT NULL AND created_at - prev_at < interval '30 min'
), els AS (
  SELECT p.design_doc_id, pg.ord AS page, e.value AS el, 'new' AS side
  FROM pairs p, jsonb_array_elements(p.doc->'pages') WITH ORDINALITY pg(value, ord), jsonb_array_elements(pg.value->'elements') e
  UNION ALL
  SELECT p.design_doc_id, pg.ord, e.value, 'old'
  FROM pairs p, jsonb_array_elements(p.prev_doc->'pages') WITH ORDINALITY pg(value, ord), jsonb_array_elements(pg.value->'elements') e
), m AS (
  SELECT n.design_doc_id, n.page, n.el->>'name' AS name, n.el->>'type' AS type, n.el AS nel, o.el AS oel
  FROM els n JOIN els o ON o.design_doc_id = n.design_doc_id AND o.page = n.page AND o.side='old' AND n.side='new' AND o.el->>'id' = n.el->>'id'
  WHERE n.el <> o.el
), f AS (
  SELECT m.design_doc_id, m.name, m.type, k.key, m.oel->k.key AS ov, m.nel->k.key AS nv
  FROM m, jsonb_each(m.nel) k WHERE (m.oel->k.key) IS DISTINCT FROM k.value AND k.key NOT IN ('id','spans','src')
)
SELECT pi.format, f.name, f.type, f.key, count(DISTINCT f.design_doc_id) AS docs, count(*) AS changes,
       string_agg(DISTINCT left(f.nv::text,40), ' | ') AS new_vals
FROM f JOIN design_docs d ON d.id = f.design_doc_id JOIN production_items pi ON pi.id = d.production_item_id
GROUP BY 1,2,3,4 HAVING count(DISTINCT f.design_doc_id) >= 2 ORDER BY docs DESC, changes DESC LIMIT 40;
