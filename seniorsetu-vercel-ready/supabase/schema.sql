-- SeniorSetu: naye (fresh) Supabase project ke SQL Editor mein ek baar chalayein.
-- Browser sirf padh sakta hai (RLS ke andar). Saare badlav neeche ke functions se hote hain.
create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('senior','junior','admin')),
  full_name text not null,
  created_at timestamptz not null default now()
);

create table public.senior_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.user_profiles(id),
  college text not null, branch text not null, graduation_year int not null,
  company_name text not null,
  job_type text not null check (job_type in ('internship','full_time','part_time')),
  role_title text not null, location text not null, joined_on date not null,
  salary text, skills text not null, summary text not null, interview_tips text not null,
  show_name boolean not null default false,
  sharing_enabled boolean not null default false,
  contact_phone text not null check (contact_phone ~ '^[0-9]{10}$'),
  status text not null default 'draft'
    check (status in ('draft','pending','approved','rejected','changes_requested','suspended')),
  admin_note text,
  updated_at timestamptz not null default now()
);

create table public.settings (
  id int primary key default 1 check (id = 1),
  payments_enabled boolean not null default false,
  upi_id text not null default '',
  payee_name text not null default ''
);
insert into public.settings default values;

create table public.contact_requests (
  id uuid primary key default gen_random_uuid(),
  senior_id uuid not null references public.senior_profiles(id),
  junior_id uuid not null references public.user_profiles(id),
  utr text not null check (utr ~ '^[0-9]{12}$'),
  amount_paise int not null default 5000 check (amount_paise = 5000),
  status text not null default 'verifying'
    check (status in ('verifying','payment_rejected','awaiting_senior','accepted','refund_due','refunded')),
  respond_by timestamptz,
  refund_ref text,
  created_at timestamptz not null default now()
);
-- Ek UTR ek hi baar, aur ek junior ki ek senior ke liye ek hi chalu request.
create unique index utr_once on public.contact_requests(utr) where status <> 'payment_rejected';
create unique index one_open_request on public.contact_requests(senior_id, junior_id)
  where status in ('verifying','awaiting_senior','accepted');

create table public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profiles(id),
  amount_paise int not null default 10000 check (amount_paise = 10000),
  upi_id text not null,
  status text not null default 'pending' check (status in ('pending','approved','paid','rejected')),
  paid_ref text, note text,
  created_at timestamptz not null default now()
);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  senior_id uuid not null references public.senior_profiles(id),
  reporter_id uuid not null references public.user_profiles(id),
  reason text not null check (length(reason) between 5 and 1000),
  created_at timestamptz not null default now()
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  admin_id uuid not null, action text not null, target uuid, note text,
  created_at timestamptz not null default now()
);

create function public.my_role() returns text language sql stable security definer set search_path = public as
$$ select role from user_profiles where id = auth.uid() $$;

create function public.need_role(r text) returns void language plpgsql security definer set search_path = public as
$$ begin if my_role() is distinct from r then raise exception 'Permission nahi hai'; end if; end $$;

-- Signup: role sirf senior ya junior. Admin signup se kabhi nahi banta.
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  insert into user_profiles(id, role, full_name) values (
    new.id,
    case when new.raw_user_meta_data->>'role' = 'senior' then 'senior' else 'junior' end,
    coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), 'User'));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.save_senior(p jsonb, submit boolean) returns void
language plpgsql security definer set search_path = public as
$$ declare k text; s text;
begin
  perform need_role('senior');
  foreach k in array array['college','branch','company_name','role_title','location','skills','summary','interview_tips'] loop
    if coalesce(trim(p->>k), '') = '' then raise exception '% zaroori hai', k; end if;
  end loop;
  select status into s from senior_profiles where user_id = auth.uid() for update;
  if s = 'suspended' then raise exception 'Profile suspended hai'; end if;
  s := case when submit then 'pending' else 'draft' end;
  insert into senior_profiles(user_id, college, branch, graduation_year, company_name, job_type, role_title,
    location, joined_on, salary, skills, summary, interview_tips, show_name, sharing_enabled, contact_phone, status)
  values (auth.uid(), p->>'college', p->>'branch', (p->>'graduation_year')::int, p->>'company_name', p->>'job_type',
    p->>'role_title', p->>'location', (p->>'joined_on')::date, p->>'salary', p->>'skills', p->>'summary',
    p->>'interview_tips', coalesce((p->>'show_name')::boolean, false),
    coalesce((p->>'sharing_enabled')::boolean, false), p->>'contact_phone', s)
  on conflict (user_id) do update set
    college = excluded.college, branch = excluded.branch, graduation_year = excluded.graduation_year,
    company_name = excluded.company_name, job_type = excluded.job_type, role_title = excluded.role_title,
    location = excluded.location, joined_on = excluded.joined_on, salary = excluded.salary,
    skills = excluded.skills, summary = excluded.summary, interview_tips = excluded.interview_tips,
    show_name = excluded.show_name, sharing_enabled = excluded.sharing_enabled,
    contact_phone = excluded.contact_phone, status = excluded.status, admin_note = null, updated_at = now();
