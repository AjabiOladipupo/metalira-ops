-- Slice 9.1, backup and restore drill: run by 4-check.ps1 on the COPY only, never on production.
-- Everything happens inside one transaction that ends with ROLLBACK, so the copy is left as it was.
--
-- The tenancy isolation check on the restored data (Phase 9 done-when 2). The repo's own
-- isolation suite (tests/rls/isolation.test.ts) runs only against a local stack by design (it
-- refuses any hosted project) and runs in CI on every pull request; this probe checks the
-- restored rows themselves under the restored policies:
--
--   For up to 5 restored members, each in a different company, it signs in as that member
--   (a request with their user id and a session made inside this transaction, as the Data API
--   would) and counts, in every public table that has organisation_id, the rows of companies the
--   member does not belong to. Every such count must be 0. As a positive control it also counts
--   the member's own companies' rows they can see. Then it does the same as the anon (signed-out)
--   role for every public table.
--
-- It prints counts and table names only: no rows, no ids, no names.

begin;

-- Only on a restore-drill copy: refuse any database without the drill's marker (sql/marker.sql).
do $$
begin
  if to_regclass('restore_drill.marker') is null then
    raise exception 'Not a restore-drill copy (no restore_drill.marker). Nothing was run.';
  end if;
end
$$;

create temporary table drill_probe (line text) on commit drop;

do $$
declare
  v_tables text[];
  v_all_tables text[];
  v_member record;
  v_orgs uuid[];
  v_session uuid;
  v_table text;
  v_count bigint;
  v_members integer := 0;
  v_checks integer := 0;
  v_denied integer := 0;
  v_own_rows bigint := 0;
  v_own_visible bigint := 0;
  v_leaks text[] := '{}';
  v_anon_leaks text[] := '{}';
  v_anon_denied integer := 0;
  v_i integer;
  v_t_own bigint[];
  v_t_visible bigint[];
  v_t_other bigint[];
