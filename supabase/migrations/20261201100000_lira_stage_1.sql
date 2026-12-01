-- Lira stage 1, slice L1.1: company opt-in and the usage ledger (docs/LIRA_STAGE_1.md).
--
-- 1. `organisations.lira_enabled` (default false). Changed only through
--    public.set_company_lira, by an owner, audited as company.lira_changed. Never granted for a
--    direct update, so no role can skip the function through the Data API.
-- 2. `lira_usage`: one row per question a manager asks Lira. It holds no question, answer or tool
--    result (decision 5: no conversation text on the server), only who, when, the token counts,
--    how many tool calls and the outcome, for the caps and cost tracking. A manager reads their
--    own rows; owner and admin read the company's. No direct insert, update or delete: rows are
--    written only by the two functions below. Row audit on insert and update.
-- 3. public.lira_begin_question: checks a trusted session, a manager of the company, Lira on and
--    the caps (20 an hour and 60 a day per user, 300 a day per company) under a per-user and a
--    per-company lock (user first, then company), so parallel tabs can't pass a cap together;
--    then inserts the pending row with the SHA-256 of a finish token the app server made.
-- 4. public.lira_finish_question: sets the outcome and token counts once, on the caller's own
--    pending row started in the last 15 minutes, and only with the finish token. The token never
--    leaves the app server, so a signed-in user calling the function directly can't overwrite the
--    counts of a question the app asked (security review M2). The caps count rows, never tokens.
--    A row begun directly through the Data API (no model call) can only be finished by its own
--    caller; it still counts against the caps (accepted: it only spends that user's and company's
--    own allowance, audited).
-- 5. private.purge_lira_usage: rows older than 400 days are deleted daily (pg_cron).
--
-- Refusals: 42501 not a manager of the company / not the owner / untrusted session; MLLI1 Lira
-- is off for the company; MLLI2 the user's hourly cap; MLLI3 the user's daily cap; MLLI4 the
-- company's daily cap; MLLI5 no such pending question; 22023 a bad value.

-- ---------------------------------------------------------------------------
-- 1. Opt-in
-- ---------------------------------------------------------------------------

alter table public.organisations
  add column lira_enabled boolean not null default false;

comment on column public.organisations.lira_enabled is
  'Whether managers may ask Lira, the ops agent (off by default). Changed only by an owner through set_company_lira.';

revoke update (lira_enabled) on table public.organisations from anon, authenticated;

create function private.set_company_lira(p_organisation_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before boolean;
begin
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can turn Lira on or off.' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'Choose on or off.' using errcode = '22023';
  end if;

  select o.lira_enabled into v_before
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  if v_before = p_enabled then
    return jsonb_build_object('lira_enabled', p_enabled, 'changed', false);
  end if;

  update public.organisations o set lira_enabled = p_enabled where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.lira_changed', 'organisations', p_organisation_id,
    jsonb_build_object('lira_enabled', v_before), jsonb_build_object('lira_enabled', p_enabled),
    null
  );
  return jsonb_build_object('lira_enabled', p_enabled, 'changed', true);
end;
$$;

revoke all on function private.set_company_lira(uuid, boolean) from public, anon;
grant execute on function private.set_company_lira(uuid, boolean) to authenticated;

create function public.set_company_lira(p_organisation_id uuid, p_enabled boolean)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_company_lira(p_organisation_id, p_enabled)
$$;

