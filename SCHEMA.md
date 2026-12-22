New tables and functions are also in [`supabase/migrations`](supabase/migrations). Run a new file in the Supabase SQL editor before merging the code that needs it. Running a file again is safe.

## Table `users`

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `id` | `uuid` | Primary |
| `username` | `text` |  Nullable |
| `avatar_url` | `text` |  Nullable |
| `created_at` | `timestamptz` |  Nullable |
| `email` | `text` |  Nullable Unique |

## Table `clips`

`blob_name` and `thumbnail_blob_name` must be empty or inside the owner's folder (`<owner_id>/…`). The API reads and deletes files based on the row that names them, so without this a user could create a row that points at someone else's private clip.

```sql
alter table public.clips add constraint clips_blobs_in_owner_folder check (
  (coalesce(blob_name, '') = '' or starts_with(blob_name, owner_id::text || '/'))
  and (coalesce(thumbnail_blob_name, '') = '' or starts_with(thumbnail_blob_name, owner_id::text || '/'))
);
```

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `thumbnail_blob_name` | `text` |  Nullable |
| `owner_id` | `uuid` |  Nullable |
| `youtube_video_id` | `text` |  |
| `title` | `text` |  Nullable |
| `description` | `text` |  Nullable |
| `visibility` | `text` |  Nullable |
| `id` | `uuid` | Primary |
| `created_at` | `timestamptz` |  Nullable |
| `game_id` | `int8` |  Nullable |
| `blob_name` | `text` |  Nullable |
| `comment_access` | `text` | Who can comment: `friends` (default), `tagged` or `off` |

The owner sets `comment_access` directly, so clients can update that column:

```sql
alter table public.clips add column comment_access text not null default 'friends'
  check (comment_access in ('friends', 'tagged', 'off'));

grant update (comment_access) on table public.clips to authenticated;
```

## Table `clip_tags`

Each row tags either a ClipX account (`user_id`) or custom text (`label`), never both. Unique per clip on `user_id` and on `lower(label)`. Rows are deleted with their clip or tagged user. Rows are only inserted by the `create_clip_with_tags` and `update_clip_with_tags` functions, so there is no client INSERT policy.

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `id` | `uuid` | Primary |
| `clip_id` | `uuid` |  |
| `user_id` | `uuid` |  Nullable |
| `label` | `text` |  Nullable |

## Table `clip_views`

Who watched each clip: one row per viewer per clip. The viewer is either a ClipX account (`viewer_id`) or a browser on the share page (`anon_id`, a random ID the page keeps in `localStorage`), never both. Only the API reads and writes it, with the service role, so there are no client policies. Rows are deleted with their clip or viewer.

```sql
create table public.clip_views (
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
```

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `clip_id` | `uuid` | References `clips` (cascade) |
| `viewer_id` | `uuid` | Nullable, references `users` (cascade) |
| `anon_id` | `uuid` | Nullable |
| `views` | `int4` | How many of this viewer's views counted |
| `last_viewed_at` | `timestamptz` | When their last counted view was |

## Table `clip_reactions`

One row per person, clip and emoji, so someone can leave several different emojis on a clip but not the same one twice. `emoji` is a key; the emoji shown for it is in `REACTIONS` in `src/lib/clipSocial.js` and `REACTION_EMOJI` in `api-handlers/clips/share.js`. Anyone signed in who can see a public or friends-only clip can react to it. Rows are deleted with their clip or user, and a trigger tells the clip's owner (`notify_clip_reaction`).

```sql
create table public.clip_reactions (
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

create policy "Users can view reactions on clips they can see" on public.clip_reactions
  for select to authenticated
  using (exists (select 1 from public.clips c where c.id = clip_reactions.clip_id));

create policy "Users can react to shared clips they can see" on public.clip_reactions
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (select 1 from public.clips c where c.id = clip_reactions.clip_id and c.visibility in ('public', 'friends'))
  );

create policy "Users can remove their own reactions" on public.clip_reactions
  for delete to authenticated
  using (auth.uid() = user_id);
```

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `id` | `uuid` | Primary |
| `clip_id` | `uuid` | References `clips` (cascade), unique with `user_id` and `emoji` |
| `user_id` | `uuid` | References `users` (cascade) |
| `emoji` | `text` | `fire`, `funny`, `wow`, `dead`, `clap` or `love` |
| `created_at` | `timestamptz` |  |

