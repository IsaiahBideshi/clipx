alter table public.clips add column if not exists comment_access text not null default 'friends'
  check (comment_access in ('friends', 'tagged', 'off'));

grant update (comment_access) on table public.clips to authenticated;

create table if not exists public.clip_reactions (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references public.clips (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  emoji text not null check (emoji in ('fire', 'funny', 'wow', 'dead', 'clap', 'love')),
  created_at timestamptz not null default now(),
  unique (clip_id, user_id, emoji)
);

alter table public.clip_reactions enable row level security;
revoke all on table public.clip_reactions from anon, authenticated;
grant select, delete, insert (clip_id, user_id, emoji) on table public.clip_reactions to authenticated;
grant select on table public.clip_reactions to service_role;

drop policy if exists "Users can view reactions on clips they can see" on public.clip_reactions;
create policy "Users can view reactions on clips they can see" on public.clip_reactions
  for select to authenticated
  using (exists (select 1 from public.clips c where c.id = clip_reactions.clip_id));

drop policy if exists "Users can react to shared clips they can see" on public.clip_reactions;
create policy "Users can react to shared clips they can see" on public.clip_reactions
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.clips c where c.id = clip_reactions.clip_id and c.visibility in ('public', 'friends'))
  );

drop policy if exists "Users can remove their own reactions" on public.clip_reactions;
create policy "Users can remove their own reactions" on public.clip_reactions
  for delete to authenticated
  using (auth.uid() = user_id);

create table if not exists public.clip_comments (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references public.clips (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 300),
  at_seconds numeric(7, 2) check (at_seconds between 0 and 86400),
  mentions uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists clip_comments_clip_id_idx on public.clip_comments (clip_id, created_at);

alter table public.clip_comments enable row level security;
revoke all on table public.clip_comments from anon, authenticated;
grant select, delete on table public.clip_comments to authenticated;
grant select on table public.clip_comments to service_role;

create or replace function public.are_friends(first_user uuid, second_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.user_id = first_user and f.friend_id = second_user)
        or (f.user_id = second_user and f.friend_id = first_user))
  );
$$;

revoke execute on function public.are_friends(uuid, uuid) from public, anon, authenticated;

create or replace function public.can_comment(target_clip_id uuid, commenter uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.clips c
    where c.id = target_clip_id
      and c.visibility in ('public', 'friends')
      and c.comment_access <> 'off'
      and (
        c.owner_id = commenter
        or (public.are_friends(commenter, c.owner_id) and (c.comment_access = 'friends' or exists (
          select 1 from public.clip_tags t where t.clip_id = c.id and t.user_id = commenter
        )))
      )
  );
$$;

revoke execute on function public.can_comment(uuid, uuid) from public, anon, authenticated;