end $$;

create function public.set_sharing(enabled boolean) returns void language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('senior');
  update senior_profiles set sharing_enabled = enabled where user_id = auth.uid();
end $$;

-- Public directory: phone aur private cheezein kabhi nahi.
create function public.directory() returns table(
  id uuid, name text, college text, branch text, graduation_year int, company_name text, job_type text,
  role_title text, location text, joined_on date, salary text, skills text, summary text,
  interview_tips text, sharing_enabled boolean)
language sql stable security definer set search_path = public as
$$ select s.id, case when s.show_name then u.full_name else 'SeniorSetu Senior' end,
     s.college, s.branch, s.graduation_year, s.company_name, s.job_type, s.role_title, s.location,
     s.joined_on, s.salary, s.skills, s.summary, s.interview_tips, s.sharing_enabled
   from senior_profiles s join user_profiles u on u.id = s.user_id
   where s.status = 'approved' order by s.joined_on desc $$;

create function public.create_request(p_senior uuid, p_utr text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('junior');
  if not (select payments_enabled from settings) then raise exception 'Payments abhi chalu nahi hain'; end if;
  if not exists (select 1 from senior_profiles where id = p_senior and status = 'approved' and sharing_enabled)
    then raise exception 'Yeh senior abhi request nahi le rahe'; end if;
  insert into contact_requests(senior_id, junior_id, utr) values (p_senior, auth.uid(), p_utr);
exception when unique_violation then
  raise exception 'Yeh UTR ya is senior ki request pehle se maujood hai';
end $$;

-- UTR sirf daalne se kuch nahi khulta. Admin apni bank history se milakar hi found = true kare.
create function public.admin_verify_payment(p_id uuid, is_received boolean) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  update contact_requests set
    status = case when is_received then 'awaiting_senior' else 'payment_rejected' end,
    respond_by = case when is_received then now() + interval '48 hours' end
  where id = p_id and status = 'verifying';
  if not found then raise exception 'Request verify ke liye nahi hai'; end if;
  insert into audit_logs(admin_id, action, target)
  values (auth.uid(), case when is_received then 'payment_ok' else 'payment_rejected' end, p_id);
end $$;

create function public.respond_request(p_id uuid, accept boolean) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('senior');
  update contact_requests r set status = case when accept then 'accepted' else 'refund_due' end
  from senior_profiles s
  where r.id = p_id and s.id = r.senior_id and s.user_id = auth.uid()
    and r.status = 'awaiting_senior' and r.respond_by > now()
    and (not accept or (s.status = 'approved' and s.sharing_enabled));
  if not found then raise exception 'Request ab accept/decline nahi ho sakti'; end if;
end $$;

create function public.admin_expire() returns void language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  update contact_requests set status = 'refund_due' where status = 'awaiting_senior' and respond_by <= now();
end $$;

create function public.admin_mark_refunded(p_id uuid, ref text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  if coalesce(trim(ref), '') = '' then raise exception 'Refund ka UTR likhein'; end if;
  update contact_requests set status = 'refunded', refund_ref = ref where id = p_id and status = 'refund_due';
  if not found then raise exception 'Request refund ke liye nahi hai'; end if;
  insert into audit_logs(admin_id, action, target, note) values (auth.uid(), 'refunded', p_id, ref);
end $$;

create function public.get_contact(p_id uuid) returns text language sql stable security definer set search_path = public as
$$ select s.contact_phone from contact_requests r join senior_profiles s on s.id = r.senior_id
   where r.id = p_id and r.junior_id = auth.uid() and r.status = 'accepted'
     and s.status = 'approved' and s.sharing_enabled $$;

create function public.my_requests() returns table(id uuid, company_name text, role_title text, status text, created_at timestamptz)
language sql stable security definer set search_path = public as
$$ select r.id, s.company_name, s.role_title, r.status, r.created_at
   from contact_requests r join senior_profiles s on s.id = r.senior_id
   where r.junior_id = auth.uid() order by r.created_at desc $$;

create function public.incoming_requests() returns table(id uuid, junior_name text, status text, respond_by timestamptz)
language sql stable security definer set search_path = public as
$$ select r.id, u.full_name, r.status, r.respond_by
   from contact_requests r join senior_profiles s on s.id = r.senior_id join user_profiles u on u.id = r.junior_id
   where s.user_id = auth.uid() and r.status in ('awaiting_senior','accepted') order by r.created_at desc $$;

-- Har accepted request (Rs 50): senior Rs 30, platform Rs 20.
create function public.my_wallet() returns table(earned_paise bigint, locked_paise bigint, paid_paise bigint, balance_paise bigint)
language sql stable security definer set search_path = public as
$$ with e as (select count(*) * 3000 as v from contact_requests r join senior_profiles s on s.id = r.senior_id
                where s.user_id = auth.uid() and r.status = 'accepted'),
        w as (select coalesce(sum(amount_paise) filter (where status in ('pending','approved')), 0) as l,
                     coalesce(sum(amount_paise) filter (where status = 'paid'), 0) as p
                from withdrawals where user_id = auth.uid())
   select e.v, w.l, w.p, e.v - w.l - w.p from e, w $$;

create function public.request_withdrawal(p_upi text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('senior');
  perform 1 from user_profiles where id = auth.uid() for update; -- double request rokne ke liye
  if coalesce(p_upi, '') !~ '^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$' then raise exception 'Sahi UPI ID likhein'; end if;
  if (select balance_paise from my_wallet()) < 10000 then raise exception 'Balance Rs 100 se kam hai'; end if;
  insert into withdrawals(user_id, upi_id) values (auth.uid(), p_upi);
end $$;

create function public.admin_withdrawal(p_id uuid, new_status text, detail text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  if new_status in ('paid','rejected') and coalesce(trim(detail), '') = ''
    then raise exception 'UTR ya wajah likhein'; end if;
  update withdrawals set status = new_status,
    paid_ref = case when new_status = 'paid' then detail end,
    note = case when new_status = 'rejected' then detail end
  where id = p_id and (
    (status = 'pending' and new_status in ('approved','rejected')) or
    (status = 'approved' and new_status in ('paid','rejected')));
  if not found then raise exception 'Yeh status badlav allowed nahi'; end if;
  insert into audit_logs(admin_id, action, target, note) values (auth.uid(), 'withdrawal_' || new_status, p_id, detail);
end $$;

create function public.admin_review(p_id uuid, new_status text, p_note text, seen_at timestamptz) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  if new_status not in ('approved','rejected','changes_requested','suspended') then raise exception 'Galat status'; end if;
  if new_status <> 'approved' and coalesce(trim(p_note), '') = '' then raise exception 'Wajah likhein'; end if;
  -- seen_at: admin ke dekhne ke baad profile badli ho to approve nahi hogi.
  update senior_profiles set status = new_status, admin_note = p_note
  where id = p_id and updated_at = seen_at
    and (status = 'pending' or (status = 'approved' and new_status = 'suspended'));
  if not found then raise exception 'Profile badal gayi hai, page refresh karein'; end if;
  insert into audit_logs(admin_id, action, target, note) values (auth.uid(), new_status, p_id, p_note);
end $$;

create function public.admin_settings(p_enabled boolean, p_upi text, p_name text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  perform need_role('admin');
  if p_enabled and (coalesce(trim(p_upi), '') = '' or coalesce(trim(p_name), '') = '')
    then raise exception 'UPI ID aur naam zaroori hain'; end if;
  update settings set payments_enabled = p_enabled, upi_id = p_upi, payee_name = p_name where id = 1;
  insert into audit_logs(admin_id, action, note) values (auth.uid(), 'settings', p_enabled::text);
end $$;

create function public.report_profile(p_senior uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as
$$ begin
  if auth.uid() is null then raise exception 'Login karein'; end if;
  insert into reports(senior_id, reporter_id, reason) values (p_senior, auth.uid(), p_reason);
end $$;

-- Permissions: pehle sab band, phir sirf zaroorat jitna.
alter table public.user_profiles enable row level security;
alter table public.senior_profiles enable row level security;
alter table public.settings enable row level security;
alter table public.contact_requests enable row level security;
alter table public.withdrawals enable row level security;
alter table public.reports enable row level security;
alter table public.audit_logs enable row level security;
revoke all on all tables in schema public from anon, authenticated;
grant select on public.user_profiles, public.senior_profiles, public.settings,
  public.contact_requests, public.withdrawals, public.reports, public.audit_logs to authenticated;
create policy p on public.user_profiles for select to authenticated using (id = auth.uid() or public.my_role() = 'admin');
create policy p on public.senior_profiles for select to authenticated using (user_id = auth.uid() or public.my_role() = 'admin');
create policy p on public.settings for select to authenticated using (true);
create policy p on public.contact_requests for select to authenticated using (public.my_role() = 'admin');
create policy p on public.withdrawals for select to authenticated using (user_id = auth.uid() or public.my_role() = 'admin');
create policy p on public.reports for select to authenticated using (public.my_role() = 'admin');
create policy p on public.audit_logs for select to authenticated using (public.my_role() = 'admin');
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.directory() to anon, authenticated;
grant execute on function public.my_role(), public.save_senior(jsonb,boolean), public.set_sharing(boolean),
  public.create_request(uuid,text), public.admin_verify_payment(uuid,boolean), public.respond_request(uuid,boolean),
  public.admin_expire(), public.admin_mark_refunded(uuid,text), public.get_contact(uuid), public.my_requests(),
  public.incoming_requests(), public.my_wallet(), public.request_withdrawal(text),
  public.admin_withdrawal(uuid,text,text), public.admin_review(uuid,text,text,timestamptz),
  public.admin_settings(boolean,text,text), public.report_profile(uuid,text) to authenticated;
