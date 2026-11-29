-- Incremental follow-up to 007_user_mentions.sql. Never rerun migration 007.

alter table public.push_subscriptions
  add column if not exists mentions boolean not null default true;

grant select, update (mentions) on public.push_subscriptions to authenticated;

drop function if exists public.search_mentions(text, integer, uuid, uuid);

create function public.search_mentions(
  p_query text,
  p_limit integer default 8,
  p_group_id uuid default null,
  p_conversation_id uuid default null,
  p_offset integer default 0
)
returns table(id uuid, username text, full_name text, avatar_url text)
language sql stable security definer
set search_path = pg_catalog, public as $$
  with candidates as (
    select pr.id, pr.username, pr.full_name, pr.avatar_url
    from public.profiles pr
    where auth.uid() is not null
      and pr.id <> auth.uid()
      and (
        coalesce(p_query, '') = ''
        or pr.username ilike '%' || p_query || '%'
        or pr.full_name ilike '%' || p_query || '%'
      )
      and (
        p_group_id is null
        or (
          public.is_group_member(p_group_id)
          and exists (
            select 1 from public.group_members gm
            where gm.group_id = p_group_id and gm.user_id = pr.id
          )
        )
      )
      and (
        p_conversation_id is null
        or (
          public.is_conversation_member(p_conversation_id)
          and exists (
            select 1 from public.conversation_members cm
            where cm.conversation_id = p_conversation_id and cm.user_id = pr.id
          )
        )
      )
  ), contacts as (
    select f.following_id as user_id
    from public.follows f
    where f.follower_id = auth.uid()
    union
    select f.follower_id as user_id
    from public.follows f
    where f.following_id = auth.uid()
  ), interactions as (
    select other_member.user_id, m.created_at
    from public.messages m
    join public.conversation_members self_member
      on self_member.conversation_id = m.conversation_id
     and self_member.user_id = auth.uid()
    join public.conversation_members other_member
      on other_member.conversation_id = m.conversation_id
     and other_member.user_id <> auth.uid()
    where m.created_at > pg_catalog.now() - interval '90 days'
    union all
    select case when c.author_id = auth.uid() then p.author_id else c.author_id end, c.created_at
    from public.comments c
    join public.posts p on p.id = c.post_id
    where c.created_at > pg_catalog.now() - interval '90 days'
      and (p.group_id is null or public.is_group_member(p.group_id))
      and (
        (c.author_id = auth.uid() and p.author_id <> auth.uid())
        or (p.author_id = auth.uid() and c.author_id <> auth.uid())
      )
    union all
    select case when l.user_id = auth.uid() then p.author_id else l.user_id end, l.created_at
    from public.likes l
    join public.posts p on p.id = l.post_id
    where l.created_at > pg_catalog.now() - interval '90 days'
      and (p.group_id is null or public.is_group_member(p.group_id))
      and (
        (l.user_id = auth.uid() and p.author_id <> auth.uid())
        or (p.author_id = auth.uid() and l.user_id <> auth.uid())
      )
  ), recent as (
    select i.user_id, max(i.created_at) as last_interaction_at
    from interactions i
    group by i.user_id
  )
  select candidates.id, candidates.username, candidates.full_name, candidates.avatar_url
  from candidates
  left join contacts on contacts.user_id = candidates.id
  left join recent on recent.user_id = candidates.id
  order by
    case
      when coalesce(p_query, '') <> ''
        and (candidates.username ilike p_query || '%' or candidates.full_name ilike p_query || '%')
      then 0 else 1
    end,
    case when p_group_id is null and p_conversation_id is null and contacts.user_id is not null then 0 else 1 end,
    recent.last_interaction_at desc nulls last,
    candidates.username
  limit least(greatest(coalesce(p_limit, 8), 1), 8)
  offset least(greatest(coalesce(p_offset, 0), 0), 10000);
$$;

revoke execute on function public.search_mentions(text, integer, uuid, uuid, integer)
  from public, anon;
grant execute on function public.search_mentions(text, integer, uuid, uuid, integer)
  to authenticated;

create or replace function public.claim_push_deliveries()
returns table(
  notification_id uuid,
  subscription_id uuid,
  lease_id uuid,
  attempts integer
)
language plpgsql
set search_path to '' as $function$
begin
  insert into public.push_deliveries(notification_id, subscription_id)
  select n.id, s.id
  from public.notifications n
  join public.push_subscriptions s
    on s.user_id = n.user_id
    and s.created_at <= n.created_at
  where n.created_at > pg_catalog.now() - interval '15 minutes'
    and not n.read
    and (
      (n.type = 'message' and s.private_messages)
      or (n.type = 'group_message' and s.group_messages)
      or (
        n.type = 'mention'
        and s.mentions
        and n.actor_id is not null
        and n.actor_id <> n.user_id
        and (
          exists (
            select 1
            from public.posts p
            where p.id = n.post_id
              and (
                p.group_id is null
                or exists (
                  select 1 from public.group_members gm
                  where gm.group_id = p.group_id and gm.user_id = n.user_id
                )
              )
          )
          or exists (
            select 1
            from public.comments c
            join public.posts p on p.id = c.post_id
            where c.id = n.comment_id
              and c.post_id = n.post_id
              and (
                p.group_id is null
                or exists (
                  select 1 from public.group_members gm
                  where gm.group_id = p.group_id and gm.user_id = n.user_id
                )
              )
          )
          or exists (
            select 1
            from public.messages m
            join public.conversation_members cm
              on cm.conversation_id = m.conversation_id
             and cm.user_id = n.user_id
            where m.id::text = n.data ->> 'message_id'
              and m.conversation_id::text = n.data ->> 'conversation_id'
              and m.deleted_at is null
          )
          or exists (
            select 1
            from public.group_messages m
            join public.group_members gm
              on gm.group_id = m.group_id and gm.user_id = n.user_id
            where m.id::text = n.data ->> 'message_id'
              and m.group_id::text = coalesce(n.data ->> 'group_id', n.group_id::text)
              and m.deleted_at is null
          )
        )
      )
    )
  on conflict do nothing;

  update public.push_deliveries d
  set status = 'failed'
  where d.status in ('pending', 'sending')
    and d.next_attempt_at <= pg_catalog.now()
    and d.attempts >= 5;

  return query
  with picked as (
    select d.notification_id, d.subscription_id
    from public.push_deliveries d
    where d.status in ('pending', 'sending')
      and d.next_attempt_at <= pg_catalog.now()
      and d.attempts < 5
    order by d.next_attempt_at
    limit 10
    for update skip locked
  )
  update public.push_deliveries d
  set status = 'sending',
      attempts = d.attempts + 1,
      next_attempt_at = pg_catalog.now() + interval '5 minutes',
      lease_id = gen_random_uuid()
  from picked p
  where d.notification_id = p.notification_id
    and d.subscription_id = p.subscription_id
  returning d.notification_id, d.subscription_id, d.lease_id, d.attempts;
end
$function$;

revoke execute on function public.claim_push_deliveries() from public, anon, authenticated;
grant execute on function public.claim_push_deliveries() to service_role;
