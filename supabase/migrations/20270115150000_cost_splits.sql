-- Slice 3.11 (docs/PHASE_12_WAVE_3.md): splitting a person's cost across cost tags. Reports only:
-- nothing in payroll reads any of this, so pay never changes.
--
-- 1. public.cost_grants: company-named grants, a tag for a company with no project or site to name.
-- 2. public.worker_cost_splits: insert-only dated versions of one person's split, in basis points
--    totalling 100%, from the first day of a month. The split for a month is the newest version
--    whose effective_from is on or before it; a version with no parts ends the split.
-- 3. set_cost_grant and set_worker_cost_split: owner, super admin, HR and Finance with Payroll
--    shown, never through Lira (MLCG0).
-- 4. worker_cost_split_view (the versions with each part resolved to where reports put it), which
--    the server applies to 7.0's labour cost lines (src/lib/revenue/cost-split.ts).
-- 5. The same rule in SQL for the reads that never pass through the server: the operations
--    manager's site totals (site_labour_totals) and project labour (project_budget, project_totals).
--    With no split in the company, each returns what it returned before.
--
-- Refusals: MLCG0 through Lira; MLCG1 a split or name that can't be used; MLCG2 a person, grant,
-- project or site that isn't there.

-- Replaces one exact piece of a function's live definition, failing loudly. Dropped at the end.
create function private.patch_once(p_function regprocedure, p_line text, p_new text)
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

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.cost_grants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null constraint cost_grants_name check (char_length(name) between 2 and 80),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint cost_grants_organisation_id_id_key unique (organisation_id, id)
);
create unique index cost_grants_name_key on public.cost_grants (organisation_id, lower(name));

comment on table public.cost_grants is
  'Company-named grants a person''s cost can be split to (slice 3.11). Written only by set_cost_grant.';

create table public.worker_cost_splits (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  version integer not null constraint worker_cost_splits_version check (version >= 1),
  effective_from date not null constraint worker_cost_splits_from check (
    effective_from between '2000-01-01' and '2100-12-01' and extract(day from effective_from) = 1
  ),
  -- [{"kind": "grant" | "project" | "site" | "overhead", "id": uuid or null, "bps": 1..10000}]
  parts jsonb not null constraint worker_cost_splits_parts check (jsonb_typeof(parts) = 'array'),
  reason text not null
    constraint worker_cost_splits_reason check (char_length(reason) between 3 and 300),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint worker_cost_splits_organisation_id_id_key unique (organisation_id, id),
  constraint worker_cost_splits_version_key unique (organisation_id, worker_id, version),
  constraint worker_cost_splits_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id)
);

comment on table public.worker_cost_splits is
  'How a person''s labour cost is shared across cost tags in reports, from a month (slice 3.11). Insert-only versions; never read by payroll. Written only by set_worker_cost_split.';

create function private.worker_cost_splits_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A cost split is kept as it was written. Add a change instead.'
    using errcode = 'MLCG1';
end;
$$;
revoke all on function private.worker_cost_splits_guard() from public, anon, authenticated;

create trigger worker_cost_splits_no_update before update on public.worker_cost_splits
  for each row execute function private.worker_cost_splits_guard();
create trigger worker_cost_splits_guard before delete on public.worker_cost_splits
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_cost_splits_guard();
create trigger worker_cost_splits_no_truncate before truncate on public.worker_cost_splits
  for each statement execute function private.append_only_no_truncate();
alter table public.worker_cost_splits enable always trigger worker_cost_splits_no_update;
alter table public.worker_cost_splits enable always trigger worker_cost_splits_guard;
alter table public.worker_cost_splits enable always trigger worker_cost_splits_no_truncate;

create trigger cost_grants_guard before delete on public.cost_grants
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.worker_cost_splits_guard();
create trigger cost_grants_no_truncate before truncate on public.cost_grants
  for each statement execute function private.append_only_no_truncate();
