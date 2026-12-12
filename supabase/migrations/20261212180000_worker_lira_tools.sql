-- Slice 9.7: worker Lira, tools, cards and screens (docs/PHASE_9.md "What 9.7 built"; the former stage
-- W.2, docs/LIRA.md "Stage W"). Built on 9.6 (migration 20261212170000_worker_lira_settings.sql): the
-- shipping gate, the owner's switch, the notice reading, the worker's own switch and the caps stay as
-- 9.6 made them. Every function here is new.
--
-- 1. `private.lira_cards.audience` gains 'worker': a worker's cards (asking for leave, saying a day is
--    wrong) are never taken as a manager's or a supervisor's, and the reverse (MLLC1).
-- 2. private.worker_lira_allowed_for(org, user): what 9.6's lira_begin_worker_question checks, for a
--    named user (the card store runs with the secret key, so there is no session): a worker login
--    whose own record is employed, the company's switch, the gate, the plan, the worker's own switch
--    and the current Lira notice read.
-- 3. lira_worker_card_issue / lira_worker_card_take (secret key only), as the supervisor's: a card is
--    issued and taken only while worker Lira is allowed for that worker (MLLC4 otherwise), taken once
--    (MLLC3), within 10 minutes (MLLC2), by the same worker and company (MLLC1). lira_card_finish and
--    the `lira` channel are unchanged and serve every audience.
-- 4. public.my_payslip_explain(org, payslip): the stored calculation trace of one of the signed-in
--    worker's own released payslips (steps: label, formula, the numbers the engine used and the
--    value), for `me.payslip_explain`, which explains it and never recomputes. The worker's own
--    records only (private.my_self_worker_ids(), as my_payslips), released runs only; 42501 for
--    anyone else's payslip, a payslip of a run not released, or no session.
--
-- No new tables, so no new policies, areas or isolation entries.

-- ---------------------------------------------------------------------------------------------
-- 1. Audience
-- ---------------------------------------------------------------------------------------------

alter table private.lira_cards
  drop constraint lira_cards_audience_value,
  add constraint lira_cards_audience_value check (audience in ('manager', 'supervisor', 'worker'));

-- ---------------------------------------------------------------------------------------------
-- 2. Whether worker Lira is allowed for a named worker login
-- ---------------------------------------------------------------------------------------------

create function private.worker_lira_allowed_for(p_organisation_id uuid, p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_setting record;
  v_choice record;
begin
  if p_organisation_id is null or p_user_id is null then
    return false;
  end if;
  select w.id into v_worker
  from public.memberships m
  join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
  where m.organisation_id = p_organisation_id
    and m.user_id = p_user_id
    and m.role = 'worker'
    and w.status = 'active'
    and (w.end_date is null or w.end_date >= private.org_today(m.organisation_id))
  limit 1;
  if v_worker is null then
    return false;
  end if;
  select * into v_setting from private.worker_lira_setting(p_organisation_id);
  if not v_setting.enabled
    or not private.worker_lira_gate_open(v_setting.privacy_version)
    or not private.worker_lira_on_plan(p_organisation_id) then
    return false;
  end if;
  select * into v_choice from private.worker_lira_choice_state(p_organisation_id, v_worker);
  return not v_choice.switched_off and v_choice.notice_version is not null;
end;
$$;

revoke all on function private.worker_lira_allowed_for(uuid, uuid) from public, anon, authenticated;
grant execute on function private.worker_lira_allowed_for(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. A worker's cards (secret key only)
-- ---------------------------------------------------------------------------------------------

create function private.lira_worker_card_issue(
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
  if not private.worker_lira_allowed_for(p_organisation_id, p_user_id) then
    raise exception 'Lira for workers is off for you.' using errcode = 'MLLC4';
  end if;

  delete from private.lira_cards c
  where c.organisation_id = p_organisation_id and c.created_at < now() - interval '1 day';

  insert into private.lira_cards (
    organisation_id, user_id, capability, input, input_sha256, token_sha256, expires_at, audience
  )
  values (
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256,
    now() + interval '10 minutes', 'worker'
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.lira_worker_card_issue(uuid, uuid, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_worker_card_issue(uuid, uuid, text, jsonb, text, text)
  to service_role;

create function public.lira_worker_card_issue(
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
  select private.lira_worker_card_issue(
    p_organisation_id, p_user_id, p_capability, p_input, p_input_sha256, p_token_sha256
  )
$$;

revoke all on function public.lira_worker_card_issue(uuid, uuid, text, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.lira_worker_card_issue(uuid, uuid, text, jsonb, text, text)
  to service_role;

create function private.lira_worker_card_take(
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
begin
  if p_card_id is null or p_organisation_id is null or p_user_id is null
    or p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$'
    or p_arm_sha256 is null or p_arm_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Check the card.' using errcode = '22023';
  end if;

  select * into v_card from private.lira_cards c where c.id = p_card_id for update;
  -- One answer for every mismatch, a manager's or a supervisor's card included.
  if not found
    or v_card.audience <> 'worker'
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
  -- Switched off by the owner or the worker since the card was made, or the gate closed: refused.
  if not private.worker_lira_allowed_for(p_organisation_id, p_user_id) then
    raise exception 'Lira for workers is off for you.' using errcode = 'MLLC4';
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

revoke all on function private.lira_worker_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function private.lira_worker_card_take(uuid, uuid, uuid, text, text)
  to service_role;

create function public.lira_worker_card_take(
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
  select private.lira_worker_card_take(
    p_card_id, p_organisation_id, p_user_id, p_token_sha256, p_arm_sha256
  )
$$;

revoke all on function public.lira_worker_card_take(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.lira_worker_card_take(uuid, uuid, uuid, text, text)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. The stored trace of one of the worker's own released payslips
-- ---------------------------------------------------------------------------------------------

create function private.my_payslip_explain(p_organisation_id uuid, p_payslip_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row record;
begin
  if v_uid is null or p_organisation_id is null or p_payslip_id is null then
    raise exception 'Sign in to the worker app to see your payslips.' using errcode = '42501';
  end if;
  select s.trace, r.period_start, r.period_end, r.pay_date
    into v_row
  from public.payslips s
  join public.payroll_runs r on r.organisation_id = s.organisation_id and r.id = s.run_id
  where s.organisation_id = p_organisation_id
    and s.id = p_payslip_id
    and s.worker_id in (select private.my_self_worker_ids())
    and r.status = 'released';
  if not found then
    raise exception 'That payslip isn''t one of yours.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'period_start', v_row.period_start,
    'period_end', v_row.period_end,
    'pay_date', v_row.pay_date,
    'trace_version', v_row.trace -> 'trace_version',
    -- Steps as the engine stored them: label, formula, inputs (numbers), value in kobo. No names.
    'steps', coalesce((
      select jsonb_agg(jsonb_build_object(
          'step', st -> 'step',
          'label', st -> 'label',
          'formula', st -> 'formula',
          'inputs', st -> 'inputs',
          'value_kobo', st -> 'value_kobo'
        ) order by n)
      from jsonb_array_elements(v_row.trace -> 'steps') with ordinality as e(st, n)
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.my_payslip_explain(uuid, uuid) from public, anon;
grant execute on function private.my_payslip_explain(uuid, uuid) to authenticated;

create function public.my_payslip_explain(p_organisation_id uuid, p_payslip_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_payslip_explain(p_organisation_id, p_payslip_id)
$$;

revoke all on function public.my_payslip_explain(uuid, uuid) from public, anon;
grant execute on function public.my_payslip_explain(uuid, uuid) to authenticated;
