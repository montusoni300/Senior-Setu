-- PRICING UPDATE: junior pays Rs 50 (was Rs 10); senior earns Rs 30 per accepted contact (was Rs 2).
-- Run this ONCE in Supabase > SQL Editor on your EXISTING project. (New projects: schema.sql already has the new prices.)
-- Old Rs 10 requests, if any, stay valid and keep their old Rs 2 senior payout.

alter table public.contact_requests drop constraint if exists contact_requests_amount_paise_check;
alter table public.contact_requests
  add constraint contact_requests_amount_paise_check check (amount_paise in (1000, 5000));
alter table public.contact_requests alter column amount_paise set default 5000;

create or replace function public.my_wallet() returns table(earned_paise bigint, locked_paise bigint, paid_paise bigint, balance_paise bigint)
language sql stable security definer set search_path = public as
$$ with e as (select coalesce(sum(case when r.amount_paise = 1000 then 200 else 3000 end), 0)::bigint as v
                from contact_requests r join senior_profiles s on s.id = r.senior_id
                where s.user_id = auth.uid() and r.status = 'accepted'),
        w as (select coalesce(sum(amount_paise) filter (where status in ('pending','approved')), 0) as l,
                     coalesce(sum(amount_paise) filter (where status = 'paid'), 0) as p
                from withdrawals where user_id = auth.uid())
   select e.v, w.l, w.p, e.v - w.l - w.p from e, w $$;