alter table public.cost_grants enable always trigger cost_grants_guard;
alter table public.cost_grants enable always trigger cost_grants_no_truncate;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('cost_grants', '{payroll}', '{payroll}', null, false),
  ('worker_cost_splits', '{payroll}', '{payroll}', null, false);

do $guards$
declare
  t text;
begin
  foreach t in array array['cost_grants', 'worker_cost_splits'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated, service_role', t);
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[''owner'', ''hr'', ''finance''])))',
      t || '_select', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_all_area_org_ids(array[''payroll''])))',
      t || '_area', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t || '_area_del', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, g), ' ')
      from unnest(array[t || '_area_ins', t || '_area_upd', t || '_area_del']) g
    );
  end loop;
end;
$guards$;

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background) values
  ('part', 'cost_grants', '{payroll}', false, 'costs', false),
  ('part', 'worker_cost_splits', '{payroll}', false, 'costs', false);
insert into private.audit_database_events (name) values
  ('revenue.cost_grant_saved'), ('revenue.cost_split_set');

-- ---------------------------------------------------------------------------------------------
-- 2. Writes
-- ---------------------------------------------------------------------------------------------

create function private.assert_cost_split_writer(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null
    or not private.has_role(p_organisation_id, array['owner', 'hr', 'finance']) then
    raise exception 'Only an owner, a super admin, HR or Finance splits a person''s cost.'
      using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, v_uid, 'payroll') then
    raise exception 'This part of the app is hidden for your role (payroll). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Lira can''t change how a person''s cost is split. Do it on screen.'
      using errcode = 'MLCG0';
  end if;
  return v_uid;
end;
$$;
revoke all on function private.assert_cost_split_writer(uuid) from public, anon, authenticated;

