-- Slice 12.6: department levels (docs/PHASE_12.md "12.6 Department levels", "What 12.6 built").
--
-- - departments.parent_id: the department it sits under, in the same company (composite foreign key).
-- - No loops (MLDL1) and 3 levels at most (MLDL2), for every writer, the secret key included: an
--   ENABLE ALWAYS trigger checks the finished statement, counting what is above the department and
--   what is under it, behind one lock per company so two people moving departments at the same time
--   can't make a loop or a fourth level between them.
-- - A department with others under it can't be deleted (departments_parent_fkey): move them first.
--   Departments have no archived state.
-- - department_subtree(org, department): the one read of "this department and everything under it".
--   Slice 12.9 uses the same one.
-- - No new permission. Row-level security, the CR.4 area rows and private.my_department_ids stay as
--   they are, and nothing reads departments.head_worker_id to decide access.

-- ---------------------------------------------------------------------------------------------
-- 1. The column
-- ---------------------------------------------------------------------------------------------

alter table public.departments
  add column parent_id uuid,
  -- No "on delete" action: deleting a department others sit under is refused. The check runs at the
  -- end of the statement, so deleting a whole closed company (slice 9.2) still works.
  add constraint departments_parent_fkey foreign key (organisation_id, parent_id)
    references public.departments (organisation_id, id);

create index departments_parent_idx on public.departments (organisation_id, parent_id)
  where parent_id is not null;

comment on column public.departments.parent_id is
  'Slice 12.6: the department this one sits under, in the same company. Null at the top. No loops and 3 levels at most (private.departments_check_levels). Gives nobody access to anything.';

-- The same people who may add and change a department (its row-level security policies).
grant insert (parent_id), update (parent_id) on table public.departments to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. This department and everything under it
-- ---------------------------------------------------------------------------------------------

-- Security invoker: a signed-in person gets only the departments they may already read, and a
-- security-definer caller (slice 12.9) gets all of them. Empty for another company's department.
-- `union` (not `union all`) means a loop could never run for ever.
create function private.department_subtree(p_organisation_id uuid, p_department_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
rows 10
as $$
  with recursive under as (
    select d.id
    from public.departments d
    where d.organisation_id = p_organisation_id and d.id = p_department_id
    union
    select d.id
    from under u
    join public.departments d on d.organisation_id = p_organisation_id and d.parent_id = u.id
  )
  select id from under
$$;

comment on function private.department_subtree(uuid, uuid) is
  'Slice 12.6: the department and every department under it. Use this wherever a department means its sub-departments too.';

revoke all on function private.department_subtree(uuid, uuid) from public, anon;
grant execute on function private.department_subtree(uuid, uuid) to authenticated, service_role;

create function public.department_subtree(p_organisation_id uuid, p_department_id uuid)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
rows 10
as $$
  select private.department_subtree(p_organisation_id, p_department_id)
$$;

revoke all on function public.department_subtree(uuid, uuid) from public, anon;
grant execute on function public.department_subtree(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. No loops, 3 levels at most
-- ---------------------------------------------------------------------------------------------

create function private.departments_check_levels()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_above integer;
  v_loop boolean;
  v_below integer;
begin
  -- One change to a company's tree at a time. The reads below run after the lock is held, so they
  -- see a move that was saved while this one waited.
  perform pg_advisory_xact_lock(
    hashtextextended('department_levels:' || new.organisation_id::text, 0)
  );

  -- Up from here: this department is level 1 of the walk. Four steps are enough to know.
  with recursive above as (
    select d.id, d.parent_id, 1 as step
    from public.departments d
    where d.organisation_id = new.organisation_id and d.id = new.id
    union all
    select d.id, d.parent_id, a.step + 1
    from above a
    join public.departments d on d.organisation_id = new.organisation_id and d.id = a.parent_id
    where a.step < 4
  )
  select max(a.step), bool_or(a.step > 1 and a.id = new.id)
  into v_above, v_loop
  from above a;

  if v_loop then
    raise exception 'A department can''t sit under itself, or under one of its own sub-departments.'
      using errcode = 'MLDL1';
  end if;

  -- Down from here, so moving a department counts everything that moves with it.
  with recursive below as (
    select d.id, 1 as step
    from public.departments d
    where d.organisation_id = new.organisation_id and d.id = new.id
    union all
    select d.id, b.step + 1
    from below b
    join public.departments d on d.organisation_id = new.organisation_id and d.parent_id = b.id
    where b.step < 4
  )
  select max(b.step) into v_below from below b;

  if v_above + v_below - 1 > 3 then
    raise exception 'Departments can be 3 levels deep at most, counting the ones that move with this one.'
      using errcode = 'MLDL2';
  end if;
  return null;
end;
$$;

revoke all on function private.departments_check_levels() from public, anon, authenticated;

-- After the row, so a statement that moves several departments is judged on where they all end up.
-- Moving to the top can't break either rule, so it needs no check. ALWAYS: under any replication role.
create trigger departments_check_levels_insert
  after insert on public.departments
  for each row when (new.parent_id is not null)
  execute function private.departments_check_levels();
create trigger departments_check_levels_update
  after update on public.departments
  for each row when (
    new.parent_id is not null
    and (new.parent_id, new.organisation_id, new.id)
      is distinct from (old.parent_id, old.organisation_id, old.id)
  )
  execute function private.departments_check_levels();
alter table public.departments enable always trigger departments_check_levels_insert;
alter table public.departments enable always trigger departments_check_levels_update;