create or replace function public.can_view_comments(target_clip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.can_comment(target_clip_id, auth.uid())
    or exists (select 1 from public.clips c where c.id = target_clip_id and c.owner_id = auth.uid());
$$;

revoke execute on function public.can_view_comments(uuid) from public, anon;
grant execute on function public.can_view_comments(uuid) to authenticated;

drop policy if exists "Users can view comments on clips they can see" on public.clip_comments;
drop policy if exists "Users can view comments on clips they can comment on" on public.clip_comments;
create policy "Users can view comments on clips they can comment on" on public.clip_comments
  for select to authenticated
  using (public.can_view_comments(clip_id));

drop policy if exists "Authors and clip owners can delete comments" on public.clip_comments;
create policy "Authors and clip owners can delete comments" on public.clip_comments
  for delete to authenticated
  using (
    auth.uid() = user_id
    or exists (select 1 from public.clips c where c.id = clip_comments.clip_id and c.owner_id = auth.uid())
  );

alter table public.notifications
  add column if not exists reaction_id uuid references public.clip_reactions (id) on delete cascade,
  add column if not exists comment_id uuid references public.clip_comments (id) on delete cascade;

create or replace function public.notify_clip_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.notifications (user_id, actor_id, type, clip_id, reaction_id)
  select c.owner_id, new.user_id, 'clip_reaction', new.clip_id, new.id
  from public.clips c
  where c.id = new.clip_id and c.owner_id <> new.user_id;

  return null;
end;
$$;

create or replace trigger notify_clip_reaction
after insert on public.clip_reactions
for each row execute function public.notify_clip_reaction();

create or replace function public.list_mentionable_users(target_clip_id uuid)
returns table (id uuid, username text, avatar_url text)
language sql
stable
security definer
set search_path = ''
as $$
  with candidates as (
    select c.owner_id as user_id from public.clips c where c.id = target_clip_id
    union
    select t.user_id from public.clip_tags t where t.clip_id = target_clip_id
    union
    select m.user_id from public.clip_comments m where m.clip_id = target_clip_id
    union
    select case when f.user_id = auth.uid() then f.friend_id else f.user_id end
    from public.friendships f
    where f.status = 'accepted' and auth.uid() in (f.user_id, f.friend_id)
  )
  select u.id, u.username, u.avatar_url
  from candidates
  join public.users u on u.id = candidates.user_id
  where u.id <> auth.uid()
    and u.username is not null
    and public.can_comment(target_clip_id, auth.uid())
    and public.can_comment(target_clip_id, u.id)
  order by u.username;
$$;

revoke execute on function public.list_mentionable_users(uuid) from public, anon;
grant execute on function public.list_mentionable_users(uuid) to authenticated;

create or replace function public.add_clip_comment(target_clip_id uuid, body text, at_seconds numeric, mentions uuid[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  clip_owner_id uuid;
  mentioned_ids uuid[];
  new_comment_id uuid;
begin
  if caller_id is null then
    raise exception 'Not authenticated';
  end if;

  if not public.can_comment(target_clip_id, caller_id) then
    raise exception 'You aren''t permitted to comment on this clip';
  end if;

  select c.owner_id into clip_owner_id from public.clips c where c.id = target_clip_id;

  select coalesce(array_agg(u.id), '{}') into mentioned_ids
  from public.list_mentionable_users(target_clip_id) u
  where u.id = any(add_clip_comment.mentions);

  insert into public.clip_comments (clip_id, user_id, body, at_seconds, mentions)
  values (target_clip_id, caller_id, btrim(add_clip_comment.body), add_clip_comment.at_seconds, mentioned_ids)
  returning id into new_comment_id;

  insert into public.notifications (user_id, actor_id, type, clip_id, comment_id)
  select m.user_id, caller_id, 'clip_mention', target_clip_id, new_comment_id
  from unnest(mentioned_ids) as m(user_id);

  if clip_owner_id <> caller_id and not (clip_owner_id = any(mentioned_ids)) then
    insert into public.notifications (user_id, actor_id, type, clip_id, comment_id)
    values (clip_owner_id, caller_id, 'clip_comment', target_clip_id, new_comment_id);
  end if;

  return new_comment_id;
end;
$$;

revoke execute on function public.add_clip_comment(uuid, text, numeric, uuid[]) from public, anon;
grant execute on function public.add_clip_comment(uuid, text, numeric, uuid[]) to authenticated;

create or replace function public.reactions(clip public.clips)
returns bigint
language sql
stable
set search_path = ''
as $$
  select count(*) from public.clip_reactions r where r.clip_id = clip.id;
$$;

create or replace function public.reaction_counts(clip public.clips)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(r.emoji, r.total), '{}')
  from (
    select emoji, count(*) as total from public.clip_reactions
    where clip_id = clip.id
    group by emoji
  ) r;
$$;

create or replace function public.comments(clip public.clips)
returns bigint
language sql
stable
set search_path = ''
as $$
  select count(*) from public.clip_comments m where m.clip_id = clip.id and clip.comment_access <> 'off';
$$;

revoke execute on function public.reactions(public.clips), public.reaction_counts(public.clips), public.comments(public.clips)
  from public, anon, authenticated;
grant execute on function public.reactions(public.clips), public.reaction_counts(public.clips), public.comments(public.clips)
  to service_role;

notify pgrst, 'reload schema';
