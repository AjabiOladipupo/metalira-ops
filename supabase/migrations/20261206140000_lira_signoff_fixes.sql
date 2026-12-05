-- Slice L2.20 (Lira extended review and sign-off), review fixes (docs/LIRA.md "What L2.20 fixed").
--
-- Security review L1: a query about oneself after an unlink. private.staff_query_is_self compared
-- only the live memberships.worker_id, so once MC.1's unlink cleared it, an owner or HR login could
-- raise (MLQY4), close (MLQY4) or have Lira draft (public.lira_query_draft_facts, MLQY4) a query
-- about the employee record they were linked to. MC.1 widened the other "never your own" refusals
-- with private.my_identity_worker_ids() (every record the caller's logins hold now, and every
-- record they were ever linked to by a clock-in link, accepted or since unlinked); this does the
-- same here.
--
-- 1. private.staff_query_is_worker: the old body of private.staff_query_is_self, unchanged (the
--    records the caller's logins hold NOW). Only reply_to_staff_query uses it, to decide whether
--    the caller replies AS THE EMPLOYEE (a worker reply, worker app channel). That is a grant,
--    not a refusal, so it keeps today's link: an unlinked manager never replies as the employee
--    (MC.1: reads and grants keep the current link, only refusals use the identity).
-- 2. private.reply_to_staff_query: re-created from its live definition with that one call
--    changed (exactly one `private.staff_query_is_self(` in the body, or the migration stops),
--    and one refusal added on the manager branch: someone who is not the employee now but whose
--    own record it is (linked once, since unlinked) can't follow up a query about themselves
--    (MLQY4). Before MC.1 that case couldn't arise: a login holding the record replied as the
--    employee. Checked after the manager-may check, so someone who can't read the query still
--    learns nothing about it.
-- 3. private.staff_query_is_self: also true for any record the caller was ever linked to
--    (private.my_identity_worker_ids()), so raise, close and Lira's draft facts refuse a query
--    about one's own former record. It can only get wider.
--
-- Production check: staff_query_is_self's body reads private.my_identity_worker_ids() once;
-- reply_to_staff_query's body holds `private.staff_query_is_worker(` once and
-- `private.staff_query_is_self(` once (the follow-up refusal).

-- ---------------------------------------------------------------------------------------------
-- 1. The records the caller holds now (the old staff_query_is_self), for the reply's grant only
-- ---------------------------------------------------------------------------------------------

create function private.staff_query_is_worker(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = (select private.session_uid())
      and m.worker_id = p_worker_id
  )
$$;

revoke all on function private.staff_query_is_worker(uuid, uuid) from public, anon, authenticated;

comment on function private.staff_query_is_worker(uuid, uuid) is
  'Slice L2.20: true when a login the caller holds NOW is linked to the record. Only '
  'reply_to_staff_query reads it, to reply as the employee; refusals read staff_query_is_self.';

-- ---------------------------------------------------------------------------------------------
-- 2. reply_to_staff_query keeps the current link
-- ---------------------------------------------------------------------------------------------

do $l220_reply$
declare
  v_oid oid;
  v_def text;
begin
  if (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'reply_to_staff_query'
  ) <> 1 then
    raise exception 'L2.20: expected exactly one private.reply_to_staff_query';
  end if;
  select p.oid into v_oid
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private' and p.proname = 'reply_to_staff_query';
  v_def := pg_get_functiondef(v_oid);
  if array_length(string_to_array(v_def, 'private.staff_query_is_self('), 1) - 1 <> 1 then
    raise exception 'L2.20: reply_to_staff_query does not call staff_query_is_self exactly once';
  end if;
  if array_length(string_to_array(v_def, E'    v_author_name := private.staff_query_actor_name(p_organisation_id);\n'), 1) - 1 <> 1 then
    raise exception 'L2.20: reply_to_staff_query''s manager branch is not as expected';
  end if;
  v_def := replace(v_def, 'private.staff_query_is_self(', 'private.staff_query_is_worker(');
  v_def := replace(
    v_def,
    E'    v_author_name := private.staff_query_actor_name(p_organisation_id);\n',
    E'    if private.staff_query_is_self(p_organisation_id, v_query.worker_id) then\n'
    || E'      raise exception ''You can''''t follow up a query about yourself.'' using errcode = ''MLQY4'';\n'
    || E'    end if;\n'
    || E'    v_author_name := private.staff_query_actor_name(p_organisation_id);\n'
  );
  execute v_def;
end;
$l220_reply$;

-- ---------------------------------------------------------------------------------------------
-- 3. "About yourself" refusals by identity, not by today's link
-- ---------------------------------------------------------------------------------------------

-- True when the employee record `p_worker_id` is the caller's own: a record a login of theirs
-- holds now, or one they were ever linked to by a clock-in link (MC.1's identity). Used only to
-- refuse (raise, close, Lira's draft facts: MLQY4).
create or replace function private.staff_query_is_self(p_organisation_id uuid, p_worker_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id
      and m.user_id = (select private.session_uid())
      and m.worker_id = p_worker_id
  ) or p_worker_id in (select private.my_identity_worker_ids())
$$;

revoke all on function private.staff_query_is_self(uuid, uuid) from public, anon, authenticated;

comment on function private.staff_query_is_self(uuid, uuid) is
  'Slice 4.6, widened by L2.20 (security review L1): the caller''s own record now or any record '
  'they were ever linked to (MC.1 identity). Refusals only: raise, close and Lira''s draft facts.';