## Table `clip_comments`

Rows are only inserted by `add_clip_comment`, which checks who can comment, so there is no client INSERT policy. Only people who can comment on the clip can read them. The owner always can, even with comments off. Authors can delete their own comments while they can read them, and owners can delete any comment on their clips. Rows are deleted with their clip or author.

```sql
create table public.clip_comments (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references public.clips (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 300),
  at_seconds numeric(7, 2) check (at_seconds between 0 and 86400),
  mentions uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create index clip_comments_clip_id_idx on public.clip_comments (clip_id, created_at);

alter table public.clip_comments enable row level security;
revoke all on table public.clip_comments from anon, authenticated;
grant select, delete on table public.clip_comments to authenticated;
grant select on table public.clip_comments to service_role;

create policy "Users can view comments on clips they can comment on" on public.clip_comments
  for select to authenticated
  using (public.can_view_comments(clip_id));

create policy "Authors and clip owners can delete comments" on public.clip_comments
  for delete to authenticated
  using (
    auth.uid() = user_id
    or exists (select 1 from public.clips c where c.id = clip_comments.clip_id and c.owner_id = auth.uid())
  );
```

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `id` | `uuid` | Primary |
| `clip_id` | `uuid` | References `clips` (cascade) |
| `user_id` | `uuid` | The author, references `users` (cascade) |
| `body` | `text` | 1 to 300 characters |
| `at_seconds` | `numeric` | Nullable. The moment in the clip it's pinned to. |
| `mentions` | `uuid[]` | Users mentioned in `body` who could see the clip |
| `created_at` | `timestamptz` |  |

## Table `friendships`

Clients (`authenticated`) can only update `status`; `user_id` and `friend_id` can't be changed after a request is sent.

There's at most one row per pair of users, in either direction (unique index `friendships_pair_key` on `least(user_id, friend_id), greatest(user_id, friend_id)`), so sending a request to someone who already sent you one fails instead of creating a second row.

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `user_id` | `uuid` | Primary |
| `friend_id` | `uuid` | Primary |
| `status` | `text` |  Nullable |

## Table `notifications`

What the navbar's notifications popup lists. Rows are only inserted and changed by database functions (`notify_friendship_change`, `create_clip_with_tags`, `update_clip_with_tags`, `notify_clip_reaction`, `add_clip_comment`), so clients can only read and delete their own. `type` has no check constraint: adding a type is a change to the functions that write it, and the app skips types it doesn't know, so older versions ignore new ones.

| `type` | Sent to | `actor_id` | Shown as |
|--------|---------|------------|----------|
| `friend_request` | The person a request was sent to | The sender | "Alex sent you a friend request", with Accept and Decline |
| `friend_accepted` | Both people, when a request is accepted | The other person | "You are now friends with Alex". The accepter's `friend_request` row is changed into this one. |
| `friend_removed` | The person who was removed | The person who removed them | "Alex removed you as a friend" |
| `clip_tag` | Each user tagged in a clip that isn't private (when it's uploaded, when they're added to it, or when it stops being private) | The clip's owner | "Alex tagged you in Clutch", opens the clip |
| `friend_clip` | The owner's other friends, when a clip that isn't private is uploaded or stops being private | The clip's owner | "Alex uploaded Clutch", opens the clip |
| `clip_reaction` | The clip's owner, for each reaction someone else leaves | The person who reacted | "Alex and 2 others reacted to Clutch", opens the clip |
| `clip_comment` | The clip's owner, unless the comment mentions them | The author | "Alex commented on Clutch", opens the clip at the comment |
| `clip_mention` | Everyone mentioned in a comment | The author | "Alex mentioned you on Clutch", opens the clip at the comment |

The `clip_…` and `friend_clip` rows have a `clip_id` and are deleted with their clip, when the clip is made private, when a friends-only clip's owner and the recipient stop being friends, and (for `clip_tag`) when that user is untagged. `clip_reaction` rows are also deleted with their reaction, and `clip_comment` and `clip_mention` rows with their comment. A user tagged after the upload gets a `clip_tag` that replaces their `friend_clip`.

