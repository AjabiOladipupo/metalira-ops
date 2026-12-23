-- Roles that hide Leave, the review's follow-up (docs/ROLES.md "Roles that hide Leave"). Built-in roles
-- and custom roles that show Leave are not touched by any line here, but for the limits in 2.
--
-- 1. leave_change_counts gives a role that hides Leave no row (M1): counted by type and by day, the
--    numbers told whose leave was of which type once put beside leave_dates.
-- 2. leave_dates: at most 62 days a call, and an approved request only by its id (L1).
-- 3. leave_request_pay keeps one's own rows, as the other three tables do (L2).
-- 4. leave_day_count follows the own-team rule (L3).
-- 5. The activity log, on screen or in a person's data copy, leaves out rows about leave.

create function private.leave_followup_patch(p_function regprocedure, p_line text, p_new text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> 1 then
    raise exception '%: expected this exactly once: %', p_function, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $patch$
declare
  v_counts constant regprocedure := 'private.leave_change_counts(uuid, uuid, date[], date, date)'::regprocedure;
  v_dates constant regprocedure := 'private.leave_dates(uuid, uuid[], date, date, uuid)'::regprocedure;
  v_audit constant regprocedure := 'private.data_export_worker_audit(uuid, timestamptz, uuid, integer)'::regprocedure;
begin
  perform private.leave_followup_patch(v_counts,
    '  perform private.assert_area_visible(p_organisation_id, ''settings'');',
    '  perform private.assert_area_visible(p_organisation_id, ''settings'');
  -- No row at all, which the cards read as "your role doesn''t show Leave".
  if private.member_area_hidden(p_organisation_id, private.session_uid(), ''leave'') then
    return;
  end if;');

  perform private.leave_followup_patch(v_dates,
    '  v_all := private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr'']);',
    '  if p_request_id is null and p_to - p_from > 61 then
    raise exception ''Ask for 62 days or fewer at a time.'' using errcode = ''22023'';
  end if;
  v_all := private.has_role(p_organisation_id, array[''owner'', ''admin'', ''hr'']);');
  perform private.leave_followup_patch(v_dates,
    '    and case when p_request_id is not null then r.id = p_request_id
      else r.status = ''approved'' and r.worker_id = any (p_worker_ids)',
    '    and r.status = ''approved''
    and case when p_request_id is not null then r.id = p_request_id
      else r.worker_id = any (p_worker_ids)');

  -- A person's data copy, built by an HR role that hides Leave: its README says Leave isn''t in it.
  perform private.leave_followup_patch(v_audit,
    '    and a.entity not in (''incidents'', ''incident_notes'', ''incident_photos'')',
    '    and a.entity not in (''incidents'', ''incident_notes'', ''incident_photos'')
    and not (
      a.entity in (
        ''leave_requests'', ''leave_decisions'', ''leave_ledger'', ''leave_request_pay'',
        ''leave_day_answers''
      )
      and private.member_area_hidden(v_export.organisation_id, private.session_uid(), ''leave'')
    )');
end;
$patch$;

drop function private.leave_followup_patch(regprocedure, text, text);

drop policy leave_request_pay_own_team on public.leave_request_pay;
create policy leave_request_pay_own_team on public.leave_request_pay as restrictive
  for select to authenticated
  using (
    not (organisation_id in (select private.hidden_area_org_ids(array['leave'])))
    or request_id in (
      select r.id from public.leave_requests r
      where r.worker_id in (select private.my_reportee_ids())
        or r.worker_id in (select private.my_worker_ids())
    )
  );

-- From 20261121180000_leave_requests.sql, with the line marked "own team" only. leave_day_count asks it.
create or replace function private.leave_can_read_worker(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_uid() is not null and (
    (
      private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager'])
      and not private.member_area_hidden(p_organisation_id, private.session_uid(), 'leave') -- own team
    )
    or private.leave_is_my_reportee(p_organisation_id, p_worker_id)
    or p_worker_id in (
      select m.worker_id from public.memberships m
      where m.organisation_id = p_organisation_id and m.user_id = private.session_uid()
        and m.worker_id is not null
    )
  )
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. The activity log
-- ---------------------------------------------------------------------------------------------

-- An Admin role reads the log. Its rows about leave (12.10's answers about leave days with them) carry the
-- reason somebody gave, a decision's note and the type, and most don't say whose they are, so where the role hides Leave they are left out whole,
-- its own team's too (My team shows those). The rows stay in the log for everyone else.
create policy audit_log_leave_hidden on public.audit_log as restrictive
  for select to authenticated
  using (
    entity <> all (array[
      'leave_requests', 'leave_decisions', 'leave_ledger', 'leave_request_pay', 'leave_day_answers'
    ])
    or not (organisation_id in (select private.hidden_area_org_ids(array['leave'])))
  );
