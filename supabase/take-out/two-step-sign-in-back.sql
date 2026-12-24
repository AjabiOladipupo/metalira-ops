-- Puts the two-step sign-in check back after supabase/take-out/two-step-sign-in.sql took it out (slice 2.6a).
-- NOT a migration. Paste the whole file into the SQL editor of the live project and run it, once whatever
-- was wrong is fixed. docs/OPERATIONS.md "Two-step sign-in".
--
-- 1. private.session_trusted() asks for the code again, and the app does too.
-- 2. In every company that requires it, everybody gets a fresh 14 days from now. Without this, people whose
--    14 days ran out while the check was out would be stopped the moment this runs.
-- People who have it on are asked for a code at their next page, so run it at a quiet time and tell them.
--
-- tests/rls/two-step-take-out.test.ts runs this file after the take-out.

begin;

create or replace function private.session_trusted()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- A live, not banned, trusted sign-in (9.0, AP.3, GS.1: every rule is in session_signed_in()), and the
  -- code when the login owes one (slice 2.6a). plpgsql keeps its plans: less than half the time a call.
  if auth.uid() is null then
    return true;
  end if;
  return private.session_signed_in() and private.two_step_passed();
end;
$$;

create or replace function private.two_step_enforced()
returns boolean
language sql
immutable
set search_path = ''
as $$ select true $$;

-- The same rule again, from today, in the name of the owner who made it.
do $$
declare
  v_rule record;
begin
  for v_rule in
    select distinct on (r.organisation_id) r.organisation_id, r.who, r.created_by
    from public.two_step_rules r order by r.organisation_id, r.seq desc
  loop
    if v_rule.who <> 'nobody' then
      insert into public.two_step_rules (organisation_id, who, created_by)
      values (v_rule.organisation_id, 'nobody', v_rule.created_by);
      insert into public.two_step_rules (organisation_id, who, created_by)
      values (v_rule.organisation_id, v_rule.who, v_rule.created_by);
    end if;
  end loop;
end;
$$;

commit;