revoke all on function public.set_company_lira(uuid, boolean) from public, anon;
grant execute on function public.set_company_lira(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. lira_usage
-- ---------------------------------------------------------------------------

create table public.lira_usage (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'pending'
    constraint lira_usage_status_value
      check (status in ('pending', 'answered', 'refused', 'failed')),
  input_tokens integer not null default 0 constraint lira_usage_input_tokens check (input_tokens >= 0),
  output_tokens integer not null default 0 constraint lira_usage_output_tokens check (output_tokens >= 0),
  tool_calls smallint not null default 0 constraint lira_usage_tool_calls check (tool_calls >= 0),
  model text constraint lira_usage_model_value check (model ~ '^[A-Za-z0-9._:/@+-]{1,120}$'),
  finish_hash text constraint lira_usage_finish_hash_value check (finish_hash ~ '^[0-9a-f]{64}$'),
  constraint lira_usage_org_id_key unique (organisation_id, id)
);

comment on table public.lira_usage is
  'One row per question asked of Lira: who, when, tokens, tool calls, outcome. Never the question, the answer or a tool result. Written only by lira_begin_question and lira_finish_question; kept 400 days.';

create index lira_usage_org_created on public.lira_usage (organisation_id, created_at desc);
create index lira_usage_user_created on public.lira_usage (user_id, created_at desc);

alter table public.lira_usage enable row level security;

revoke all on table public.lira_usage from anon, authenticated;
grant select on table public.lira_usage to authenticated;

-- A manager reads their own rows; owner and admin read the company's (cost tracking).
create policy lira_usage_select on public.lira_usage
  for select to authenticated
  using (
    (
      organisation_id in (select private.user_org_ids())
      and user_id = (select private.session_uid())
    )
    or organisation_id in (select private.role_org_ids(array['owner', 'admin']))
  );

create trigger lira_usage_audit after insert or update on public.lira_usage
  for each row execute function private.audit_row_change();

-- ---------------------------------------------------------------------------
-- 3. Begin a question (caps)
-- ---------------------------------------------------------------------------

create function private.lira_begin_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_enabled boolean;
  v_id uuid;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(
      p_organisation_id, array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager']
    ) then
    raise exception 'Only a manager of this company can ask Lira.' using errcode = '42501';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/@+-]{1,120}$' then
    raise exception 'Check the model name.' using errcode = '22023';
  end if;
  if p_finish_hash is null or p_finish_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the finish token.' using errcode = '22023';
  end if;

  -- Locks, always the user's before the company's, so parallel questions (in one company or
  -- several) can't pass a cap together and two requests can't deadlock.
  perform pg_advisory_xact_lock(hashtextextended('lira_user:' || v_uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('lira_usage:' || p_organisation_id::text, 0));

  select o.lira_enabled into v_enabled from public.organisations o where o.id = p_organisation_id;
  if not coalesce(v_enabled, false) then
    raise exception 'Lira is off for your company.' using errcode = 'MLLI1';
  end if;

  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'You''ve asked 20 questions in the last hour.' using errcode = 'MLLI2';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.user_id = v_uid and u.created_at > now() - interval '1 day'
  ) >= 60 then
    raise exception 'You''ve asked 60 questions today.' using errcode = 'MLLI3';
  end if;
  if (
    select count(*) from public.lira_usage u
    where u.organisation_id = p_organisation_id and u.created_at > now() - interval '1 day'
  ) >= 300 then
    raise exception 'Your company has asked 300 questions today.' using errcode = 'MLLI4';
  end if;

  insert into public.lira_usage (organisation_id, user_id, model, finish_hash)
  values (p_organisation_id, v_uid, p_model, p_finish_hash)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.lira_begin_question(uuid, text, text) from public, anon;
grant execute on function private.lira_begin_question(uuid, text, text) to authenticated;

create function public.lira_begin_question(
  p_organisation_id uuid,
  p_model text,
  p_finish_hash text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_begin_question(p_organisation_id, p_model, p_finish_hash)
$$;

revoke all on function public.lira_begin_question(uuid, text, text) from public, anon;
grant execute on function public.lira_begin_question(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Finish a question
-- ---------------------------------------------------------------------------

create function private.lira_finish_question(
  p_usage_id uuid,
  p_finish_token text,
  p_status text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_tool_calls integer
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null then
    raise exception 'Sign in to ask Lira.' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('answered', 'refused', 'failed') then
    raise exception 'Choose an outcome.' using errcode = '22023';
  end if;
  if p_input_tokens is null or p_input_tokens < 0 or p_input_tokens > 2000000
    or p_output_tokens is null or p_output_tokens < 0 or p_output_tokens > 200000
    or p_tool_calls is null or p_tool_calls < 0 or p_tool_calls > 50 then
    raise exception 'Check the counts.' using errcode = '22023';
  end if;

  update public.lira_usage u
  set status = p_status,
      finished_at = now(),
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      tool_calls = p_tool_calls
  where u.id = p_usage_id
    and u.user_id = v_uid
    and u.status = 'pending'
    and p_finish_token is not null
    and u.finish_hash = encode(sha256(convert_to(p_finish_token, 'UTF8')), 'hex')
    and u.created_at > now() - interval '15 minutes'
    and u.organisation_id in (select private.user_org_ids());
  if not found then
    raise exception 'That question is already finished.' using errcode = 'MLLI5';
  end if;
end;
$$;

revoke all on function private.lira_finish_question(uuid, text, text, integer, integer, integer) from public, anon;
grant execute on function private.lira_finish_question(uuid, text, text, integer, integer, integer) to authenticated;

create function public.lira_finish_question(
  p_usage_id uuid,
  p_finish_token text,
  p_status text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_tool_calls integer
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.lira_finish_question(
    p_usage_id, p_finish_token, p_status, p_input_tokens, p_output_tokens, p_tool_calls
  )
$$;

revoke all on function public.lira_finish_question(uuid, text, text, integer, integer, integer) from public, anon;
grant execute on function public.lira_finish_question(uuid, text, text, integer, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Housekeeping
-- ---------------------------------------------------------------------------

-- Deletes are not row-audited (no delete trigger): the purge removes counters, not records.
create function private.purge_lira_usage()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.lira_usage u where u.created_at < now() - interval '400 days';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.purge_lira_usage() from public, anon, authenticated;

select cron.schedule('purge-lira-usage', '41 3 * * *', $$select private.purge_lira_usage()$$);
