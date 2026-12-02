-- Gigadat Booth Builder: sharing + comments backend.
-- Run this ONCE in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- Safe to re-run (it only creates what is missing and refreshes the functions).
--
-- Security model
--   * The two tables have RLS on and NO policies, so the public (anon) key can't read or write them directly.
--   * All access goes through the functions below (SECURITY DEFINER), which each do one narrow thing.
--   * A booth's link id is an unguessable UUID. Publishing/updating needs the booth's "edit key"
--     (a random secret kept in the designer's project file); only its hash is stored here.
--   * Anyone with a link can read the booth and add/resolve comments. Nobody can delete comments from the app
--     (do that in the Table Editor if needed).

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- tables
create table if not exists public.booths (
  id            uuid primary key,
  edit_key_hash text not null,
  name          text not null default 'Untitled booth',
  doc           jsonb not null,
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.comments (
  id         uuid primary key default gen_random_uuid(),
  booth_id   uuid not null references public.booths(id) on delete cascade,
  target     text not null,                                   -- e.g. 'wall:wall_ab12:inside' / 'object:obj_cd34:front'
  parent_id  uuid references public.comments(id) on delete cascade,
  author     text not null,
  body       text not null,
  resolved   boolean not null default false,                  -- only meaningful on top-level comments
  created_at timestamptz not null default now()
);
create index if not exists comments_booth_idx on public.comments (booth_id, created_at);

alter table public.booths   enable row level security;
alter table public.comments enable row level security;
revoke all on public.booths, public.comments from anon, authenticated;

-- ---------------------------------------------------------------- functions
create or replace function public.publish_booth(p_id uuid, p_edit_key text, p_name text, p_doc jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  h text;
  cur public.booths;
  v integer;
begin
  if p_id is null or length(coalesce(p_edit_key, '')) < 16 then
    raise exception 'Invalid publish request';
  end if;
  if p_doc is null or pg_column_size(p_doc) > 8000000 then
    raise exception 'This booth is too large to publish';
  end if;
  h := encode(digest(p_edit_key, 'sha256'), 'hex');
  select * into cur from public.booths where id = p_id;
  if not found then
    insert into public.booths (id, edit_key_hash, name, doc)
    values (p_id, h, left(coalesce(nullif(trim(p_name), ''), 'Untitled booth'), 120), p_doc)
    returning version into v;
  else
    if cur.edit_key_hash <> h then
      raise exception 'Not allowed: this link belongs to a different editor';
    end if;
    update public.booths
       set name = left(coalesce(nullif(trim(p_name), ''), 'Untitled booth'), 120),
           doc = p_doc, version = version + 1, updated_at = now()
     where id = p_id
    returning version into v;
  end if;
  return jsonb_build_object('id', p_id, 'version', v);
end $$;

create or replace function public.get_booth(p_id uuid)
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object('name', name, 'doc', doc, 'version', version, 'updated_at', updated_at)
    from public.booths where id = p_id;
$$;

create or replace function public.booth_version(p_id uuid)
returns integer language sql security definer set search_path = public as $$
  select version from public.booths where id = p_id;
$$;

create or replace function public.list_comments(p_booth uuid)
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(c) - 'booth_id' order by c.created_at), '[]'::jsonb)
    from public.comments c where c.booth_id = p_booth;
$$;

create or replace function public.add_comment(p_booth uuid, p_target text, p_parent uuid, p_author text, p_body text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.comments;
begin
  if not exists (select 1 from public.booths where id = p_booth) then
    raise exception 'Unknown booth';
  end if;
  if length(trim(coalesce(p_author, ''))) = 0 or length(p_author) > 60 then
    raise exception 'Please enter your name (60 characters max)';
  end if;
  if length(trim(coalesce(p_body, ''))) = 0 or length(p_body) > 2000 then
    raise exception 'Comment must be 1-2000 characters';
  end if;
  if length(coalesce(p_target, '')) not between 3 and 200 then
    raise exception 'Invalid comment target';
  end if;
  if p_parent is not null and not exists (
    select 1 from public.comments where id = p_parent and booth_id = p_booth and parent_id is null
  ) then
    raise exception 'Unknown comment to reply to';
  end if;
  insert into public.comments (booth_id, target, parent_id, author, body)
  values (p_booth, p_target, p_parent, trim(p_author), trim(p_body))
  returning * into r;
  return to_jsonb(r) - 'booth_id';
end $$;

create or replace function public.set_comment_resolved(p_booth uuid, p_comment uuid, p_resolved boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.comments;
begin
  update public.comments set resolved = coalesce(p_resolved, false)
   where id = p_comment and booth_id = p_booth and parent_id is null
  returning * into r;
  if not found then raise exception 'Unknown comment'; end if;
  return to_jsonb(r) - 'booth_id';
end $$;

revoke all on function public.publish_booth(uuid, text, text, jsonb),
                       public.get_booth(uuid), public.booth_version(uuid), public.list_comments(uuid),
                       public.add_comment(uuid, text, uuid, text, text),
                       public.set_comment_resolved(uuid, uuid, boolean) from public;
grant execute on function public.publish_booth(uuid, text, text, jsonb),
                          public.get_booth(uuid), public.booth_version(uuid), public.list_comments(uuid),
                          public.add_comment(uuid, text, uuid, text, text),
                          public.set_comment_resolved(uuid, uuid, boolean) to anon, authenticated;

-- ---------------------------------------------------------------- image storage
-- Public-read bucket (so the shared page can load artwork and LED-screen videos); the app uploads under <booth-id>/<image-id>.<ext>.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('booth-images', 'booth-images', true, 52428800, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "booth images insert" on storage.objects;
create policy "booth images insert" on storage.objects
  for insert to anon, authenticated with check (bucket_id = 'booth-images');

drop policy if exists "booth images update" on storage.objects;
create policy "booth images update" on storage.objects
  for update to anon, authenticated using (bucket_id = 'booth-images') with check (bucket_id = 'booth-images');
