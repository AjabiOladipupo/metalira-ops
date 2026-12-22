-- Slice 13.2 reviews (money M1 and M2, security L2; docs/PHASE_13.md "13.2 Review fixes"): who the
-- next step of ONE saved run can wait for. The screens kept their own, shorter copy of "who changed
-- this run", so they could name someone the database then refused. This answers from the rules
-- themselves. Advisory only: it writes nothing, and no approval, bank-file or release rule calls it
-- or changes.
--
-- public.payroll_run_deciders(company, run) returns one row per member whose role can take the
-- run's next step (owner, super admin or Finance, with Payroll shown):
--   step 'approve' a run in review. Barred: private.payroll_run_touchers (MLPRE, MLRV4). On a draft
--                  only the caller's own row, to say what they can't do later.
--   step 'make'    an approved run with no bank file in force, or a released one with no
--                  supplementary file waiting. Barred: nobody else would be left to release or
--                  confirm it (as private.payroll_run_finisher_left), so the file would be stuck.
--                  Routing only: the database still lets them make it.
--   step 'release' an approved run with its bank file, or a released one with a supplementary file
--                  waiting. Barred: touchers (MLBF8, MLAR9) and whoever made that file (MLBFA,
--                  MLAR8).
-- It never says why someone is barred. A member waiting for an owner's confirmation (MLCR6) is not
-- marked: only 'make' depends on it, because it counts who is really left.
-- Payroll readers of the company with Payroll shown only (42501), as for payroll_run_finishable.

create function private.payroll_run_deciders(p_organisation_id uuid, p_run_id uuid)
returns table (user_id uuid, step text, barred boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_run public.payroll_runs%rowtype;
  v_touchers uuid[];
  v_file uuid;
  v_maker uuid;
  v_step text;
begin
  -- A signed-in payroll reader of this company, never the secret key on its own.
  if v_uid is null or p_organisation_id is null
    or p_organisation_id not in (select private.user_org_ids()) then
    raise exception 'That run wasn''t found.' using errcode = '42501';
  end if;
  perform private.require_payroll_reader(p_organisation_id);
  select * into v_run
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.id = p_run_id;
  if not found then
    raise exception 'That run wasn''t found.' using errcode = '42501';
  end if;
  if v_run.discarded_at is not null
    or v_run.status not in ('draft', 'review', 'approved', 'released')
    or (v_run.kind = 'reversal' and v_run.status <> 'review') then
    return;
  end if;

  if v_run.status in ('draft', 'review') then
    v_step := 'approve';
  elsif v_run.status = 'approved' then
    select b.id, b.made_by into v_file, v_maker
    from public.payout_batches b
    where b.organisation_id = p_organisation_id and b.run_id = p_run_id and b.status = 'active';
    v_step := case when v_file is null then 'make' else 'release' end;
  else
    select s.id, s.made_by into v_file, v_maker
    from public.payout_supplements s
    where s.organisation_id = p_organisation_id and s.run_id = p_run_id and s.status = 'active';
    v_step := case when v_file is null then 'make' else 'release' end;
  end if;
  v_touchers := private.payroll_run_touchers(p_organisation_id, p_run_id);

  return query
  select m.user_id, v_step,
    case v_step
      when 'make' then not exists (
        select 1
        from public.memberships y
        where y.organisation_id = p_organisation_id
          and y.user_id <> m.user_id
          and y.packs && array['owner', 'super_admin', 'finance']::public.membership_role[]
          and private.payroll_approver_confirmed(p_organisation_id, y.user_id)
          and not (y.user_id = any (v_touchers))
      )
      when 'release' then m.user_id = any (v_touchers) or m.user_id is not distinct from v_maker
      else m.user_id = any (v_touchers)
    end
  from public.memberships m
  where m.organisation_id = p_organisation_id
    and m.packs && array['owner', 'super_admin', 'finance']::public.membership_role[]
    and not private.member_area_hidden(p_organisation_id, m.user_id, 'payroll')
    and (v_run.status <> 'draft' or m.user_id = v_uid);
end;
$$;

revoke all on function private.payroll_run_deciders(uuid, uuid) from public, anon;
grant execute on function private.payroll_run_deciders(uuid, uuid) to authenticated;

create function public.payroll_run_deciders(p_organisation_id uuid, p_run_id uuid)
returns table (user_id uuid, step text, barred boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.payroll_run_deciders(p_organisation_id, p_run_id)
$$;

revoke all on function public.payroll_run_deciders(uuid, uuid) from public, anon;
grant execute on function public.payroll_run_deciders(uuid, uuid) to authenticated;