### Columns

| Name | Type | Constraints |
|------|------|-------------|
| `id` | `uuid` | Primary |
| `user_id` | `uuid` | Recipient, references `users` (cascade) |
| `actor_id` | `uuid` | Nullable, references `users` (cascade) |
| `clip_id` | `uuid` | Nullable, references `clips` (cascade) |
| `type` | `text` |  |
| `created_at` | `timestamptz` |  |
| `reaction_id` | `uuid` | Nullable, references `clip_reactions` (cascade) |
| `comment_id` | `uuid` | Nullable, references `clip_comments` (cascade) |

```sql
alter table public.notifications
  add column reaction_id uuid references public.clip_reactions (id) on delete cascade,
  add column comment_id uuid references public.clip_comments (id) on delete cascade;
```

## RLS Policies

The policies of `clip_views`, `clip_reactions` and `clip_comments` are in their sections above.

### `users`

| Policy | Command | Roles | Action | USING | WITH CHECK |
|--------|---------|-------|--------|-------|------------|
| `Users can insert their own profile` | INSERT | public | PERMISSIVE | — | `(auth.uid() = id)` |
| `Users can update themselves` | UPDATE | public | PERMISSIVE | `(auth.uid() = id)` | — |
| `Users can view all users` | SELECT | public | PERMISSIVE | `true` | — |

### `clip_tags`

| Policy | Command | Roles | Action | USING | WITH CHECK |
|--------|---------|-------|--------|-------|------------|
| `Users can view clip tags` | SELECT | public | PERMISSIVE | `(EXISTS ( SELECT 1    FROM clips   WHERE (clips.id = clip_tags.clip_id)))` | — |

### `clips`

| Policy | Command | Roles | Action | USING | WITH CHECK |
|--------|---------|-------|--------|-------|------------|
| `Users can delete their own clips` | DELETE | public | PERMISSIVE | `(auth.uid() = owner_id)` | — |
| `Users can edit their own clips` | UPDATE | public | PERMISSIVE | `(auth.uid() = owner_id)` | — |
| `Users can upload their own clips` | INSERT | public | PERMISSIVE | — | `(auth.uid() = owner_id)` |
| `Users can view clips based on visibility` | SELECT | public | PERMISSIVE | `((visibility = 'public'::text) OR (owner_id = auth.uid()) OR ((visibility = 'friends'::text) AND (EXISTS ( SELECT 1    FROM friendships   WHERE ((friendships.status = 'accepted'::text) AND (((friendships.user_id = auth.uid()) AND (friendships.friend_id = clips.owner_id)) OR ((friendships.friend_id = auth.uid()) AND (friendships.user_id = clips.owner_id))))))))` | — |

### `friendships`

| Policy | Command | Roles | Action | USING | WITH CHECK |
|--------|---------|-------|--------|-------|------------|
| `Users can accept friend request` | UPDATE | public | PERMISSIVE | `(auth.uid() = friend_id)` | `((auth.uid() = friend_id) AND (status = 'accepted'::text))` |
| `Users can delete their own friendships` | DELETE | public | PERMISSIVE | `((auth.uid() = user_id) OR (auth.uid() = friend_id))` | — |
| `Users can send friend request` | INSERT | public | PERMISSIVE | — | `((auth.uid() = user_id) AND (status = 'pending'::text))` |
| `Users can view their friendships` | SELECT | public | PERMISSIVE | `((auth.uid() = user_id) OR (auth.uid() = friend_id))` | — |

### `notifications`

| Policy | Command | Roles | Action | USING | WITH CHECK |
|--------|---------|-------|--------|-------|------------|
| `Users can delete their notifications` | DELETE | public | PERMISSIVE | `(auth.uid() = user_id)` | — |
| `Users can view their notifications` | SELECT | public | PERMISSIVE | `(auth.uid() = user_id)` | — |

## Functions

### `create_clip_with_tags`

Called by the upload flow (`supabase.rpc`). Inserts a clip owned by the caller and its tags in one transaction, so any error leaves neither behind. Tagged users must be accepted friends, labels are trimmed and at most 50 characters, duplicate tags are skipped, and a clip can have at most 20 tags. The renderer checks the same limits before uploading (`getClipTagsError` in `src/lib/clipsApi.js`). A clip that isn't private sends notifications through `notify_clip_shared`.

