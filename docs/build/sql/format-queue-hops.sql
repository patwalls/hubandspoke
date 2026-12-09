-- Format page <-> Queue hops within 3 minutes, last 14 days (format-opens-its-queue).
-- Plus the link's own mark. Shape only; rows never leave the notebook.
with v as (
  select user_id, screen, created_at,
         lead(screen) over w nxt, lead(created_at) over w nxt_at
  from usage_events where kind = 'view' and created_at > now() - interval '14 days'
  window w as (partition by user_id order by created_at))
select screen, case when nxt like '/[brand]/queue%' then 'queue' else nxt end as nxt,
       count(*) as hops, count(distinct user_id) as people
from v
where nxt_at - created_at < interval '3 minutes'
  and ((screen = '/[brand]/formats/[id]' and nxt like '/[brand]/queue%')
    or (screen like '/[brand]/queue%' and nxt in ('/[brand]/formats', '/[brand]/formats/[id]')))
group by 1, 2
union all
select 'formats:open-queue-tab', null, count(*), count(distinct user_id)
from usage_events where screen = 'formats:open-queue-tab' and created_at > now() - interval '14 days'
order by 3 desc;
