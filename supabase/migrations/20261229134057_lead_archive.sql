-- Archive leads without changing their status, customer links, or source data.
-- Existing and newly submitted leads remain unarchived by default; existing RLS applies.
alter table public.leads add column if not exists archived_at timestamptz;
create index if not exists leads_active_queue
  on public.leads(company_id, created_at desc, id) where archived_at is null;
