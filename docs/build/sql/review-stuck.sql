-- Review stuck (project review-doesnt-wait): posts in Review right now, by brand and how long
-- since they last changed. Pairs with review-dwell.sql. Team totals only.
SELECT b.slug AS brand,
       count(*) AS in_review_now,
       count(*) FILTER (WHERE pi.updated_at > now() - interval '1 day') AS under_1d,
       count(*) FILTER (WHERE pi.updated_at <= now() - interval '1 day' AND pi.updated_at > now() - interval '3 days') AS d1_3,
       count(*) FILTER (WHERE pi.updated_at <= now() - interval '3 days' AND pi.updated_at > now() - interval '14 days') AS d3_14,
       count(*) FILTER (WHERE pi.updated_at <= now() - interval '14 days') AS over_14d
  FROM production_items pi
  LEFT JOIN accounts a ON a.id = pi.account_id
  LEFT JOIN brands b ON b.id = a.brand_id
 WHERE pi.status = 'Review'
 GROUP BY 1
 ORDER BY 2 DESC;
