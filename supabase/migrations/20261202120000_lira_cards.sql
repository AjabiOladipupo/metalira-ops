-- Lira stage 2, slice L2.2: confirmation cards and the `lira` audit channel (docs/LIRA.md
-- "How a card works").
--
-- 1. private.lira_cards: one row per card Lira proposed. It holds the capability name and the
--    exact input the person will confirm, bound to that person and company, with the SHA-256 of
--    the card token the panel holds (the token itself is never stored). A card lives 10 minutes
--    and is confirmed at most once. In schema private: no role but the definer functions below
--    reads or writes it, so no signed-in user can make, read or change a card through the Data
--    API. Rows older than a day are deleted when the next card is issued for the company.
-- 2. public.lira_card_issue / lira_card_take / lira_card_finish: called only by the app server
--    with the secret key (granted to service_role only, never to authenticated or anon).
--    - issue: the propose tool, after the role, module, schema and preview checks, stores a card
--      for a manager of a company with Lira on.
--    - take: the person's Confirm click. Atomically marks the card confirmed, only for the same
--      person and company, with the right token, unexpired and never confirmed before; and arms
--      it with the SHA-256 of a second, server-only token (the arm token) for at most 5 minutes.
--    - finish: records the outcome and disarms the card at once.
-- 3. private.audit_log_set_channel: a row's channel is `lira` when the request carries the
--    `x-metalira-lira-card` header with the arm token of a card that is armed now, for the same
--    company as the audit row, and (for a signed-in request) the same person. The arm token is
--    made on the app server for each confirm and never sent to the browser, so a signed-in user
--    can't label their own Data API calls `lira`; the secret key's own writes inside a confirmed
--    card (invoice drafts) are labelled `lira` the same way. `lira` is still never taken from the
--    `x-metalira-channel` header or the transaction setting. The channel stays a label only.
--
-- Refusals (lira_card_issue / lira_card_take): MLLC1 no such card for this person and company,
-- or a wrong token; MLLC2 expired; MLLC3 already confirmed; MLLC4 Lira is off for the company;
-- 42501 not a manager of the company; 22023 a bad value.

-- ---------------------------------------------------------------------------
-- 1. Cards
-- ---------------------------------------------------------------------------

