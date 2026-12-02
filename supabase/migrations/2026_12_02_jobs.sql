-- Week 1: one row per episode the listener asked for.
-- Run this in the Supabase SQL editor once. The sample briefing also works
-- without this table: the server then keeps the job in memory.

create table if not exists public.jobs (
  id uuid primary key,
  user_id uuid references auth.users (id) on delete cascade,
  status text not null check (status in ('running', 'done', 'error')),
  stage text,
  progress numeric,
  result jsonb,
  error text,
  created_at timestamptz not null default now()
);

alter table public.jobs enable row level security;

drop policy if exists "own jobs: read" on public.jobs;
create policy "own jobs: read"
  on public.jobs for select
  to authenticated
  using (user_id = (select auth.uid()));

-- The Node server writes rows with the service role key, which skips these rules.
-- The browser is not granted insert or update, so a listener cannot forge a job.
