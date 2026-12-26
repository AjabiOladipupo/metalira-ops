-- Slice 4.6: final fixes of wave 4 (docs/PHASE_12_WAVE_4.md "What 4.6 built"). Functions are patched
-- from the definition in force, every earlier line kept. No table, no new permission.

set local lock_timeout = '5s';

create function pg_temp.final_patch(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'Slice 4.6: % is not as expected: %', p_function, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- May this person no longer APPROVE a later step of a request (declining stays open)? The same
-- rules as the triggers leave_extra_people, expense_extra_gate and stand_in_one_step.
create function private.approval_barred(p_kind text, p_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.stand_in_decisions d
    where d.subject_id = p_id and d.approved and p_user_id in (d.actor, d.principal_user_id)
  ) or case p_kind
    when 'leave' then exists (
      select 1 from public.leave_requests r
      join public.leave_decisions d on d.request_id = r.id
      where r.id = p_id and d.decision = 'approved' and d.actor = p_user_id
        and private.leave_extra_required(r))
    when 'expense' then exists (
      select 1 from public.expense_claims c
      join public.expense_claim_decisions d on d.claim_id = c.id
      where c.id = p_id and c.extra_step_id is not null
        and d.decision = 'approved' and d.decided_by = p_user_id)
    else false
  end
$$;
revoke all on function private.approval_barred(text, uuid, uuid) from public, anon, authenticated, service_role;

-- For the screens: of these requests or claims, the ones the signed-in person can't approve.
create function private.approvals_barred(p_organisation_id uuid, p_kind text, p_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select x.id
  from (
    select r.id from public.leave_requests r
    where p_kind = 'leave' and r.organisation_id = p_organisation_id and r.id = any (p_ids)
    union all
    select c.id from public.expense_claims c
    where p_kind = 'expense' and c.organisation_id = p_organisation_id and c.id = any (p_ids)
  ) x
  where p_organisation_id in (select private.user_org_ids())
    and private.approval_barred(p_kind, x.id, private.session_uid())
$$;
revoke all on function private.approvals_barred(uuid, text, uuid[]) from public, anon;
grant execute on function private.approvals_barred(uuid, text, uuid[]) to authenticated;

create function public.approvals_barred(p_organisation_id uuid, p_kind text, p_ids uuid[])
returns setof uuid
language sql
stable
set search_path = ''
as $$ select private.approvals_barred(p_organisation_id, p_kind, p_ids) $$;
revoke all on function public.approvals_barred(uuid, text, uuid[]) from public, anon;
grant execute on function public.approvals_barred(uuid, text, uuid[]) to authenticated;

do $patch$
begin
  -- 1. A manager limited to branches is nobody's deciding line manager.
  perform pg_temp.final_patch('private.leave_has_line_manager(uuid, uuid)',
    'and m.packs && private.manager_packs()',
    'and m.packs && private.manager_packs()
     and not m.branch_limited -- 4.6');

  -- 2. A step given through a stand-in counts for both people, so an owner can step in.
  perform pg_temp.final_patch('private.extra_may_give(uuid, uuid, uuid, uuid)',
    ') || array[p_creator];',
    '  union all -- 4.6
    select u.id from public.stand_in_decisions x
    cross join lateral (values (x.actor), (x.principal_user_id)) u (id)
    where x.organisation_id = v_rule.organisation_id and x.subject_id = p_subject_id and x.approved
  ) || array[p_creator];');

  -- 3. Say a claim can't be approved by this person.
  perform pg_temp.final_patch('private.expense_row(public.expense_claims, text)',
    '''status'', p_status,',
    '''status'', p_status,
    ''barred'', private.approval_barred(''expense'', p_claim.id, private.session_uid()), -- 4.6');

  -- What a stand-in is shown: who must approve first.
  perform pg_temp.final_patch('private.stand_in_candidates(uuid, uuid)',
    '''certificate'', t.needs_certificate and not r.certificate_seen and r.status = ''pending_hr'')',
    '''certificate'', t.needs_certificate and not r.certificate_seen and r.status = ''pending_hr'')
    || case when r.status = ''pending_hr'' and r.extra_step_id is not null -- 4.6
        and private.leave_extra_required(r) and not exists (
          select 1 from public.leave_decisions d
          where d.request_id = r.id and d.step = ''extra'' and d.decision = ''approved'')
      then jsonb_build_object(''waiting_for'', private.extra_label(r.extra_step_id))
      else ''{}''::jsonb end');
  perform pg_temp.final_patch('private.stand_in_candidates(uuid, uuid)',
    '''note'', c.note)
  from public.expense_claims c',
    '''note'', c.note)
    || case when k.kind = ''claim'' and c.extra_step_id is not null and not c.needs_finance -- 4.6
        and not exists (
          select 1 from public.expense_claim_decisions d
          where d.claim_id = c.id and d.step = ''extra'' and d.decision = ''approved'')
      then jsonb_build_object(''waiting_for'', private.extra_label(c.extra_step_id))
      else ''{}''::jsonb end
  from public.expense_claims c');
  -- And it isn't offered at all once either person may no longer approve it.
  perform pg_temp.final_patch('private.stand_in_may(uuid, text, uuid)',
    '-- A person who already approved a step is not offered the next one.',
    'if private.stand_in_principal() is not null and ( -- 4.6
        private.approval_barred(''leave'', r.id, v_uid)
        or private.approval_barred(''leave'', r.id, private.stand_in_principal())) then
        return false;
      end if;
      -- A person who already approved a step is not offered the next one.');
  perform pg_temp.final_patch('private.stand_in_may(uuid, text, uuid)',
    'return private.expense_may_read(p_organisation_id, c.worker_id)',
    'if private.stand_in_principal() is not null and ( -- 4.6
        private.approval_barred(''expense'', c.id, v_uid)
        or private.approval_barred(''expense'', c.id, private.stand_in_principal())) then
        return false;
      end if;
      return private.expense_may_read(p_organisation_id, c.worker_id)');

  -- 4. A named approver who can't approve any more reads as who does it instead.
  perform pg_temp.final_patch('private.extra_label(uuid)',
    'where m.organisation_id = s.organisation_id and m.id = s.approver_membership_id),',
    'where m.organisation_id = s.organisation_id and m.id = s.approver_membership_id
         and m.packs && private.manager_packs()), -- 4.6: limited or no manager role');
  perform pg_temp.final_patch(
    'private.set_approval_extra_step(uuid, text, boolean, text, uuid, numeric, bigint)',
    'where m.organisation_id = p_organisation_id and m.role <> ''worker''
        and (
          m.packs && array[''owner'', ''super_admin'', ''admin'', ''ops_manager'']',
    'where m.organisation_id = p_organisation_id and m.role <> ''worker''
        and not m.branch_limited -- 4.6
        and (
          m.packs && array[''owner'', ''super_admin'', ''admin'', ''ops_manager'']');
end;
$patch$;

drop function pg_temp.final_patch(regprocedure, text, text);
