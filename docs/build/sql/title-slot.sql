-- hooks-learn M4 / titles-learn M1: on formats whose look has a title slot, do
-- editors keep the title we put in it, or still hide it and add their own
-- title layers? Split by writer version (hook-v8 = learns from the titles
-- that shipped). Edited clips of ideas with an on-screen title, by whether
-- the editor added generic text layers beyond the look's (added_titles > 0 =
-- rebuilt by hand) and whether the slot still shows the AI title.
SELECT pi.brand, ci.target_format,
       regexp_replace(ci.generated_by, '^.*(hook-v[0-9]+).*$', '\1') AS writer,
       ce.updated_at >= '2026-12-03' AS after_m4,
       count(*) AS edited,
       count(*) FILTER (WHERE added.n > 0) AS rebuilt_by_hand,
       count(*) FILTER (WHERE kept.n > 0) AS kept_ai_title_visible
FROM clip_edits ce
JOIN clip_ideas ci ON ci.id = ce.clip_idea_id
JOIN production_items pi ON pi.id = ci.source_production_item_id
JOIN formats f ON f.brand = pi.brand AND f.name = ci.target_format
CROSS JOIN LATERAL (
  SELECT count(*) AS n FROM jsonb_array_elements(ce.doc->'layers') l
  WHERE l->>'type' = 'text' AND l->>'role' = 'generic' AND (l->>'visible')::bool
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(f.clip_template->'layers') t WHERE t->>'id' = l->>'id')
) added
CROSS JOIN LATERAL (
  SELECT count(*) AS n FROM jsonb_array_elements(ce.doc->'layers') l
  WHERE l->>'type' = 'text' AND (l->>'visible')::bool AND l->>'text' = ci.on_screen_title
) kept
WHERE ci.on_screen_title IS NOT NULL AND ce.revision > 1
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4;
