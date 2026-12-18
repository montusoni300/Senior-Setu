-- schema.sql ke BAAD ek baar chalayein.
alter table public.user_profiles add column college text, add column branch text, add column study_year text;
alter table public.senior_profiles add column photo_path text, add column verified_note text;

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profiles(id),
  path text not null unique,
  created_at timestamptz not null default now()
);
create table public.bookmarks (
  junior_id uuid not null references public.user_profiles(id),
  senior_id uuid not null references public.senior_profiles(id),
  primary key (junior_id, senior_id)
);
create table public.blocks (
  senior_id uuid not null references public.senior_profiles(id),
  junior_id uuid not null references public.user_profiles(id),
  primary key (senior_id, junior_id)
);
create table public.deletion_requests (
  user_id uuid primary key references public.user_profiles(id),
  created_at timestamptz not null default now()
);

create function public.save_account(p_name text, p_college text, p_branch text, p_year text) returns void
language plpgsql security definer set search_path = public as
$$ declare old_name text;
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'Naam zaroori hai'; end if;
  select full_name into old_name from user_profiles where id = auth.uid();
  update user_profiles set full_name = p_name, college = p_college, branch = p_branch, study_year = p_year
  where id = auth.uid();
  -- Public naam badla to dobara review.
  update senior_profiles set status = 'pending', verified_note = null, updated_at = now()
  where user_id = auth.uid() and status = 'approved' and old_name is distinct from p_name;
end $$;