```sql
create or replace function public.create_clip_with_tags(
  title text,
  visibility text,
  game_id bigint,
  blob_name text,
  thumbnail_blob_name text,
  youtube_video_id text,
  user_ids uuid[],
  labels text[]
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  new_clip_id uuid;
begin
  if caller_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (select 1 from unnest(labels) as l(label) where char_length(btrim(l.label)) > 50) then
    raise exception 'Tags must be 50 characters or fewer';
  end if;

  if exists (
    select 1 from unnest(user_ids) as t(user_id)
    where not exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.user_id = caller_id and f.friend_id = t.user_id)
          or (f.friend_id = caller_id and f.user_id = t.user_id))
    )
  ) then
    raise exception 'You can only tag your friends';
  end if;

  insert into public.clips (owner_id, title, description, visibility, game_id, blob_name, thumbnail_blob_name, youtube_video_id, created_at)
  values (caller_id, title, '', visibility, game_id, blob_name, thumbnail_blob_name, youtube_video_id, now())
  returning id into new_clip_id;

  insert into public.clip_tags (clip_id, user_id)
  select new_clip_id, t.user_id from unnest(user_ids) as t(user_id)
  on conflict do nothing;

  insert into public.clip_tags (clip_id, label)
  select new_clip_id, btrim(l.label) from unnest(labels) as l(label)
  where btrim(l.label) <> ''
  on conflict do nothing;

  if (select count(*) from public.clip_tags ct where ct.clip_id = new_clip_id) > 20 then
    raise exception 'A clip can have at most 20 tags';
  end if;

  if create_clip_with_tags.visibility <> 'private' then
    perform public.notify_clip_shared(new_clip_id, caller_id, user_ids);
  end if;

  return new_clip_id;
end;
$$;

revoke execute on function public.create_clip_with_tags(text, text, bigint, text, text, text, uuid[], text[]) from public, anon;
grant execute on function public.create_clip_with_tags(text, text, bigint, text, text, text, uuid[], text[]) to authenticated;
```

### `update_clip_with_tags`

Called by the Library's edit dialog (`supabase.rpc`). Updates the title, visibility and game of a clip the caller owns and replaces its tags in one transaction. It locks the clip row first, so two saves of the same clip run one after the other and the last one wins. It checks the same rules as `create_clip_with_tags`, except users who are already tagged stay allowed after they stop being friends. Returns the clip's new `clip_tags` rows.

Its notifications compare the clip before and after the save: making it private deletes all of the clip's notifications, making a private clip shared sends them like a new upload (`notify_clip_shared`), and otherwise only newly tagged users get a `clip_tag` (replacing their `friend_clip` for it) and untagged users lose theirs. Tags are deleted and reinserted on every save, so this can't be a trigger on `clip_tags`.