create function private.set_cost_grant(p_organisation_id uuid, p_grant_id uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.assert_cost_split_writer(p_organisation_id);
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_old text;
  v_id uuid := p_grant_id;
begin
  if char_length(v_name) not between 2 and 80 or v_name ~ '[<>[:cntrl:]]'
    or private.has_personal_number(v_name) then
    raise exception 'Give the grant a name of 2 to 80 characters, with no account or ID numbers.'
      using errcode = 'MLCG1';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cost_grants:' || p_organisation_id::text, 0));
  if exists (
    select 1 from public.cost_grants g
    where g.organisation_id = p_organisation_id and lower(g.name) = lower(v_name)
      and g.id is distinct from p_grant_id
  ) then
    raise exception 'There is already a grant with that name.' using errcode = 'MLCG1';
  end if;
  if p_grant_id is null then
    insert into public.cost_grants (organisation_id, name, created_by)
    values (p_organisation_id, v_name, v_uid)
    returning id into v_id;
  else
    select g.name into v_old from public.cost_grants g
    where g.organisation_id = p_organisation_id and g.id = p_grant_id;
    if v_old is null then
      raise exception 'That grant wasn''t found.' using errcode = 'MLCG2';
    end if;
    update public.cost_grants set name = v_name
    where organisation_id = p_organisation_id and id = p_grant_id;
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (p_organisation_id, v_uid, 'revenue.cost_grant_saved', 'cost_grants', v_id,
    case when v_old is null then null else jsonb_build_object('name', v_old) end,
    jsonb_build_object('name', v_name));
  return v_id;
end;
$$;

create function private.set_worker_cost_split(
  p_organisation_id uuid,
  p_worker_id uuid,
  p_effective_from date,
  p_parts jsonb,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.assert_cost_split_writer(p_organisation_id);
  v_reason text := btrim(coalesce(p_reason, ''));
  v_part jsonb;
  v_kind text;
  v_target uuid;
  v_found boolean;
  v_bps numeric;
  v_total integer := 0;
  v_seen text[] := '{}';
  v_clean jsonb := '[]'::jsonb;
  v_version integer;
  v_before jsonb;
  v_id uuid;
begin
  if not exists (
    select 1 from public.workers w where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = 'MLCG2';
  end if;
  if p_effective_from is null or p_effective_from not between '2000-01-01' and '2100-12-01'
    or extract(day from p_effective_from) <> 1 then
    raise exception 'Choose the month the split starts.' using errcode = 'MLCG1';
  end if;
  if char_length(v_reason) not between 3 and 300 or v_reason ~ '[<>[:cntrl:]]'
    or private.has_personal_number(v_reason) then
    raise exception 'Say why, in 3 to 300 characters, with no account or ID numbers.'
      using errcode = 'MLCG1';
  end if;
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) > 10 then
    raise exception 'A split has up to 10 lines.' using errcode = 'MLCG1';
  end if;

  for v_part in select e from jsonb_array_elements(p_parts) e loop
    v_kind := v_part ->> 'kind';
    if v_kind is null or v_kind not in ('grant', 'project', 'site', 'overhead')
      or jsonb_typeof(v_part -> 'bps') is distinct from 'number' then
      raise exception 'Choose a grant, project, site or overhead and a percentage on every line.'
        using errcode = 'MLCG1';
    end if;
    v_bps := (v_part ->> 'bps')::numeric;
    if v_bps <> trunc(v_bps) or v_bps not between 1 and 10000 then
      raise exception 'Each percentage is above 0 and at most 100, to two decimal places.'
        using errcode = 'MLCG1';
    end if;
    v_target := null;
    if v_kind <> 'overhead' then
      begin
        v_target := (v_part ->> 'id')::uuid;
      exception when others then
        v_target := null;
      end;
      v_found := exists (
          select 1 from public.cost_grants g
          where v_kind = 'grant' and g.organisation_id = p_organisation_id and g.id = v_target
        ) or exists (
          select 1 from public.projects p
          where v_kind = 'project' and p.organisation_id = p_organisation_id and p.id = v_target
        ) or exists (
          select 1 from public.sites s
          where v_kind = 'site' and s.organisation_id = p_organisation_id and s.id = v_target
        );
      if not v_found then
        raise exception 'That grant, project or site wasn''t found.' using errcode = 'MLCG2';
      end if;
    end if;
    if (v_kind || '|' || coalesce(v_target::text, '')) = any (v_seen) then
      raise exception 'Each grant, project or site is on one line only.' using errcode = 'MLCG1';
    end if;
    v_seen := v_seen || (v_kind || '|' || coalesce(v_target::text, ''));
    v_total := v_total + v_bps::integer;
    v_clean := v_clean || jsonb_build_object('kind', v_kind, 'id', v_target, 'bps', v_bps::integer);
  end loop;
  if jsonb_array_length(v_clean) > 0 and v_total <> 10000 then
    raise exception 'The percentages must add up to 100%%.' using errcode = 'MLCG1';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('cost_split:' || p_worker_id::text, 0));
  select coalesce(max(s.version), 0) + 1 into v_version
  from public.worker_cost_splits s
  where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id;
  select jsonb_build_object('effective_from', s.effective_from, 'parts', s.parts) into v_before
  from public.worker_cost_splits s
  where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id
    and s.effective_from <= p_effective_from
  order by s.version desc
  limit 1;
  if jsonb_array_length(v_clean) = 0
    and coalesce(jsonb_array_length(v_before -> 'parts'), 0) = 0 then
    raise exception 'There is no split to end in that month.' using errcode = 'MLCG1';
  end if;

  insert into public.worker_cost_splits
    (organisation_id, worker_id, version, effective_from, parts, reason, created_by)
  values (p_organisation_id, p_worker_id, v_version, p_effective_from, v_clean, v_reason, v_uid)
  returning id into v_id;
  insert into public.audit_log
    (organisation_id, actor_id, action, entity, entity_id, before, after, reason)
  values (p_organisation_id, v_uid, 'revenue.cost_split_set', 'worker_cost_splits', v_id, v_before,
    jsonb_build_object('worker_id', p_worker_id, 'effective_from', p_effective_from,
      'parts', v_clean), v_reason);
  return v_id;
end;
$$;

revoke all on function private.set_cost_grant(uuid, uuid, text) from public, anon, service_role;
grant execute on function private.set_cost_grant(uuid, uuid, text) to authenticated;
revoke all on function private.set_worker_cost_split(uuid, uuid, date, jsonb, text)
  from public, anon, service_role;
grant execute on function private.set_worker_cost_split(uuid, uuid, date, jsonb, text)
  to authenticated;

create function public.set_cost_grant(p_organisation_id uuid, p_grant_id uuid, p_name text)
returns uuid language sql security invoker set search_path = ''
as $$ select private.set_cost_grant(p_organisation_id, p_grant_id, p_name) $$;
revoke all on function public.set_cost_grant(uuid, uuid, text) from public, anon, service_role;
grant execute on function public.set_cost_grant(uuid, uuid, text) to authenticated;

create function public.set_worker_cost_split(
  p_organisation_id uuid, p_worker_id uuid, p_effective_from date, p_parts jsonb, p_reason text
)
returns uuid language sql security invoker set search_path = ''
as $$
  select private.set_worker_cost_split(
    p_organisation_id, p_worker_id, p_effective_from, p_parts, p_reason)
$$;
revoke all on function public.set_worker_cost_split(uuid, uuid, date, jsonb, text)
  from public, anon, service_role;
grant execute on function public.set_worker_cost_split(uuid, uuid, date, jsonb, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Where each part of a split goes in the reports
-- ---------------------------------------------------------------------------------------------

-- One version's parts, resolved: a client site keeps its site; an office, or overhead, is overhead
-- (`office`); a project goes to its own site (and contract) when it has one, else to no site; a
-- grant goes to no site. Ordered by `kind|id` in "C" order: the order the kobo is shared in.
create function private.cost_split_targets(p_organisation_id uuid, p_parts jsonb)
returns table (
  ord integer,
  kind text,
  target_id uuid,
  bps integer,
  bucket text,
  site_id uuid,
  contract_id uuid,
  project_id uuid
)
language sql
stable
security definer
set search_path = ''
as $$
  with p as (
    select e ->> 'kind' as k, (e ->> 'id')::uuid as t, (e ->> 'bps')::integer as b
    from jsonb_array_elements(p_parts) e
  )
  select
    (row_number() over (order by (p.k || '|' || coalesce(p.t::text, '')) collate "C"))::integer,
    p.k, p.t, p.b,
    case
      when p.k = 'overhead' then 'office'
      when coalesce(s.kind, ps.kind) = 'office' then 'office'
      when coalesce(s.id, ps.id) is not null then 'site'
      else 'unallocated'
    end,
    case when coalesce(s.kind, ps.kind) <> 'office' then coalesce(s.id, ps.id) end,
    case when coalesce(ps.kind, '') <> 'office' then pr.contract_id end,
    pr.id
  from p
  left join public.sites s
    on s.organisation_id = p_organisation_id and p.k = 'site' and s.id = p.t
  left join public.projects pr
    on pr.organisation_id = p_organisation_id and p.k = 'project' and pr.id = p.t
  left join public.sites ps
    on ps.organisation_id = p_organisation_id and ps.id = pr.site_id
$$;
revoke all on function private.cost_split_targets(uuid, jsonb) from public, anon, authenticated;

-- The split in force for a person in a month: null when there is none.
create function private.cost_split_in_force(p_organisation_id uuid, p_worker_id uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(x.parts, '[]'::jsonb)
  from (
    select s.parts
    from public.worker_cost_splits s
    where s.organisation_id = p_organisation_id and s.worker_id = p_worker_id
      and s.effective_from <= p_month
    order by s.version desc
    limit 1
  ) x
$$;
revoke all on function private.cost_split_in_force(uuid, uuid, date)
  from public, anon, authenticated;

-- Every version with its parts resolved, for the server to apply to the labour cost lines.
create function private.worker_cost_split_view(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_payroll_reader(p_organisation_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'workerId', s.worker_id,
      'version', s.version,
      'effectiveFrom', s.effective_from,
      'parts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', t.kind, 'id', t.target_id, 'bps', t.bps, 'bucket', t.bucket,
          'siteId', t.site_id, 'contractId', t.contract_id
        ) order by t.ord)
        from private.cost_split_targets(p_organisation_id, s.parts) t
      ), '[]'::jsonb)
    ) order by s.worker_id, s.version)
    from public.worker_cost_splits s
    where s.organisation_id = p_organisation_id
  ), '[]'::jsonb);
