-- Run ONCE in Supabase > SQL Editor (existing project). One UTR = one request, ever. Reuse is cancelled and logged for admin.
create table if not exists public.utr_attempts(
  id bigint generated always as identity primary key,
  junior_id uuid not null references public.user_profiles(id),
  senior_id uuid, utr text not null, created_at timestamptz not null default now());
alter table public.utr_attempts enable row level security;
revoke all on public.utr_attempts from anon, authenticated;
grant select on public.utr_attempts to authenticated;
drop policy if exists p on public.utr_attempts;
create policy p on public.utr_attempts for select to authenticated using (public.my_role() = 'admin');

drop function if exists public.create_request(uuid, text);
create function public.create_request(p_senior uuid, p_utr text) returns text
language plpgsql security definer set search_path = public as
$$ declare c text;
begin
  perform need_role('junior');
  p_utr := regexp_replace(coalesce(p_utr, ''), '\s', '', 'g');
  if p_utr !~ '^[0-9]{12}$' or p_utr ~ '^(.)\1{11}$' or p_utr = '123456789012' then raise exception 'Enter the real 12-digit UTR'; end if;
  if not (select payments_enabled from settings) then raise exception 'Payments are not enabled yet'; end if;
  if not exists (select 1 from senior_profiles where id = p_senior and status = 'approved' and sharing_enabled)
    then raise exception 'This senior is not taking requests right now'; end if;
  if exists (select 1 from contact_requests where utr = p_utr and status <> 'payment_rejected') then
    insert into utr_attempts(junior_id, senior_id, utr) values (auth.uid(), p_senior, p_utr);
    return 'duplicate_utr';
  end if;
  insert into contact_requests(senior_id, junior_id, utr) values (p_senior, auth.uid(), p_utr);
  return 'ok';
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'utr_once' then
    insert into utr_attempts(junior_id, senior_id, utr) values (auth.uid(), p_senior, p_utr);
    return 'duplicate_utr';
  end if;
  raise exception 'You already have an open request for this senior';
end $$;
revoke execute on function public.create_request(uuid, text) from public, anon, authenticated;
grant execute on function public.create_request(uuid, text) to authenticated;