create table private.lira_cards (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  capability text not null
    constraint lira_cards_capability_value check (capability ~ '^[a-z_]{1,40}(\.[a-z_]{1,40}){1,3}$'),
  input jsonb not null
    constraint lira_cards_input_object check (jsonb_typeof(input) = 'object'),
  input_sha256 text not null constraint lira_cards_input_sha check (input_sha256 ~ '^[0-9a-f]{64}$'),
  token_sha256 text not null constraint lira_cards_token_sha check (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  arm_sha256 text constraint lira_cards_arm_sha check (arm_sha256 ~ '^[0-9a-f]{64}$'),
  armed_until timestamptz,
  outcome text constraint lira_cards_outcome_value check (outcome in ('done', 'refused', 'failed')),
  finished_at timestamptz
);

comment on table private.lira_cards is
  'Confirmation cards Lira proposed (slice L2.2): capability and exact input, bound to a person and company, single use, 10 minutes. Written only by lira_card_issue, lira_card_take and lira_card_finish (secret key). Kept one day.';

create index lira_cards_org_created on private.lira_cards (organisation_id, created_at);
create unique index lira_cards_arm_sha on private.lira_cards (arm_sha256) where arm_sha256 is not null;

alter table private.lira_cards enable row level security;
revoke all on table private.lira_cards from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Issue, take, finish (secret key only)
-- ---------------------------------------------------------------------------

create function private.lira_card_issue(
  p_organisation_id uuid,
  p_user_id uuid,
  p_capability text,
  p_input jsonb,
  p_input_sha256 text,
  p_token_sha256 text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_enabled boolean;
  v_id uuid;
begin
  if p_organisation_id is null or p_user_id is null then
    raise exception 'Check the card.' using errcode = '22023';
  end if;
  if p_capability is null or p_capability !~ '^[a-z_]{1,40}(\.[a-z_]{1,40}){1,3}$' then
    raise exception 'Check the capability.' using errcode = '22023';
  end if;
  if p_input is null or jsonb_typeof(p_input) <> 'object' or octet_length(p_input::text) > 16000 then
    raise exception 'Check the card input.' using errcode = '22023';
  end if;
  if p_input_sha256 is null or p_input_sha256 !~ '^[0-9a-f]{64}$'
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card hashes.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and m.role::text = any (array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'])
  ) then
    raise exception 'Only a manager of this company can use Lira.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  -- Keep a day of cards per company, no more.
  delete from private.lira_cards c
  where c.organisation_id = p_organisation_id and c.created_at < now() - interval '1 day';

  insert into private.lira_cards (
    organisation_id, user_id, capability, input, input_sha256, token_sha256, expires_at
  )
  values (
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256,
    now() + interval '10 minutes'
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.lira_card_issue(uuid, uuid, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_card_issue(uuid, uuid, text, jsonb, text, text)
  to service_role;

create function public.lira_card_issue(
  p_organisation_id uuid,
  p_user_id uuid,
  p_capability text,
  p_input jsonb,
  p_input_sha256 text,
  p_token_sha256 text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_card_issue(
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256
  )
$$;

revoke all on function public.lira_card_issue(uuid, uuid, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.lira_card_issue(uuid, uuid, text, jsonb, text, text)
  to service_role;

-- The Confirm click: the card's capability and input, once.
create function private.lira_card_take(
  p_card_id uuid,
  p_organisation_id uuid,
  p_user_id uuid,
  p_token_sha256 text,
  p_arm_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_card private.lira_cards%rowtype;
  v_enabled boolean;
begin
  if p_card_id is null or p_organisation_id is null or p_user_id is null
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$'
    or p_arm_sha256 is null or p_arm_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card.' using errcode = '22023';
  end if;

  select * into v_card from private.lira_cards c where c.id = p_card_id for update;
  -- One answer for every mismatch, so a probe learns nothing about other people's cards.
  if not found
    or v_card.organisation_id <> p_organisation_id
    or v_card.user_id <> p_user_id
    or v_card.token_sha256 <> p_token_sha256 then
    raise exception 'That card wasn''t found.' using errcode = 'MLLC1';
  end if;
  if v_card.confirmed_at is not null then
    raise exception 'That card was already used.' using errcode = 'MLLC3';
  end if;
  if v_card.expires_at <= now() then
    raise exception 'That card has expired.' using errcode = 'MLLC2';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = p_user_id
      and m.role::text = any (array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'])
  ) then
    raise exception 'Only a manager of this company can use Lira.' using errcode = '42501';
  end if;
  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLC4';
  end if;

  update private.lira_cards c
  set confirmed_at = now(),
      arm_sha256 = p_arm_sha256,
      armed_until = now() + interval '5 minutes'
  where c.id = p_card_id;

  return jsonb_build_object(
    'capability', v_card.capability,
    'input', v_card.input,
    'input_sha256', v_card.input_sha256
  );
end;
$$;

revoke all on function private.lira_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_card_take(uuid, uuid, uuid, text, text) to service_role;

create function public.lira_card_take(
  p_card_id uuid,
  p_organisation_id uuid,
  p_user_id uuid,
  p_token_sha256 text,
  p_arm_sha256 text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_card_take(
    p_card_id, p_organisation_id, p_user_id, p_token_sha256, p_arm_sha256
  )
$$;

revoke all on function public.lira_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.lira_card_take(uuid, uuid, uuid, text, text) to service_role;

-- After the change ran (or was refused): the outcome, and the arm token stops working at once.
create function private.lira_card_finish(p_card_id uuid, p_outcome text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_card_id is null or p_outcome is null or p_outcome not in ('done', 'refused', 'failed') then
    raise exception 'Check the outcome.' using errcode = '22023';
  end if;
  update private.lira_cards c
  set outcome = p_outcome, finished_at = now(), arm_sha256 = null, armed_until = null
  where c.id = p_card_id and c.confirmed_at is not null and c.finished_at is null;
end;
$$;

revoke all on function private.lira_card_finish(uuid, text) from public, anon, authenticated;
grant execute on function private.lira_card_finish(uuid, text) to service_role;

create function public.lira_card_finish(p_card_id uuid, p_outcome text)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_card_finish(p_card_id, p_outcome)
$$;

revoke all on function public.lira_card_finish(uuid, text) from public, anon, authenticated;
grant execute on function public.lira_card_finish(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The `lira` channel
-- ---------------------------------------------------------------------------

-- Whether the arm token names a card armed now, for this company and (signed in) this person.
-- Called only from the audit trigger. Never raises.
create function private.lira_card_armed(p_arm_token text, p_organisation_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if p_arm_token is null or length(p_arm_token) < 32 or length(p_arm_token) > 128
    or p_organisation_id is null then
    return false;
  end if;
  return exists (
    select 1 from private.lira_cards c
    where c.arm_sha256 = encode(sha256(convert_to(p_arm_token, 'UTF8')), 'hex')
      and c.armed_until > now()
      and c.organisation_id = p_organisation_id
      and (v_uid is null or c.user_id = v_uid)
  );
exception when others then
  return false;
end;
$$;

revoke all on function private.lira_card_armed(text, uuid) from public, anon;
grant execute on function private.lira_card_armed(text, uuid) to authenticated, service_role;

-- As before (20261119100000_clients_contacts), plus step 0: an armed Lira card's arm token.
create or replace function private.audit_log_set_channel()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_local text;
  v_header text;
  v_card text;
  v_claims text;
  v_role text;
begin
  new.channel := 'web';
  begin
    v_local := nullif(current_setting('metalira.audit_channel', true), '');
    v_claims := nullif(current_setting('request.jwt.claims', true), '');
    v_header := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-channel';
    v_card := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-metalira-lira-card';
    if v_claims is not null then
      v_role := v_claims::jsonb ->> 'role';
    end if;
  exception when others then
    return new;
  end;

  -- Only a signed-in or secret-key request can carry a card's arm token: a header on any other
  -- request (anon) is ignored without calling the check, which anon may not run.
  if v_card is not null and coalesce(v_role, 'service_role') in ('authenticated', 'service_role') then
    begin
      if private.lira_card_armed(v_card, new.organisation_id) then
        new.channel := 'lira';
      end if;
    exception when others then
      null;
    end;
  end if;

  if new.channel = 'lira' then
    null;
  elsif v_local in ('web', 'worker_app', 'import', 'system') then
    new.channel := v_local;
  elsif v_header in ('web', 'worker_app', 'import') then
    new.channel := v_header;
  elsif v_claims is null or v_role = 'service_role' then
    new.channel := 'system';
  end if;
  return new;
end;
$$;

revoke all on function private.audit_log_set_channel() from public, anon, authenticated;
