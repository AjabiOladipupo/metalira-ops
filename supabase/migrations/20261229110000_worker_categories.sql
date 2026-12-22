-- Slice 12.3: staff categories (docs/PHASE_12.md "12.3 Staff categories").
--
-- An optional label on each employee: full time, part time, intern, corps member, volunteer,
-- consultant or board member. It is a label ONLY. The 4 employment types stay and still drive
-- probation, the daily-worker exemptions and the payslip checks; nothing in pay, tax, pension,
-- leave or probation reads `workers.category`. Empty for everyone until someone sets it.
--
-- 1. The type, the column, its index and its grants. RLS, the CR.4 People area guard and the row
--    audit trigger (workers_audit, before and after) already cover every column of workers, so the
--    same people read and change it as the job title: owner, super admin, admin and HR change it.
-- 2. public.create_worker: restated from 20261119115000 with one more column (Add employee, the
--    people import through commit_import_batch, and invite approval all insert through it).
-- 3. my_reportees: a line manager reads their own people's category, as their job title. The two
--    functions are dropped and made again because their result gains a column; bodies otherwise
--    as in 20261121110000.
-- 4. private.approve_self_onboarding passes the category on. Patched in place, one line, so it
--    keeps whatever an earlier migration made of the rest.

-- ---------------------------------------------------------------------------------------------
-- 1. The column
-- ---------------------------------------------------------------------------------------------

create type public.worker_category as enum (
  'full_time', 'part_time', 'intern', 'corps_member', 'volunteer', 'consultant', 'board'
);

comment on type public.worker_category is
  'Slice 12.3: an optional staff category. A label only: never read it to decide pay, tax, pension, leave or probation (employment_type does that).';

alter table public.workers add column category public.worker_category;

comment on column public.workers.category is
  'Slice 12.3: optional staff category, a label only. It changes no pay, tax, leave or probation rule. Null means not set.';

create index workers_category_idx on public.workers (organisation_id, category)
  where category is not null;

grant insert (category) on table public.workers to authenticated;
grant update (category) on table public.workers to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. create_worker
-- ---------------------------------------------------------------------------------------------

create or replace function public.create_worker(p_worker jsonb, p_pay_rate jsonb default null)
returns uuid
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_org uuid;
  r public.workers;
begin
  r := jsonb_populate_record(null::public.workers, p_worker);

  insert into public.workers (
    id, organisation_id, staff_id, first_name, last_name, phone, email, job_title,
    department_id, line_manager_worker_id, line_manager_membership_id, employment_type,
    start_date, nin_enc, tin, tax_state, pfa_name, rsa_pin_enc, rsa_pin_last4, nhf_opt_in,
    annual_rent_declared_kobo, next_of_kin_name, next_of_kin_phone, supervisor_clock_in, category
  )
  values (
    r.id, r.organisation_id, r.staff_id, r.first_name, r.last_name, r.phone, r.email,
    r.job_title, r.department_id, r.line_manager_worker_id, r.line_manager_membership_id,
    r.employment_type, r.start_date, r.nin_enc, r.tin, r.tax_state, r.pfa_name, r.rsa_pin_enc,
    r.rsa_pin_last4, coalesce(r.nhf_opt_in, false), r.annual_rent_declared_kobo,
    r.next_of_kin_name, r.next_of_kin_phone, coalesce(r.supervisor_clock_in, false), r.category
  )
  returning id, organisation_id into v_id, v_org;

  if num_nulls(r.bank_name, r.account_name, r.bank_account_enc, r.bank_account_last4) = 0 then
    insert into public.bank_detail_changes (
      organisation_id, worker_id, bank_name, account_name, bank_account_enc, bank_account_last4,
      reason, bank_code, bank_lookup_id, bank_account_digest, name_check, name_check_reason
    )
    values (
      v_org, v_id, r.bank_name, r.account_name, r.bank_account_enc, r.bank_account_last4,
      'Bank details for a new employee', r.bank_code,
      nullif(p_worker ->> 'bank_lookup_id', '')::uuid,
      nullif(p_worker ->> 'bank_account_digest', ''),
      nullif(p_worker ->> 'name_check', '')::public.bank_name_check,
      nullif(btrim(p_worker ->> 'name_check_reason'), '')
    );
  end if;

  if p_pay_rate is not null then
    perform public.add_pay_rate(v_org, v_id, p_pay_rate);
  end if;

  return v_id;
end;
$$;

