-- 0006_audit.sql
-- Stage 7: usage history and administrative audit log (prepared, NOT applied).
--
-- Adds two durable tables that the wallet/AI foundation needs:
--   * public.ai_usage  — one row per AI run (success or failure), the customer's
--     usage history. Readable by the owning customer; written only by the
--     service role (the Worker) through the wallet ledger.
--   * public.audit_log — administrative actions (wallet adjustments, pricing
--     changes, template publishing, role changes). Written only by the service
--     role; never readable by customers.
--
-- Depends on 0002_conventions.sql (touch_updated_at, reject_mutation) and the
-- auth.users table. Money is integer minor units of one ISO currency.
--
-- APPLY THIS ONLY AFTER OWNER APPROVAL, together with 0004/0005, and only after
-- a verified backup. It is not applied by the build or by tests.

-- ---------------------------------------------------------------------------
-- AI usage history (one row per run)
-- ---------------------------------------------------------------------------

create table if not exists public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  tool text not null,
  outcome text not null check (outcome in ('success', 'failed')),
  credits_minor bigint not null default 0 check (credits_minor >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  reference text not null default '',
  provider_id text,
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  created_at timestamptz not null default now()
);

comment on table public.ai_usage is
  'One row per AI run. The customer may read their own history; only the service role writes it. Failed runs record outcome=failed and zero credits.';

create index if not exists ai_usage_user_created_idx
  on public.ai_usage (user_id, created_at desc);
create index if not exists ai_usage_tool_idx
  on public.ai_usage (user_id, tool);

alter table public.ai_usage enable row level security;

drop policy if exists "ai_usage_select_own" on public.ai_usage;
create policy "ai_usage_select_own"
  on public.ai_usage
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- No client insert/update/delete: the Worker writes these as service_role.
revoke all on public.ai_usage from public, anon, authenticated;
grant select on public.ai_usage to authenticated;

-- Append-only guard: usage rows are never updated or deleted by clients.
drop trigger if exists ai_usage_reject_mutation on public.ai_usage;
create trigger ai_usage_reject_mutation
  before update or delete on public.ai_usage
  for each row execute function public.reject_mutation();

-- ---------------------------------------------------------------------------
-- Administrative audit log (service role only)
-- ---------------------------------------------------------------------------

create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users (id) on delete set null,
  action text not null,
  target text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

comment on table public.audit_log is
  'Administrative actions (wallet adjustments, pricing, templates, roles). Written only by the service role; never readable by customers.';

create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id);

alter table public.audit_log enable row level security;
-- No policies at all: only the service role can read or write the audit log.

revoke all on public.audit_log from public, anon, authenticated;

-- Append-only guard: an audit trail must not be rewritten.
drop trigger if exists audit_log_reject_mutation on public.audit_log;
create trigger audit_log_reject_mutation
  before update or delete on public.audit_log
  for each row execute function public.reject_mutation();

-- ---------------------------------------------------------------------------
-- Service-role write helpers
-- ---------------------------------------------------------------------------

-- Record one AI usage row. Idempotent by the derived row id when supplied.
create or replace function public.ai_usage_record(
  p_id uuid,
  p_user_id uuid,
  p_tool text,
  p_outcome text,
  p_credits_minor bigint,
  p_currency text,
  p_reference text,
  p_provider_id text default null,
  p_latency_ms integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;

  insert into public.ai_usage (id, user_id, tool, outcome, credits_minor, currency, reference, provider_id, latency_ms)
  values (p_id, p_user_id, p_tool, p_outcome, p_credits_minor, p_currency, p_reference, p_provider_id, p_latency_ms)
  on conflict (id) do nothing;
end;
$$;

-- Append an administrative audit entry. Service role only.
create or replace function public.audit_record(
  p_actor_id uuid,
  p_action text,
  p_target text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;

  insert into public.audit_log (actor_id, action, target, metadata)
  values (p_actor_id, p_action, p_target, coalesce(p_metadata, '{}'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- Function grants (service role only)
-- ---------------------------------------------------------------------------

revoke all on function public.ai_usage_record(uuid, uuid, text, text, bigint, text, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.audit_record(uuid, text, text, jsonb)
  from public, anon, authenticated;

grant execute on function public.ai_usage_record(uuid, uuid, text, text, bigint, text, text, text, integer)
  to service_role;
grant execute on function public.audit_record(uuid, text, text, jsonb)
  to service_role;