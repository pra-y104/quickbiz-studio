-- 0007_wallet_ops_referrals_projects.sql
-- Stage 7: DB-ledger helpers, referral persistence and saved projects.
-- Prepared, NOT applied. Apply only after owner approval + verified backup,
-- together with 0004/0005/0006.
--
-- Contents:
--   * wallet_settle_reservation / wallet_release_reservation — service-role
--     helpers the DbWalletLedger calls by reservation id (0004 only exposes
--     owner-callable reserve/release and wallet_id-based credit/debit).
--   * wallet_adjust_admin — audited admin wallet adjustment.
--   * referrals — unique codes, tamper-resistant attribution, idempotent reward.
--   * projects — persistent saved AI/design/video projects (RLS, owner-only).
--
-- Depends on 0002 (touch_updated_at, reject_mutation), 0004 (wallets,
-- wallet_entries, wallet_insert_entry, wallet_credit), 0006 (audit_log).

-- ---------------------------------------------------------------------------
-- Reservation settle/release by id (service role)
-- ---------------------------------------------------------------------------

-- Release the hold first (frees available balance), then debit the actual cost.
-- Both entries use deterministic ids so a retry is idempotent. Releasing first
-- means a failed debit can never leave the customer charged without a result.
create or replace function public.wallet_settle_reservation(
  p_reservation_id text,
  p_actual_cost_minor bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res public.wallet_entries;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;

  select * into v_res
  from public.wallet_entries
  where id = p_reservation_id and kind = 'reserve'
  for update;

  if v_res.id is null then
    raise exception 'reservation not found' using errcode = 'no_data_found';
  end if;

  -- Release the hold (idempotent id).
  perform public.wallet_insert_entry(
    v_res.wallet_id, v_res.id || '-release', 'release',
    v_res.amount_minor, v_res.currency, v_res.reference
  );

  -- Debit the actual cost (idempotent id). Zero cost = no debit.
  if p_actual_cost_minor > 0 then
    perform public.wallet_insert_entry(
      v_res.wallet_id, v_res.id || '-settle', 'debit',
      p_actual_cost_minor, v_res.currency, v_res.reference
    );
  end if;
end;
$$;

-- Release a reservation without spending (service role).
create or replace function public.wallet_release_reservation(p_reservation_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res public.wallet_entries;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;

  select * into v_res
  from public.wallet_entries
  where id = p_reservation_id and kind = 'reserve'
  for update;

  if v_res.id is null then
    raise exception 'reservation not found' using errcode = 'no_data_found';
  end if;

  perform public.wallet_insert_entry(
    v_res.wallet_id, v_res.id || '-release', 'release',
    v_res.amount_minor, v_res.currency, v_res.reference
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Audited admin wallet adjustment (service role)
-- ---------------------------------------------------------------------------

-- Credits (positive) or debits (negative) a user's wallet and writes an audit
-- entry in the same transaction. The actor id is the admin who authorised it.
create or replace function public.wallet_adjust_admin(
  p_user_id uuid,
  p_amount_minor bigint,
  p_currency text,
  p_reason text,
  p_actor_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_wallet_id uuid;
  v_entry_id text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;
  if p_amount_minor = 0 then
    raise exception 'amount must be non-zero' using errcode = 'check_violation';
  end if;

  select id into v_wallet_id from public.wallets where user_id = p_user_id;
  if v_wallet_id is null then
    insert into public.wallets (user_id, currency)
    values (p_user_id, p_currency)
    on conflict (user_id) do nothing
    returning id into v_wallet_id;
  end if;
  if v_wallet_id is null then
    select id into v_wallet_id from public.wallets where user_id = p_user_id;
  end if;

  v_entry_id := 'admin:' || p_actor_id || ':' || gen_random_uuid()::text;

  if p_amount_minor > 0 then
    perform public.wallet_insert_entry(v_wallet_id, v_entry_id, 'credit', p_amount_minor, p_currency, coalesce(p_reason, ''));
  else
    perform public.wallet_insert_entry(v_wallet_id, v_entry_id, 'debit', -p_amount_minor, p_currency, coalesce(p_reason, ''));
  end if;

  insert into public.audit_log (actor_id, action, target, metadata)
  values (
    p_actor_id,
    'wallet.adjust',
    p_user_id::text,
    jsonb_build_object('amount_minor', p_amount_minor, 'currency', p_currency, 'reason', coalesce(p_reason, ''))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Referrals
-- ---------------------------------------------------------------------------

create table if not exists public.referral_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code text not null unique check (code ~ '^[A-Za-z0-9]{4,24}$'),
  created_at timestamptz not null default now()
);

comment on table public.referral_codes is
  'One unique referral code per user. A user cannot change it once set.';

alter table public.referral_codes enable row level security;

drop policy if exists "referral_codes_select_own" on public.referral_codes;
create policy "referral_codes_select_own"
  on public.referral_codes for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.referral_codes from public, anon, authenticated;
grant select on public.referral_codes to authenticated;

create table if not exists public.referral_attributions (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references auth.users (id) on delete cascade,
  referee_id uuid not null unique references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'eligible', 'rewarded')),
  reward_minor bigint not null default 0 check (reward_minor >= 0),
  created_at timestamptz not null default now(),
  rewarded_at timestamptz,
  constraint referral_no_self check (referrer_id <> referee_id)
);

comment on table public.referral_attributions is
  'One attribution per referee (unique referee_id prevents duplicate/self rewards). Reward is credited exactly once by the service role.';

create index if not exists referral_attributions_referrer_idx
  on public.referral_attributions (referrer_id, created_at desc);

alter table public.referral_attributions enable row level security;

drop policy if exists "referral_attributions_select_own" on public.referral_attributions;
create policy "referral_attributions_select_own"
  on public.referral_attributions for select to authenticated
  using ((select auth.uid()) = referrer_id or (select auth.uid()) = referee_id);

revoke all on public.referral_attributions from public, anon, authenticated;
grant select on public.referral_attributions to authenticated;

-- Set (once) a user's referral code. The user id is passed explicitly by the
-- authenticated API route (which derives it from the verified token); the
-- service-role client has no auth.uid(), so the route is the authorization
-- boundary and this function trusts the service role.
create or replace function public.referral_set_code(p_user_id uuid, p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;
  if p_code !~ '^[A-Za-z0-9]{4,24}$' then
    raise exception 'invalid code' using errcode = 'check_violation';
  end if;

  insert into public.referral_codes (user_id, code)
  values (p_user_id, p_code)
  on conflict (user_id) do nothing;

  if not found then
    raise exception 'code already set' using errcode = 'check_violation';
  end if;
end;
$$;

-- Attribute a new referee to a code. Rejects self-referral and duplicates. The
-- referee id is passed by the authenticated route and must be the caller.
create or replace function public.referral_attribute(p_referee_id uuid, p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_referrer uuid;
  v_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;

  select user_id into v_referrer from public.referral_codes where code = p_code;
  if v_referrer is null then
    raise exception 'unknown referral code' using errcode = 'no_data_found';
  end if;
  if v_referrer = p_referee_id then
    raise exception 'self-referral refused' using errcode = 'check_violation';
  end if;

  insert into public.referral_attributions (referrer_id, referee_id)
  values (v_referrer, p_referee_id)
  on conflict (referee_id) do nothing
  returning id into v_id;

  if v_id is null then
    raise exception 'already attributed' using errcode = 'check_violation';
  end if;
  return v_id;
end;
$$;

-- Reward a pending/eligible attribution exactly once (service role). Credits the
-- referrer's wallet with a deterministic id so a replay cannot double-pay.
create or replace function public.referral_reward(
  p_attribution_id uuid,
  p_amount_minor bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attr public.referral_attributions;
  v_wallet_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'forbidden' using errcode = 'insufficient_privilege';
  end if;

  select * into v_attr from public.referral_attributions where id = p_attribution_id for update;
  if v_attr.id is null then
    raise exception 'unknown attribution' using errcode = 'no_data_found';
  end if;
  if v_attr.status = 'rewarded' then
    return; -- idempotent
  end if;

  select id into v_wallet_id from public.wallets where user_id = v_attr.referrer_id;
  if v_wallet_id is null then
    insert into public.wallets (user_id, currency) values (v_attr.referrer_id, 'USD')
    on conflict (user_id) do nothing returning id into v_wallet_id;
  end if;
  if v_wallet_id is null then
    select id into v_wallet_id from public.wallets where user_id = v_attr.referrer_id;
  end if;

  perform public.wallet_credit(v_wallet_id, 'ref:' || p_attribution_id, p_amount_minor, 'USD', 'referral');
  update public.referral_attributions
  set status = 'rewarded', reward_minor = p_amount_minor, rewarded_at = now()
  where id = p_attribution_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Saved projects (AI / design / video)
-- ---------------------------------------------------------------------------

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('ai', 'design', 'video')),
  title text not null default '',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.projects is
  'Persistent saved projects. Owners may read/insert/update/delete their own; nobody else.';

create index if not exists projects_user_updated_idx on public.projects (user_id, updated_at desc);

alter table public.projects enable row level security;

drop policy if exists "projects_select_own" on public.projects;
create policy "projects_select_own" on public.projects
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "projects_insert_own" on public.projects;
create policy "projects_insert_own" on public.projects
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "projects_update_own" on public.projects;
create policy "projects_update_own" on public.projects
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "projects_delete_own" on public.projects;
create policy "projects_delete_own" on public.projects
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.projects from public, anon;
grant select, insert, update, delete on public.projects to authenticated;

drop trigger if exists projects_touch_updated_at on public.projects;
create trigger projects_touch_updated_at
  before update on public.projects
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Function grants (service role only)
-- ---------------------------------------------------------------------------

revoke all on function public.wallet_settle_reservation(text, bigint) from public, anon, authenticated;
revoke all on function public.wallet_release_reservation(text) from public, anon, authenticated;
revoke all on function public.wallet_adjust_admin(uuid, bigint, text, text, uuid) from public, anon, authenticated;
revoke all on function public.referral_set_code(uuid, text) from public, anon, authenticated;
revoke all on function public.referral_attribute(uuid, text) from public, anon;
revoke all on function public.referral_reward(uuid, bigint) from public, anon, authenticated;

grant execute on function public.wallet_settle_reservation(text, bigint) to service_role;
grant execute on function public.wallet_release_reservation(text) to service_role;
grant execute on function public.wallet_adjust_admin(uuid, bigint, text, text, uuid) to service_role;
grant execute on function public.referral_set_code(uuid, text) to service_role;
grant execute on function public.referral_attribute(uuid, text) to service_role;
grant execute on function public.referral_reward(uuid, bigint) to service_role;