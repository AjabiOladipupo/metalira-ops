-- Fix (13 Dec 2026): removing a manager who was the line manager on an onboarding invite failed.
--
-- onboarding_invites.line_manager_membership_id referenced memberships with NO ACTION, so
-- remove_member's delete of the membership hit a foreign-key violation (409, "That was not
-- saved") whenever the manager had been picked as line manager on any invite, approved ones
-- included. workers.line_manager_membership_id already uses ON DELETE SET NULL for the same case.
--
-- 1. The foreign key now sets only line_manager_membership_id to null when the membership goes,
--    as on workers.
-- 2. The invite guard (every role, ENABLE ALWAYS) allows exactly that change and nothing else:
--    the column goes from a value to null, every other column is unchanged, and the membership it
--    named no longer exists. Every other rule of the guard is unchanged, so an invite's role and
--    choices still never change by hand, and closed invites stay closed.

alter table public.onboarding_invites
  drop constraint onboarding_invites_line_manager_membership_fkey;
alter table public.onboarding_invites
  add constraint onboarding_invites_line_manager_membership_fkey
  foreign key (organisation_id, line_manager_membership_id)
  references public.memberships (organisation_id, id)
  on delete set null (line_manager_membership_id);

create or replace function private.onboarding_invites_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'An onboarding invite is never deleted. Cancel it instead.' using errcode = 'MLSO8';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'sent' or new.user_id is not null or new.worker_id is not null
      or new.membership_id is not null or new.submitted_at is not null then
      raise exception 'A new onboarding invite starts unsent and empty.' using errcode = 'MLSO8';
    end if;
    new.created_at := now();
    return new;
  end if;
  -- The line manager's membership was removed: the foreign key clears the column, nothing else.
  if old.line_manager_membership_id is not null
    and new.line_manager_membership_id is null
    and (to_jsonb(new) - 'line_manager_membership_id') = (to_jsonb(old) - 'line_manager_membership_id')
    and not exists (
      select 1 from public.memberships m
      where m.organisation_id = old.organisation_id and m.id = old.line_manager_membership_id
    ) then
    return new;
  end if;
  if (new.id, new.organisation_id, new.email, new.role, new.on_payroll, new.department_id,
      new.line_manager_worker_id, new.line_manager_membership_id, new.created_by, new.created_at)
    is distinct from
     (old.id, old.organisation_id, old.email, old.role, old.on_payroll, old.department_id,
      old.line_manager_worker_id, old.line_manager_membership_id, old.created_by, old.created_at) then
    raise exception 'The role and choices of an invite never change. Cancel it and send a new one.'
      using errcode = 'MLSO8';
  end if;
  if old.status in ('approved', 'cancelled') then
    raise exception 'This invite is closed.' using errcode = 'MLSO8';
  end if;
  if not (
    (old.status = new.status and old.status in ('sent', 'opened', 'submitted'))
    or (old.status in ('sent', 'opened') and new.status in ('sent', 'opened', 'submitted', 'cancelled'))
    or (old.status = 'submitted' and new.status in ('approved', 'cancelled'))
  ) then
    raise exception 'That isn''t a step this invite can take.' using errcode = 'MLSO8';
  end if;
  return new;
end;
$$;

revoke all on function private.onboarding_invites_guard() from public, anon, authenticated;