begin
  -- Every public table with an organisation_id column, and every public table.
  select coalesce(array_agg(format('%I.%I', c.table_schema, c.table_name) order by c.table_name), '{}')
    into v_tables
  from information_schema.columns c
  join information_schema.tables t
    on t.table_schema = c.table_schema and t.table_name = c.table_name
  where c.table_schema = 'public' and c.column_name = 'organisation_id'
    and t.table_type = 'BASE TABLE';

  v_t_own := array_fill(0::bigint, array[greatest(cardinality(v_tables), 1)]);
  v_t_visible := v_t_own;
  v_t_other := v_t_own;

  select coalesce(array_agg(format('%I.%I', table_schema, table_name) order by table_name), '{}')
    into v_all_tables
  from information_schema.tables
  where table_schema = 'public' and table_type = 'BASE TABLE';

  for v_member in
    select distinct on (m.organisation_id) m.organisation_id, m.user_id
    from public.memberships m
    join auth.users u on u.id = m.user_id
    order by m.organisation_id, m.created_at, m.user_id
    limit 5
  loop
    v_members := v_members + 1;
    v_orgs := array(select m.organisation_id from public.memberships m where m.user_id = v_member.user_id);

    -- The member's own rows, counted as postgres (bypasses RLS) for the positive control.
    for v_i in 1..cardinality(v_tables) loop
      v_table := v_tables[v_i];
      execute format('select count(*) from %s where organisation_id = any ($1)', v_table)
        into v_count using v_orgs;
      v_own_rows := v_own_rows + v_count;
      v_t_own[v_i] := v_t_own[v_i] + v_count;
    end loop;

    -- Sign in as the member for the rest of this loop (rolled back at the end).
    v_session := gen_random_uuid();
    insert into auth.sessions (id, user_id, created_at, updated_at)
    values (v_session, v_member.user_id, now(), now());
    perform set_config('request.jwt.claims', json_build_object(
      'sub', v_member.user_id,
      'role', 'authenticated',
      'aud', 'authenticated',
      'session_id', v_session,
      'aal', 'aal1',
      'amr', json_build_array(json_build_object('method', 'otp', 'timestamp', extract(epoch from now())::bigint))
    )::text, true);
    perform set_config('request.jwt.claim.sub', v_member.user_id::text, true);
    perform set_config('role', 'authenticated', true);

    for v_i in 1..cardinality(v_tables) loop
      v_table := v_tables[v_i];
      v_checks := v_checks + 1;
      begin
        execute format(
          'select count(*) from %s where coalesce(organisation_id = any ($1), false) = false',
          v_table) into v_count using v_orgs;
        if v_count > 0 then
          v_leaks := array_append(v_leaks, v_table);
        end if;
        v_t_other[v_i] := v_t_other[v_i] + v_count;
        execute format('select count(*) from %s where organisation_id = any ($1)', v_table)
          into v_count using v_orgs;
        v_own_visible := v_own_visible + v_count;
        v_t_visible[v_i] := v_t_visible[v_i] + v_count;
      exception when insufficient_privilege then
        v_denied := v_denied + 1;
      end;
    end loop;

    perform set_config('role', 'postgres', true);
  end loop;

  -- Signed out (anon): no public table shows a row.
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('role', 'anon', true);
  foreach v_table in array v_all_tables loop
    begin
      execute format('select count(*) from %s', v_table) into v_count;
      if v_count > 0 then
        v_anon_leaks := array_append(v_anon_leaks, v_table);
      end if;
    exception when insufficient_privilege then
      v_anon_denied := v_anon_denied + 1;
    end;
  end loop;
  perform set_config('role', 'postgres', true);

  insert into drill_probe values
    (format('isolation.members_checked|%s', v_members)),
    (format('isolation.tables_with_organisation_id|%s', coalesce(array_length(v_tables, 1), 0))),
    (format('isolation.table_checks|%s', v_checks)),
    (format('isolation.checks_refused_by_grants|%s', v_denied)),
    (format('isolation.checks_seeing_other_companies|%s', coalesce(array_length(v_leaks, 1), 0))),
    (format('isolation.own_company_rows|%s', v_own_rows)),
    (format('isolation.own_company_rows_visible|%s', v_own_visible)),
    (format('isolation.anon_tables_checked|%s', coalesce(array_length(v_all_tables, 1), 0))),
    (format('isolation.anon_tables_with_rows|%s', coalesce(array_length(v_anon_leaks, 1), 0))),
    (format('isolation.anon_refused_by_grants|%s', v_anon_denied));
  if coalesce(array_length(v_leaks, 1), 0) > 0 then
    insert into drill_probe values (format('isolation.LEAK_tables|%s',
      (select string_agg(distinct x, ' ' order by x) from unnest(v_leaks) x)));
  end if;
  if coalesce(array_length(v_anon_leaks, 1), 0) > 0 then
    insert into drill_probe values (format('isolation.anon_tables|%s', array_to_string(v_anon_leaks, ' ')));
  end if;
  -- Per-table positive control: every table where the checked members own rows, with how many
  -- of those they could see and how many rows of other companies they saw (must be 0).
  for v_i in 1..cardinality(v_tables) loop
    if v_t_own[v_i] > 0 then
      insert into drill_probe values (format('isolation.table.%s|own %s, seen %s, other companies seen %s',
        v_tables[v_i], v_t_own[v_i], v_t_visible[v_i], v_t_other[v_i]));
    end if;
  end loop;
  insert into drill_probe values (format('isolation.tables_with_own_rows_none_seen|%s',
    (select count(*) from generate_series(1, cardinality(v_tables)) i
     where v_t_own[i] > 0 and v_t_visible[i] = 0)));

  insert into drill_probe values (format('isolation.result|%s',
    case
      when v_members = 0 then 'NOT RUN (no members on the copy)'
      when coalesce(array_length(v_leaks, 1), 0) > 0 then 'FAILED'
      when v_own_rows > 0 and v_own_visible = 0 then 'FAILED (positive control: members see none of their own rows)'
      else 'PASSED'
    end));
end
$$;

select line from drill_probe;

rollback;