end;
$$;
revoke all on function private.worker_cost_split_view(uuid) from public, anon, service_role;
grant execute on function private.worker_cost_split_view(uuid) to authenticated;

create function public.worker_cost_split_view(p_organisation_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.worker_cost_split_view(p_organisation_id) $$;
revoke all on function public.worker_cost_split_view(uuid) from public, anon, service_role;
grant execute on function public.worker_cost_split_view(uuid) to authenticated;

comment on function public.worker_cost_split_view(uuid) is
  'Slice 3.11: every cost split version with each part resolved to a bucket, site and contract. Payroll readers only.';

-- ---------------------------------------------------------------------------------------------
-- 4. The operations manager's site totals
-- ---------------------------------------------------------------------------------------------

-- 7.5's ungated labour rows with each split month shared out. Executed only by
-- private.site_labour_totals, whose rule (3 or more workers, none above half) then applies to the
-- shared amounts.
create function private.labour_cost_rows_split(p_organisation_id uuid, p_from date, p_to date)
returns table (
  month date, bucket text, site_id uuid, worker_id uuid, cost_kobo bigint, basis text, run_id uuid,
  tiny boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not exists (
    select 1 from public.worker_cost_splits s where s.organisation_id = p_organisation_id
  ) then
    return query
      select x.month, x.bucket, x.site_id, x.worker_id, x.cost_kobo, x.basis, x.run_id, false
      from private.labour_cost_rows_all(p_organisation_id, p_from, p_to, null, null) x;
    return;
  end if;
  return query
  with x as materialized (
    select x.month as mo, x.bucket as b, x.site_id as s, x.worker_id as w, x.cost_kobo as k,
      x.basis as ba, x.run_id as rid, x.period_start as ps,
      private.cost_split_in_force(p_organisation_id, x.worker_id, x.month) as parts
    from private.labour_cost_rows_all(p_organisation_id, p_from, p_to, null, null) x
  ),
  grouped as (
    select x.mo, x.w, x.ba, x.rid, x.ps, x.parts, sum(x.k)::bigint as k
    from x
    where x.parts is not null
    group by x.mo, x.w, x.ba, x.rid, x.ps, x.parts
  )
  select x.mo, x.b, x.s, x.w, x.k, x.ba, x.rid, false from x where x.parts is null
  union all
  -- `tiny`: under 10% of the person's month goes to that place.
  select g.mo, u.bucket, u.site_id, g.w, u.part, g.ba, g.rid, u.share < 1000
  from grouped g
  cross join lateral (
    select t.bucket, t.site_id, a.part,
      sum(t.bps) over (partition by t.bucket, t.site_id) as share
    from (
      select array_agg(t.bps::bigint order by t.ord) as weights
      from private.cost_split_targets(p_organisation_id, g.parts) t
    ) w
    cross join lateral unnest(
      case when g.k is null then array_fill(null::bigint, array[cardinality(w.weights)])
        else private.allocate_kobo(g.k, w.weights) end
    ) with ordinality as a(part, ord)
    join private.cost_split_targets(p_organisation_id, g.parts) t on t.ord = a.ord
  ) u;
end;
$$;
revoke all on function private.labour_cost_rows_split(uuid, date, date)
  from public, anon, authenticated, service_role;

select private.patch_once(
  'private.site_labour_totals(uuid, date, date)'::regprocedure,
  'from private.labour_cost_rows_all(p_organisation_id, v_from, v_to, null, null) x',
  'from private.labour_cost_rows_split(p_organisation_id, v_from, v_to) x -- 3.11'
);
-- 3.11: someone with under 10% of their month at a place (a split share) doesn't count towards
-- the 3 workers there, so a tiny split can't show a two-person site.
select private.patch_once(
  'private.site_labour_totals(uuid, date, date)'::regprocedure,
  'x.worker_id as w, x.cost_kobo as k,',
  'x.worker_id as w, x.cost_kobo as k, x.tiny as tiny,'
);
select private.patch_once(
  'private.site_labour_totals(uuid, date, date)'::regprocedure,
  'select r.mo, r.b, r.s, r.rid, r.w, sum(r.k) as k',
  'select r.mo, r.b, r.s, r.rid, r.w, sum(r.k) as k, bool_and(r.tiny) as tiny'
);
select private.patch_once(
  'private.site_labour_totals(uuid, date, date)'::regprocedure,
  '(count(*) filter (where rw.k > 0) >= 3',
  '(count(*) filter (where rw.k > 0 and not rw.tiny) >= 3'
);
select private.patch_once(
  'private.site_labour_totals(uuid, date, date)'::regprocedure,
  'select r.mo, r.b, r.s, r.w, sum(r.k) as k',
  'select r.mo, r.b, r.s, r.w, sum(r.k) as k, bool_and(r.tiny) as tiny'
);
select private.patch_once(
  'private.site_labour_totals(uuid, date, date)'::regprocedure,
  'count(*) filter (where pw.k > 0) as workers',
  'count(*) filter (where pw.k > 0 and not pw.tiny) as workers'
);

-- ---------------------------------------------------------------------------------------------
-- 5. Project labour
-- ---------------------------------------------------------------------------------------------

-- For every released payslip with a month under a split: what each project gets. A payslip's month
-- amounts are the labour cost lines' own (7.0's split over the period's approved days, 12.9's days
-- off included). A month under a split is shared by its basis points; its other months by the
-- minutes worked on each project, as before. A row with no project marks the payslip as counted
-- here, so the caller leaves it out of its own sharing.
create function private.split_project_parts(p_organisation_id uuid, p_until date)
returns table (payslip_id uuid, project_id uuid, part_kobo bigint)
language plpgsql
stable
security definer
set search_path = ''
set enable_nestloop = off
as $$
#variable_conflict use_column
declare
  v_lo date;
  v_hi date;
begin
  if not exists (
    select 1 from public.worker_cost_splits s where s.organisation_id = p_organisation_id
  ) then
    return;
  end if;
  select min(r.period_start), max(r.period_end) into v_lo, v_hi
  from public.payroll_runs r
  where r.organisation_id = p_organisation_id and r.status = 'released'
    and r.kind in ('regular', 'off_cycle') and r.period_start <= p_until;
  if v_lo is null then
    return;
  end if;

  return query
  with slips as (
    select p.id as sid, p.worker_id as w, p.employer_cost_kobo as cost,
      r.period_start as ps, r.period_end as pe
    from public.payroll_runs r
    join public.payslips p on p.organisation_id = r.organisation_id and p.run_id = r.id
    where r.organisation_id = p_organisation_id and r.status = 'released'
      and r.kind in ('regular', 'off_cycle') and r.period_start <= p_until
      -- Only payslips a split can reach: one of that worker's starts by the period's end.
      and exists (
        select 1 from public.worker_cost_splits s
        where s.organisation_id = p_organisation_id and s.worker_id = p.worker_id
          and s.effective_from <= r.period_end
      )
  ),
  days as materialized (
    select l.worker_id as w, l.work_date as d, l.site_id as s, st.kind as k, wu.contract_id as c,
      wu.project_id as pid, (l.worked_minutes + l.ot_minutes)::bigint as m
    from public.timesheet_lines l
    left join public.sites st
      on st.organisation_id = l.organisation_id and st.id = l.site_id
    left join public.work_units wu
      on wu.organisation_id = l.organisation_id and wu.timesheet_line_id = l.id
        and wu.status = 'approved'
    where l.organisation_id = p_organisation_id and l.status = 'approved'
      and l.work_date between v_lo and v_hi
      and l.worked_minutes + l.ot_minutes > 0
      and l.worker_id in (select sl.w from slips sl)
  ),
  off_days as materialized (
    select o.worker_id as w, o.day as d, o.site_id as s, o.site_kind as k, o.minutes as m
    from private.labour_off_days(p_organisation_id, v_lo, v_hi) o
  ),
  -- private.labour_cost_split's month amounts, worked out for every payslip at once (one call a
  -- payslip is too slow for a large company): the same groups, the same order, largest remainder.
  groups as (
    select x.sid, x.mo,
      to_char(x.mo, 'YYYY-MM-DD') || '|' || x.b || '|' || coalesce(x.s::text, '') || '|'
        || coalesce(x.c::text, '') as sort_key,
      sum(x.m)::numeric as weight
    from (
      select u.sid, date_trunc('month', u.d)::date as mo, u.b,
        case when u.b = 'site' then u.s end as s, case when u.b = 'site' then u.c end as c, u.m
      from (
        select sl.sid, d.d, d.s, d.c, private.labour_bucket(d.s, d.k) as b, d.m
        from slips sl join days d on d.w = sl.w and d.d between sl.ps and sl.pe
        union all
        select sl.sid, f.d, f.s, null::uuid,
          case when f.s is null then 'office' else private.labour_bucket(f.s, f.k) end, f.m
        from slips sl join off_days f on f.w = sl.w and f.d between sl.ps and sl.pe
      ) u
      where u.m > 0
    ) x
    group by x.sid, x.mo, x.b, x.s, x.c
  ),
  based as (
    select g.sid, g.mo, g.sort_key,
      div(sl.cost * g.weight, sum(g.weight) over w) as base,
      mod(sl.cost * g.weight, sum(g.weight) over w) as rest,
      sl.cost as cost
    from groups g join slips sl on sl.sid = g.sid
    window w as (partition by g.sid)
  ),
  ranked as (
    select b.sid, b.mo, b.base,
      b.cost - sum(b.base) over (partition by b.sid) as spare,
      row_number() over (partition by b.sid order by b.rest desc, b.sort_key collate "C") as n
    from based b
  ),
  months as materialized (
    select r.sid, sl.w, sl.ps, sl.pe, r.mo,
      sum(r.base + case when r.n <= r.spare then 1 else 0 end)::bigint as kobo
    from ranked r join slips sl on sl.sid = r.sid
    group by r.sid, sl.w, sl.ps, sl.pe, r.mo
    union all
    -- No days at all: the whole cost in the period's last month.
    select sl.sid, sl.w, sl.ps, sl.pe, date_trunc('month', sl.pe)::date, sl.cost
    from slips sl
    where not exists (select 1 from groups g where g.sid = sl.sid)
  ),
  forced as (
    select distinct on (m.sid, m.mo) m.*, nullif(v.parts, '[]'::jsonb) as parts
    from months m
    left join public.worker_cost_splits v
      on v.organisation_id = p_organisation_id and v.worker_id = m.w and v.effective_from <= m.mo
    order by m.sid, m.mo, v.version desc nulls last
  ),
  split_slips as (select distinct f.sid from forced f where f.parts is not null),
  -- Each distinct split resolved once, not once a payslip.
  targets as materialized (
    select d.parts, t.weights, t.projects
    from (select distinct f.parts from forced f where f.parts is not null) d
    cross join lateral (
      select array_agg(c.bps::bigint order by c.ord) as weights,
        array_agg(c.project_id order by c.ord) as projects
      from private.cost_split_targets(p_organisation_id, d.parts) c
    ) t
  ),
  by_split as (
    select f.sid, a.pid, a.part
    from forced f
    join targets t on t.parts = f.parts
    cross join lateral unnest(t.projects, private.allocate_kobo(f.kobo, t.weights)) as a(pid, part)
    where a.pid is not null
  ),
  plain as (
    select f.sid, f.kobo, f.mo, d.pid, sum(d.m)::bigint as m
    from forced f
    join days d on d.w = f.w and d.d between f.ps and f.pe
      and date_trunc('month', d.d)::date = f.mo
    where f.parts is null and f.sid in (select ss.sid from split_slips ss)
    group by f.sid, f.kobo, f.mo, d.pid
  ),
  by_days as (
    select g.sid, u.pid, u.part
    from (
      select p.sid, p.mo, min(p.kobo) as kobo,
        array_agg(p.pid order by p.pid is null, p.pid::text collate "C") as pids,
        array_agg(p.m order by p.pid is null, p.pid::text collate "C") as ms
      from plain p
      group by p.sid, p.mo
    ) g
    cross join lateral unnest(g.pids, private.allocate_kobo(g.kobo, g.ms)) as u(pid, part)
    where u.pid is not null
  )
  select ss.sid, null::uuid, 0::bigint from split_slips ss
  union all
  select b.sid, b.pid, b.part from by_split b
  union all
  select b.sid, b.pid, b.part from by_days b;