```sql
create or replace function public.update_clip_with_tags(
  clip_id uuid,
  title text,
  visibility text,
  game_id bigint,
  user_ids uuid[],
  labels text[]
)
returns setof public.clip_tags
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  old_visibility text;
  old_user_ids uuid[];
begin
  if caller_id is null then
    raise exception 'Not authenticated';
  end if;

  select c.visibility into old_visibility from public.clips c
  where c.id = update_clip_with_tags.clip_id and c.owner_id = caller_id
  for update;
  if not found then
    raise exception 'Clip not found';
  end if;

  if btrim(coalesce(update_clip_with_tags.title, '')) = '' then
    raise exception 'Enter a title';
  end if;

  if update_clip_with_tags.visibility is null or update_clip_with_tags.visibility not in ('public', 'private', 'friends') then
    raise exception 'Invalid visibility';
  end if;

  if exists (select 1 from unnest(labels) as l(label) where char_length(btrim(l.label)) > 50) then
    raise exception 'Tags must be 50 characters or fewer';
  end if;

  if exists (
    select 1 from unnest(user_ids) as t(user_id)
    where not exists (
      select 1 from public.clip_tags ct
      where ct.clip_id = update_clip_with_tags.clip_id and ct.user_id = t.user_id
    )
    and not exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.user_id = caller_id and f.friend_id = t.user_id)
          or (f.friend_id = caller_id and f.user_id = t.user_id))
    )
  ) then
    raise exception 'You can only tag your friends';
  end if;

  select coalesce(array_agg(ct.user_id), '{}') into old_user_ids from public.clip_tags ct
  where ct.clip_id = update_clip_with_tags.clip_id and ct.user_id is not null;

  update public.clips c
  set title = btrim(update_clip_with_tags.title),
      visibility = update_clip_with_tags.visibility,
      game_id = update_clip_with_tags.game_id
  where c.id = update_clip_with_tags.clip_id;

  delete from public.clip_tags ct where ct.clip_id = update_clip_with_tags.clip_id;

  insert into public.clip_tags (clip_id, user_id)
  select update_clip_with_tags.clip_id, t.user_id from unnest(user_ids) as t(user_id)
  on conflict do nothing;

  insert into public.clip_tags (clip_id, label)
  select update_clip_with_tags.clip_id, btrim(l.label) from unnest(labels) as l(label)
  where btrim(l.label) <> ''
  on conflict do nothing;

  if (select count(*) from public.clip_tags ct where ct.clip_id = update_clip_with_tags.clip_id) > 20 then
    raise exception 'A clip can have at most 20 tags';
  end if;

  if update_clip_with_tags.visibility = 'private' then
    delete from public.notifications n where n.clip_id = update_clip_with_tags.clip_id;
  elsif old_visibility = 'private' then
    perform public.notify_clip_shared(update_clip_with_tags.clip_id, caller_id, user_ids);
  else
    delete from public.notifications n
    where n.clip_id = update_clip_with_tags.clip_id
      and ((n.type = 'clip_tag' and not (n.user_id = any(coalesce(user_ids, '{}'))))
        or (n.type = 'friend_clip' and n.user_id = any(coalesce(user_ids, '{}'))));

    insert into public.notifications (user_id, actor_id, type, clip_id)
    select distinct t.user_id, caller_id, 'clip_tag', update_clip_with_tags.clip_id
    from unnest(user_ids) as t(user_id)
    where not (t.user_id = any(old_user_ids));
  end if;

  return query select * from public.clip_tags ct where ct.clip_id = update_clip_with_tags.clip_id;
end;
$$;

revoke execute on function public.update_clip_with_tags(uuid, text, text, bigint, uuid[], text[]) from public, anon;
grant execute on function public.update_clip_with_tags(uuid, text, text, bigint, uuid[], text[]) to authenticated;
```

### `notify_clip_shared`

Called by `create_clip_with_tags` and `update_clip_with_tags` when a clip is shared (uploaded or made not private). Sends each tagged user a `clip_tag` and the owner's other accepted friends a `friend_clip`, so nobody gets both for the same clip. Clients can't call it.

```sql
create or replace function public.notify_clip_shared(shared_clip_id uuid, owner_id uuid, tagged_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.notifications (user_id, actor_id, type, clip_id)
  select distinct t.user_id, owner_id, 'clip_tag', shared_clip_id
  from unnest(tagged_ids) as t(user_id);

  insert into public.notifications (user_id, actor_id, type, clip_id)
  select f.friend, owner_id, 'friend_clip', shared_clip_id
  from (
    select case when fs.user_id = owner_id then fs.friend_id else fs.user_id end as friend
    from public.friendships fs
    where fs.status = 'accepted' and (fs.user_id = owner_id or fs.friend_id = owner_id)
  ) as f
  where not (f.friend = any(coalesce(tagged_ids, '{}')));
end;
$$;

revoke execute on function public.notify_clip_shared(uuid, uuid, uuid[]) from public, anon, authenticated;
```

### `record_clip_view`

Called by `/api/clips/views` after it checks that the viewer can see the clip and isn't its owner. Counts at most one view per viewer per clip per hour, and returns whether this one counted. Clients can't call it.

```sql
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
```

### `views`

A clip's total views, as a [computed field](https://docs.postgrest.org/en/stable/references/api/computed_fields.html) on `clips`: the API selects it by name (`select('*, views')`), since `*` doesn't include it. Clients can't read it.

```sql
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
```