revoke all on function public.create_worker(jsonb, jsonb) from public, anon;
grant execute on function public.create_worker(jsonb, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. my_reportees
-- ---------------------------------------------------------------------------------------------

drop function public.my_reportees(uuid);
drop function private.my_reportees(uuid);

create function private.my_reportees(p_organisation_id uuid)
returns table (
  id uuid,
  staff_id text,
  first_name text,
  last_name text,
  phone text,
  email text,
  job_title text,
  category public.worker_category,
  department_id uuid,
  department_name text,
  employment_type public.employment_type,
  status public.worker_status,
  start_date date,
  end_date date,
  line_manager_worker_id uuid,
  line_manager_membership_id uuid,
  line_manager_name text,
  usual_work_days smallint[],
  supervisor_clock_in boolean,
  site_ids uuid[],
  site_names text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  with keys as (
    -- The caller's line_manager membership in this company (trusted session only; at most
    -- one, as a login holds one role per company).
    select k.organisation_id, k.membership_id, k.worker_id
    from private.my_line_manager_keys() k
    where p_organisation_id is not null
      and k.organisation_id = p_organisation_id
  ),
  reportees as (
    select w.*
    from keys k
    join public.workers w
      on w.organisation_id = k.organisation_id
     and (
       w.line_manager_membership_id = k.membership_id
       or (k.worker_id is not null and w.line_manager_worker_id = k.worker_id)
     )
  )
  select
    r.id,
    r.staff_id,
    r.first_name,
    r.last_name,
    r.phone,
    r.email,
    r.job_title,
    r.category,
    r.department_id,
    d.name,
    r.employment_type,
    r.status,
    r.start_date,
    r.end_date,
    r.line_manager_worker_id,
    r.line_manager_membership_id,
    coalesce(
      nullif(btrim(lmw.first_name || ' ' || lmw.last_name), ''),
      nullif(btrim(p.full_name), '')
    ),
    r.usual_work_days,
    r.supervisor_clock_in,
    coalesce(mapped.site_ids, '{}'::uuid[]),
    coalesce(mapped.site_names, '{}'::text[])
  from reportees r
  left join public.departments d
    on d.organisation_id = r.organisation_id and d.id = r.department_id
  left join public.workers lmw
    on lmw.organisation_id = r.organisation_id and lmw.id = r.line_manager_worker_id
  left join public.memberships lmm
    on lmm.organisation_id = r.organisation_id and lmm.id = r.line_manager_membership_id
  left join public.profiles p on p.user_id = lmm.user_id
  -- The sites the reportee is mapped to now or from the next shift, as the People screens
  -- count them (an assignment ending today is already replaced).
  left join lateral (
    select
      array_agg(s.id order by s.name, s.id) as site_ids,
      array_agg(s.name order by s.name, s.id) as site_names
    from (
      select distinct si.id, si.name
      from public.worker_assignments a
      join public.sites si on si.organisation_id = a.organisation_id and si.id = a.site_id
      where a.organisation_id = r.organisation_id
        and a.worker_id = r.id
        and a.site_id is not null
        and (a.effective_to is null or a.effective_to > private.org_today(r.organisation_id))
    ) s
  ) mapped on true
  order by r.last_name, r.first_name, r.id
$$;

revoke all on function private.my_reportees(uuid) from public, anon;
grant execute on function private.my_reportees(uuid) to authenticated;

create function public.my_reportees(p_organisation_id uuid)
returns table (
  id uuid,
  staff_id text,
  first_name text,
  last_name text,
  phone text,
  email text,
  job_title text,
  category public.worker_category,
  department_id uuid,
  department_name text,
  employment_type public.employment_type,
  status public.worker_status,
  start_date date,
  end_date date,
  line_manager_worker_id uuid,
  line_manager_membership_id uuid,
  line_manager_name text,
  usual_work_days smallint[],
  supervisor_clock_in boolean,
  site_ids uuid[],
  site_names text[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_reportees(p_organisation_id)
$$;

revoke all on function public.my_reportees(uuid) from public, anon;
grant execute on function public.my_reportees(uuid) to authenticated;

comment on function public.my_reportees(uuid) is
  'The caller''s reportees in this company (line_manager role, trusted session), safe columns only: no bank, tax, NIN, RSA, pension, NHF, rent, pay or next-of-kin columns (slice 4.0; category added in 12.3). No rows for anyone else.';

-- ---------------------------------------------------------------------------------------------
-- 4. Invite approval
-- ---------------------------------------------------------------------------------------------

do $patch$
declare
  v_def text := pg_catalog.pg_get_functiondef(
    'private.approve_self_onboarding(uuid, uuid, jsonb, jsonb, bytea, uuid, bytea)'::regprocedure);
  v_line constant text := '''employment_type'', p_worker ->> ''employment_type'',';
  v_new constant text := v_line || '
        ''category'', nullif(p_worker ->> ''category'', ''''),';
begin
  if (length(v_def) - length(replace(v_def, v_line, ''))) / length(v_line) <> 1 then
    raise exception 'approve_self_onboarding: expected the employment type line exactly once';
  end if;
  execute replace(v_def, v_line, v_new);
end;
$patch$;
