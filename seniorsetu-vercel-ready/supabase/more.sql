-- features.sql ke BAAD ek baar chalayein.
alter table public.user_profiles add column phone text, add column photo_path text;
alter table public.senior_profiles add column logo_path text, add column approved_at timestamptz;
alter table public.reports add column resolved boolean not null default false;

-- Draft adhoora save ho sake, par draft ke alawa sab fields zaroori.
alter table public.senior_profiles
  alter column college drop not null, alter column branch drop not null, alter column graduation_year drop not null,
  alter column company_name drop not null, alter column job_type drop not null, alter column role_title drop not null,
  alter column location drop not null, alter column joined_on drop not null, alter column skills drop not null,
  alter column summary drop not null, alter column interview_tips drop not null, alter column contact_phone drop not null,
  add constraint complete_unless_draft check (status in ('draft','suspended') or num_nulls(college, branch,
    graduation_year, company_name, job_type, role_title, location, joined_on, skills, summary, interview_tips, contact_phone) = 0);

create index senior_status_idx on public.senior_profiles(status);
create index senior_company_idx on public.senior_profiles(company_name);
create index senior_joined_idx on public.senior_profiles(joined_on desc);
create index request_junior_idx on public.contact_requests(junior_id);
create index request_status_idx on public.contact_requests(status);

create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as
$$ declare m jsonb := new.raw_user_meta_data; r text;
begin
  r := case when m->>'role' = 'senior' then 'senior' else 'junior' end;
  insert into user_profiles(id, role, full_name, phone, college, branch, study_year) values (
    new.id, r, coalesce(nullif(trim(m->>'full_name'), ''), 'User'), nullif(m->>'phone', ''),
    nullif(m->>'college', ''), nullif(m->>'branch', ''), nullif(m->>'year', ''));
  return new;
end $$;

create or replace function public.save_senior(p jsonb, submit boolean) returns void
language plpgsql security definer set search_path = public as
$$ declare k text; s text;
begin
  perform need_role('senior');
  if submit then
    foreach k in array array['college','branch','graduation_year','company_name','job_type','role_title','location',
      'joined_on','skills','summary','interview_tips','contact_phone'] loop
      if coalesce(trim(p->>k), '') = '' then raise exception '% zaroori hai', k; end if;
    end loop;
    if (p->>'joined_on')::date > current_date then raise exception 'Joining date aage ki nahi ho sakti'; end if;
  end if;
  select status into s from senior_profiles where user_id = auth.uid() for update;
  if s = 'suspended' then raise exception 'Profile suspended hai'; end if;
  s := case when submit then 'pending' else 'draft' end;
  insert into senior_profiles(user_id, status) values (auth.uid(), 'draft') on conflict (user_id) do nothing;
  update senior_profiles set
    college = nullif(p->>'college',''), branch = nullif(p->>'branch',''),
    graduation_year = nullif(p->>'graduation_year','')::int, company_name = nullif(p->>'company_name',''),
    job_type = nullif(p->>'job_type',''), role_title = nullif(p->>'role_title',''), location = nullif(p->>'location',''),
    joined_on = nullif(p->>'joined_on','')::date, salary = nullif(p->>'salary',''), skills = nullif(p->>'skills',''),
    summary = nullif(p->>'summary',''), interview_tips = nullif(p->>'interview_tips',''),
    show_name = coalesce((p->>'show_name')::boolean, false),
    sharing_enabled = coalesce((p->>'sharing_enabled')::boolean, false),
    contact_phone = nullif(p->>'contact_phone',''), status = s, admin_note = null, updated_at = now()
  where user_id = auth.uid();
end $$;

create function public.stamp_approved() returns trigger language plpgsql as
$$ begin
  if new.status = 'approved' and old.status is distinct from 'approved' then new.approved_at := now(); end if;
  return new;
end $$;
create trigger stamp_approved before update on public.senior_profiles for each row execute function public.stamp_approved();

create function public.set_my_photo(p_path text) returns void language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('junior');
  if p_path is not null and not (split_part(p_path,'/',1) = auth.uid()::text
    and exists (select 1 from storage.objects where bucket_id = 'photos' and name = p_path))
    then raise exception 'Photo nahi mili'; end if;
  update user_profiles set photo_path = p_path where id = auth.uid();
end $$;
create policy ss_junior_photo on storage.objects for insert to authenticated with check (
  bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text and public.my_role() = 'junior');

create function public.set_logo(p_path text) returns void language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('senior');
  if p_path is not null and not (split_part(p_path,'/',1) = auth.uid()::text
    and exists (select 1 from storage.objects where bucket_id = 'photos' and name = p_path))
    then raise exception 'Logo nahi mila'; end if;
  update senior_profiles set logo_path = p_path, updated_at = now(),
    status = case when status = 'approved' then 'pending' else status end where user_id = auth.uid();
  if not found then raise exception 'Pehle profile ka draft save karein'; end if;
end $$;

create or replace function public.photo_is_public(p_path text) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from senior_profiles where status = 'approved'
     and ((photo_path = p_path and show_name) or logo_path = p_path)) $$;

drop function public.profile_extras();
create function public.profile_extras() returns table(id uuid, photo_path text, verified_note text, logo_path text, approved_at timestamptz)
language sql stable security definer set search_path = public as
$$ select id, case when show_name then photo_path end, verified_note, logo_path, approved_at
   from senior_profiles where status = 'approved' $$;

drop function public.my_requests();
create function public.my_requests() returns table(id uuid, company_name text, role_title text, status text,
  created_at timestamptz, utr text, refund_ref text)
language sql stable security definer set search_path = public as
$$ select r.id, s.company_name, s.role_title, r.status, r.created_at, r.utr, r.refund_ref
   from contact_requests r join senior_profiles s on s.id = r.senior_id
   where r.junior_id = auth.uid() order by r.created_at desc $$;

-- Simple spam rok.
create function public.limit_requests() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  if (select count(*) from contact_requests where junior_id = new.junior_id and created_at > now() - interval '1 hour') >= 5
    then raise exception 'Bahut zyada requests. Ek ghante baad try karein'; end if;
  return new;
end $$;
create trigger limit_requests before insert on public.contact_requests for each row execute function public.limit_requests();
create function public.limit_reports() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  if (select count(*) from reports where reporter_id = new.reporter_id and created_at > now() - interval '1 day') >= 5
    then raise exception 'Aaj ki report limit poori ho gayi'; end if;
  return new;
end $$;
create trigger limit_reports before insert on public.reports for each row execute function public.limit_reports();

create function public.admin_resolve_report(p_id uuid) returns void language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  update reports set resolved = true where id = p_id;
  insert into audit_logs(admin_id, action, target) values (auth.uid(), 'report_resolved', p_id);
end $$;

revoke execute on function public.stamp_approved(), public.set_my_photo(text), public.set_logo(text),
  public.profile_extras(), public.my_requests(), public.limit_requests(), public.limit_reports(),
  public.admin_resolve_report(uuid) from public, anon, authenticated;
grant execute on function public.profile_extras() to anon, authenticated;
grant execute on function public.set_my_photo(text), public.set_logo(text), public.my_requests(),
  public.admin_resolve_report(uuid) to authenticated;

alter function public.clear_verified() set search_path = public;
alter function public.stamp_approved() set search_path = public;