### `reactions`, `reaction_counts` and `comments`

[Computed fields](https://docs.postgrest.org/en/stable/references/api/computed_fields.html) on `clips`, like `views`: the clip's number of reactions, its number of reactions per emoji (`{"fire": 3, "dead": 1}`), and its number of comments (0 while comments are off). The library feed also sorts by `views`, `reactions` and `comments`. Only the service role can call them.

```sql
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
```

### `are_friends`

Whether two users are accepted friends. Used by the functions below; clients can't call it.

```sql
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
```

### `can_comment`

Whether a user can comment on a clip: its owner and their friends, only friends tagged in the clip when `comment_access` is `tagged`, and nobody when it is `off` or the clip is private. Used by the functions below; clients can't call it, because it would tell them who is friends with whom.

```sql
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
```

### `can_view_comments`

Whether the caller can read a clip's comments: anyone who can comment on it, and its owner. Used by the SELECT policy on `clip_comments`.

```sql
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
```

### `notify_clip_reaction`

Trigger on `clip_reactions` (after insert, for each row) that sends the clip's owner a `clip_reaction`, unless they reacted to their own clip.

```sql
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

create trigger notify_clip_reaction
after insert on public.clip_reactions
for each row execute function public.notify_clip_reaction();
```

### `list_mentionable_users`

Called by the comment box (`supabase.rpc`). Lists who the caller can mention on a clip: its owner, the people tagged in it, everyone who commented on it and the caller's friends, without anyone who can't comment on the clip, since they can't read its comments either. It's empty for callers who can't comment on it.

```sql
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
```

### `add_clip_comment`

Called by the comment box (`supabase.rpc`). Adds a comment by the caller and its notifications in one transaction, and returns the comment's ID. `can_comment` decides who can. Mentions of people `list_mentionable_users` doesn't return are dropped.

```sql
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
```

### `notify_friendship_change`

Trigger on `friendships` (after insert, update or delete, for each row) that writes the friend notifications:

- A new pending request sends the recipient a `friend_request`.
- Accepting changes the accepter's `friend_request` into a `friend_accepted` (so accepting on the Profile page or in the popup updates the same card) and sends the sender a `friend_accepted`.
- Deleting a friendship (declined, cancelled or removed) deletes the pair's `friend_request` and `friend_accepted` rows. Ending an accepted friendship also deletes each person's `clip_tag` and `friend_clip` rows for the other's friends-only clips, which they can't see anymore. Removing an accepted friend also sends the other person a `friend_removed`, with the remover from `auth.uid()`. Deletes without a signed-in caller (service role, account deletion) send nothing.

```sql
create or replace function public.notify_friendship_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
begin
  if tg_op = 'INSERT' then
    if new.status = 'pending' then
      insert into public.notifications (user_id, actor_id, type)
      values (new.friend_id, new.user_id, 'friend_request');
    end if;
  elsif tg_op = 'UPDATE' then
    if old.status = 'pending' and new.status = 'accepted' then
      update public.notifications n
      set type = 'friend_accepted'
      where n.user_id = new.friend_id and n.actor_id = new.user_id and n.type = 'friend_request';

      insert into public.notifications (user_id, actor_id, type)
      values (new.user_id, new.friend_id, 'friend_accepted');
    end if;
  else
    delete from public.notifications n
    where n.type in ('friend_request', 'friend_accepted')
      and ((n.user_id = old.user_id and n.actor_id = old.friend_id)
        or (n.user_id = old.friend_id and n.actor_id = old.user_id));

    if old.status = 'accepted' then
      delete from public.notifications n
      using public.clips c
      where n.clip_id = c.id and c.visibility = 'friends'
        and ((n.user_id = old.user_id and c.owner_id = old.friend_id)
          or (n.user_id = old.friend_id and c.owner_id = old.user_id));

      if caller_id in (old.user_id, old.friend_id) then
        insert into public.notifications (user_id, actor_id, type)
        values (case when caller_id = old.user_id then old.friend_id else old.user_id end, caller_id, 'friend_removed');
      end if;
    end if;
  end if;

  return null;
end;
$$;

create trigger notify_friendship_change
after insert or update or delete on public.friendships
for each row execute function public.notify_friendship_change();
```
