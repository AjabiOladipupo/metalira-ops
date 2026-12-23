-- "Approve N clean" and "Approve selected" go in parts of 100 days (docs/PHASE_4.md "Reading a big
-- period"), so that no part meets the database's 8 seconds. Each part is a call and an activity log row
-- of its own; `run_id` in the row ties them together, as bulk adjust's and bulk reopen's rows are.
--
-- approve_clean_timesheet_lines gains p_run_id, a label in the log and nothing else: which days are
-- approved, refused or billed doesn't change, and without one the row is as it was. The function's text
-- is checked first, so another version stops the migration.

do $$
declare
  v_def text := pg_get_functiondef(
    'private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean)'::regprocedure);
  v_part record;
begin
  for v_part in
    select * from (values
      ('p_strict boolean DEFAULT false)', 'p_strict boolean DEFAULT false, p_run_id uuid DEFAULT NULL::uuid)'),
      ($a$        || case when v_strict then jsonb_build_object('strict', true) else '{}'::jsonb end,
$a$, $b$        || case when v_strict then jsonb_build_object('strict', true) else '{}'::jsonb end
        || case when p_run_id is null then '{}'::jsonb else jsonb_build_object('run_id', p_run_id) end,
$b$)
    ) as t (was, now)
  loop
    if (length(v_def) - length(replace(v_def, v_part.was, ''))) / length(v_part.was) <> 1 then
      raise exception 'private.approve_clean_timesheet_lines is not the definition expected';
    end if;
    v_def := replace(v_def, v_part.was, v_part.now);
  end loop;
  drop function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean);
  drop function private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean);
  execute v_def;
end;
$$;

revoke all on function private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean, uuid)
  from public, anon, service_role;
grant execute on function private.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean, uuid)
  to authenticated;

create function public.approve_clean_timesheet_lines(
  p_organisation_id uuid,
  p_line_ids uuid[],
  p_dry_run boolean default false,
  p_strict boolean default false,
  p_run_id uuid default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.approve_clean_timesheet_lines(
    p_organisation_id, p_line_ids, p_dry_run, p_strict, p_run_id)
$$;

revoke all on function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean, uuid)
  from public, anon;
grant execute on function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean, uuid)
  to authenticated;

comment on function public.approve_clean_timesheet_lines(uuid, uuid[], boolean, boolean, uuid) is
  'Approve N clean (slice 4.3). With p_strict (Lira''s card, slice L2.15) only strictly clean days, each checked again here; a day that changed is skipped (changed), as is a day in a posted pay period (posted). p_run_id ties the log rows of one press together (20270110121000).';
