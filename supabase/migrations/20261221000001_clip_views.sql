create table if not exists public.clip_views (
  clip_id uuid not null references public.clips (id) on delete cascade,
  viewer_id uuid references public.users (id) on delete cascade,
  anon_id uuid,
  views integer not null default 1,
  last_viewed_at timestamptz not null default now(),
  check (num_nonnulls(viewer_id, anon_id) = 1),
  unique nulls not distinct (clip_id, viewer_id, anon_id)
);

alter table public.clip_views enable row level security;
revoke all on table public.clip_views from anon, authenticated;
grant select, insert, update on table public.clip_views to service_role;

create or replace function public.record_clip_view(viewed_clip_id uuid, viewer uuid, anon uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  insert into public.clip_views as v (clip_id, viewer_id, anon_id)
  values (viewed_clip_id, viewer, anon)
  on conflict (clip_id, viewer_id, anon_id) do update
  set views = v.views + 1, last_viewed_at = now()
  where v.last_viewed_at <= now() - interval '1 hour';

  return found;
end;
$$;

revoke execute on function public.record_clip_view(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.record_clip_view(uuid, uuid, uuid) to service_role;

create or replace function public.views(clip public.clips)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(v.views), 0) from public.clip_views v where v.clip_id = clip.id;
$$;

revoke execute on function public.views(public.clips) from public, anon, authenticated;
grant execute on function public.views(public.clips) to service_role;

notify pgrst, 'reload schema';