end;
$$;
revoke all on function private.split_project_parts(uuid, date)
  from public, anon, authenticated, service_role;

select private.patch_once(
  'private.project_budget(uuid, uuid, date)'::regprocedure,
  '  by_project as (
    select pd.payslip_id as sid, pd.project_id as pid, min(pd.cost_kobo) as cost,
      sum(pd.minutes)::bigint as m
    from pd
    where v_labour_view = ''full''',
  '  -- 3.11: payslips with a month under a cost split are shared out separately.
  sp as materialized (
    select * from private.split_project_parts(p_organisation_id, v_end)
    where v_labour_view = ''full''
  ),
  by_project as (
    select pd.payslip_id as sid, pd.project_id as pid, min(pd.cost_kobo) as cost,
      sum(pd.minutes)::bigint as m
    from pd
    where v_labour_view = ''full''
      and not exists (select 1 from sp where sp.payslip_id = pd.payslip_id)'
);
select private.patch_once(
  'private.project_budget(uuid, uuid, date)'::regprocedure,
  '(select coalesce(sum(p.part), 0)::bigint from parts p)',
  '(select coalesce(sum(p.part), 0)::bigint from parts p)
      + (select coalesce(sum(sp.part_kobo), 0)::bigint from sp where sp.project_id = p_project_id)'
);

select private.patch_once(
  'private.project_totals(uuid)'::regprocedure,
  '  by_project as (
    select pd.payslip_id as sid, pd.project_id as pid, min(pd.cost_kobo) as cost,
      sum(pd.minutes)::bigint as m
    from pd
    where v_labour_seen',
  '  sp as materialized (
    select * from private.split_project_parts(p_organisation_id, v_end)
    where v_labour_seen
  ),
  by_project as (
    select pd.payslip_id as sid, pd.project_id as pid, min(pd.cost_kobo) as cost,
      sum(pd.minutes)::bigint as m
    from pd
    where v_labour_seen
      and not exists (select 1 from sp where sp.payslip_id = pd.payslip_id) -- 3.11'
);
select private.patch_once(
  'private.project_totals(uuid)'::regprocedure,
  '    group by u.pid
  )',
  '    group by u.pid
  ),
  -- 3.11: with the split payslips'' own parts.
  labour_all as (
    select z.project_id, sum(z.kobo) as kobo
    from (
      select la.project_id, la.kobo from labour la
      union all
      select sp.project_id, sp.part_kobo from sp where sp.project_id is not null
    ) z
    group by z.project_id
  )'
);
select private.patch_once(
  'private.project_totals(uuid)'::regprocedure,
  'left join labour l on l.project_id = p.id',
  'left join labour_all l on l.project_id = p.id'
);

drop function private.patch_once(regprocedure, text, text);
