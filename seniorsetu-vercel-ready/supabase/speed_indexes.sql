-- SPEED: extra indexes for the columns the site filters on. Safe to run any number of times.
-- Run once in Supabase > SQL Editor on your existing project.
create index if not exists request_senior_idx     on public.contact_requests(senior_id);
create index if not exists documents_user_idx     on public.documents(user_id);
create index if not exists withdrawals_user_idx   on public.withdrawals(user_id, status);
create index if not exists reports_senior_idx     on public.reports(senior_id);
create index if not exists bookmarks_senior_idx   on public.bookmarks(senior_id);
create index if not exists blocks_junior_idx      on public.blocks(junior_id);
create index if not exists audit_created_idx      on public.audit_logs(created_at desc);