-- Photo badalne par profile dobara review mein jati hai.
create function public.set_photo(p_path text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('senior');
  if p_path is not null and not (split_part(p_path, '/', 1) = auth.uid()::text
    and exists (select 1 from storage.objects where bucket_id = 'photos' and name = p_path))
    then raise exception 'Photo nahi mili'; end if;
  update senior_profiles set photo_path = p_path, updated_at = now(),
    status = case when status = 'approved' then 'pending' else status end
  where user_id = auth.uid();
  if not found then raise exception 'Pehle profile ka draft save karein'; end if;
end $$;

create function public.add_document(p_path text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('senior');
  if split_part(p_path, '/', 1) is distinct from auth.uid()::text then raise exception 'Permission nahi hai'; end if;
  insert into documents(user_id, path) values (auth.uid(), p_path);
end $$;

-- Profile badalne par purana Verified badge hat jata hai.
create function public.clear_verified() returns trigger language plpgsql as
$$ begin
  if new.updated_at is distinct from old.updated_at then new.verified_note := null; end if;
  return new;
end $$;
create trigger clear_verified before update on public.senior_profiles
  for each row execute function public.clear_verified();

create function public.admin_set_verified(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  update senior_profiles set verified_note = nullif(trim(p_note), '') where id = p_id and status = 'approved';
  if not found then raise exception 'Sirf approved profile'; end if;
  insert into audit_logs(admin_id, action, target, note) values (auth.uid(), 'verified_badge', p_id, p_note);
end $$;

create function public.profile_extras() returns table(id uuid, photo_path text, verified_note text)
language sql stable security definer set search_path = public as
$$ select id, case when show_name then photo_path end, verified_note from senior_profiles where status = 'approved' $$;

create function public.photo_is_public(p_path text) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from senior_profiles where photo_path = p_path and status = 'approved' and show_name) $$;

create function public.toggle_bookmark(p_senior uuid) returns boolean
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('junior');
  delete from bookmarks where junior_id = auth.uid() and senior_id = p_senior;
  if found then return false; end if;
  insert into bookmarks values (auth.uid(), p_senior);
  return true;
end $$;

create function public.am_i_blocked(p_senior uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from blocks where senior_id = p_senior and junior_id = auth.uid()) $$;

create function public.block_junior(p_request uuid) returns void
language plpgsql security definer set search_path = public as
$$ declare s uuid; j uuid;
begin
  perform need_role('senior');
  select r.senior_id, r.junior_id into s, j from contact_requests r join senior_profiles p on p.id = r.senior_id
  where r.id = p_request and p.user_id = auth.uid() and r.status in ('awaiting_senior','accepted');
  if s is null then raise exception 'Request nahi mili'; end if;
  insert into blocks values (s, j) on conflict do nothing;
  update contact_requests set status = 'refund_due' where id = p_request and status = 'awaiting_senior';
end $$;

create function public.check_block() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  if exists (select 1 from blocks where senior_id = new.senior_id and junior_id = new.junior_id)
    then raise exception 'Is senior ko request nahi bhej sakte'; end if;
  return new;
end $$;
create trigger check_block before insert on public.contact_requests for each row execute function public.check_block();

-- Block ke baad number dobara nahi dikhega.
create or replace function public.get_contact(p_id uuid) returns text language sql stable security definer set search_path = public as
$$ select s.contact_phone from contact_requests r join senior_profiles s on s.id = r.senior_id
   where r.id = p_id and r.junior_id = auth.uid() and r.status = 'accepted'
     and s.status = 'approved' and s.sharing_enabled
     and not exists (select 1 from blocks b where b.senior_id = r.senior_id and b.junior_id = r.junior_id) $$;

create function public.request_deletion() returns void language plpgsql security definer set search_path = public as
$$ begin
  if auth.uid() is null then raise exception 'Login karein'; end if;
  insert into deletion_requests(user_id) values (auth.uid()) on conflict do nothing;
  update senior_profiles set sharing_enabled = false, status = 'suspended', admin_note = 'Account delete request'
  where user_id = auth.uid();
end $$;

alter table public.documents enable row level security;
alter table public.bookmarks enable row level security;
alter table public.blocks enable row level security;
alter table public.deletion_requests enable row level security;
revoke all on public.documents, public.bookmarks, public.blocks, public.deletion_requests from anon, authenticated;
grant select on public.documents, public.bookmarks, public.deletion_requests to authenticated;
create policy p on public.documents for select to authenticated using (user_id = auth.uid() or public.my_role() = 'admin');
create policy p on public.bookmarks for select to authenticated using (junior_id = auth.uid());
create policy p on public.deletion_requests for select to authenticated using (user_id = auth.uid() or public.my_role() = 'admin');

revoke execute on function public.save_account(text,text,text,text), public.set_photo(text), public.add_document(text),
  public.clear_verified(), public.admin_set_verified(uuid,text), public.profile_extras(), public.photo_is_public(text),
  public.toggle_bookmark(uuid), public.am_i_blocked(uuid), public.block_junior(uuid), public.check_block(),
  public.request_deletion() from public, anon, authenticated;
grant execute on function public.profile_extras(), public.photo_is_public(text) to anon, authenticated;
grant execute on function public.save_account(text,text,text,text), public.set_photo(text), public.add_document(text),
  public.admin_set_verified(uuid,text), public.toggle_bookmark(uuid), public.am_i_blocked(uuid),
  public.block_junior(uuid), public.request_deletion(), public.my_role() to authenticated;

-- Storage: dono bucket private. Size aur type server par check hote hain. Overwrite/delete ki policy nahi hai.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types) values
  ('photos', 'photos', false, 2097152, array['image/jpeg','image/png','image/webp']),
  ('docs', 'docs', false, 5242880, array['image/jpeg','image/png','application/pdf']);
create policy ss_upload on storage.objects for insert to authenticated with check (
  bucket_id in ('photos','docs') and (storage.foldername(name))[1] = auth.uid()::text and public.my_role() = 'senior');
create policy ss_photo_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'photos' and public.photo_is_public(name));
create policy ss_own_read on storage.objects for select to authenticated using (
  bucket_id in ('photos','docs') and ((storage.foldername(name))[1] = auth.uid()::text or public.my_role() = 'admin'));
