-- Freelancer pack FP.2 fix-up (security review M1 of PR #116).
--
-- A "No fixed site" placeholder is hidden from every signed-in reader by RLS, so
-- private.contract_sites_guard, which runs as the caller, can't read the site's client and its
-- MLCO2 check ("That site belongs to another client") let a placeholder through. Someone who knew
-- another client's placeholder id (it is on that client's work units) could link it to a draft
-- contract, where the link could then never be removed (MLNS1), and record jobs for one client on
-- another client's placeholder.
--
-- 1. private.contract_sites_placeholder_flag (BEFORE INSERT OR UPDATE, security definer, ENABLE
--    ALWAYS) now also refuses a placeholder whose client isn't the contract's client (MLCO2), for
--    every writer: signed-in users, the secret key and the database owner.
-- 2. private.record_job also requires the job's site to belong to the contract's client (MLJB4),
--    whatever the contract_sites rows say.
--
-- Refusals: MLCO2 (existing code) a placeholder of another client linked to a contract; MLJB4
-- (unchanged) a job's site isn't one of the contract's client sites.

-- ---------------------------------------------------------------------------
-- 1. contract_sites: a placeholder link only on its own client's contract
-- ---------------------------------------------------------------------------

create or replace function private.contract_sites_placeholder_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_placeholder boolean;
  v_site_client uuid;
begin
  select s.is_placeholder, s.client_id into v_placeholder, v_site_client
  from public.sites s
  where s.organisation_id = new.organisation_id and s.id = new.site_id;
  new.is_placeholder := coalesce(v_placeholder, false);
  if new.is_placeholder and not exists (
    select 1 from public.contracts c
    where c.organisation_id = new.organisation_id and c.id = new.contract_id
      and c.client_id = v_site_client
  ) then
    raise exception 'That site belongs to another client.' using errcode = 'MLCO2';
  end if;
  return new;
end;
$$;

revoke all on function private.contract_sites_placeholder_flag() from public, anon, authenticated;

-- A link made before this fix to another client's placeholder stops the migration, so it is
-- looked at by hand rather than left on a contract (none is expected).
do $$
begin
  if exists (
    select 1
    from public.contract_sites cs
    join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
    join public.contracts c on c.organisation_id = cs.organisation_id and c.id = cs.contract_id
    where s.is_placeholder and s.client_id is distinct from c.client_id
  ) then
    raise exception 'A contract is linked to another client''s "No fixed site". Fix it by hand first.';
  end if;
end;
$$;

-- Note (security review L4 of PR #116): private.sites_placeholder_guard fires on UPDATE only. A
-- placeholder can't be made on insert by a signed-in user (is_placeholder isn't granted); only
-- private.placeholder_site_for, the secret key or the database owner can, and the unique index
-- keeps it to one per client.

-- ---------------------------------------------------------------------------
-- 2. record_job: the job's site belongs to the contract's client
-- ---------------------------------------------------------------------------

-- As in 20261202100000_freelancer_no_site, plus: the site's client is the contract's client
-- (MLJB4), so a job never lands on another client's site even if such a link existed.
create or replace function private.record_job(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_site_id uuid,
  p_work_date date,
  p_role text,
  p_band text,
  p_quantity integer,
  p_description text,
  p_worker_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_contract public.contracts%rowtype;
  v_today date;
  v_role text;
  v_band text;
  v_description text;
  v_line uuid;
  v_unit uuid;
  v_site uuid := p_site_id;
  v_services boolean;
begin
  v_uid := private.require_job_role(p_organisation_id);
  select c.* into v_contract
  from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id
  for share;
  if not found then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  if v_contract.type <> 'per_job' then
    raise exception 'Jobs are recorded on per job contracts only.' using errcode = 'MLJB1';
  end if;
  if v_contract.status = 'draft' or v_contract.go_live_date is null then
    raise exception 'This contract isn''t live yet. Jobs are recorded once it is.'
      using errcode = 'MLJB2';
  end if;
  v_today := private.org_today(p_organisation_id);
  if p_work_date is null or p_work_date > v_today then
    raise exception 'Choose the day the job was done: today or earlier.' using errcode = 'MLJB3';
  end if;
  if p_work_date < v_contract.go_live_date
    or (v_contract.end_date is not null and p_work_date > v_contract.end_date) then
    raise exception 'Choose a day inside the contract''s dates (% to %).',
      to_char(v_contract.go_live_date, 'FMDD Mon YYYY'),
      coalesce(to_char(v_contract.end_date, 'FMDD Mon YYYY'), 'today')
      using errcode = 'MLJB3';
  end if;
  -- Freelancer pack FP.2: a services company may leave the site out; the job then goes on its
  -- client's hidden "No fixed site" (linked to the contract here if it isn't yet). Only a
  -- services company uses that site, even when its id is passed; everyone else names a real one.
  v_services := private.org_is_services(p_organisation_id);
  if v_site is null and v_services then
    v_site := private.link_placeholder_site(p_organisation_id, p_contract_id);
  end if;
  if v_site is null or not exists (
    select 1
    from public.contract_sites cs
    join public.sites s on s.organisation_id = cs.organisation_id and s.id = cs.site_id
    where cs.organisation_id = p_organisation_id and cs.contract_id = p_contract_id
      and cs.site_id = v_site and s.kind = 'client'
      and s.client_id = v_contract.client_id
      and (v_services or not s.is_placeholder)
  ) then
    raise exception 'Choose one of this contract''s sites.' using errcode = 'MLJB4';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 10000 then
    raise exception 'Enter how many: a whole number from 1 to 10,000.' using errcode = 'MLJB6';
  end if;
  v_role := private.job_text(p_role, 80, 'Choose the job rate.');
  v_band := coalesce(nullif(btrim(coalesce(p_band, '')), ''), 'standard');
  v_band := private.job_text(v_band, 40, 'Choose the job rate.');
  v_description := private.job_text(
    p_description, 300, 'Describe the job in plain text, up to 300 characters, without web addresses.'
  );
  -- The job rate line on the version in force that day, matched by its rate key.
  select l.id into v_line
  from public.rate_cards rc
  join public.rate_card_lines l on l.organisation_id = rc.organisation_id and l.rate_card_id = rc.id
  where rc.organisation_id = p_organisation_id and rc.contract_id = p_contract_id
    and rc.effective_from <= p_work_date
    and (rc.effective_to is null or rc.effective_to >= p_work_date)
    and l.unit = 'job'
    and private.rate_key_part(l.role) = private.rate_key_part(v_role)
    and private.rate_key_part(l.band) = private.rate_key_part(v_band)
  limit 1;
  if v_line is null then
    raise exception 'The rate card in force on % has no job rate for %. Add it to the rate card first.',
      to_char(p_work_date, 'FMDD Mon YYYY'), v_role using errcode = 'MLJB5';
  end if;
  if p_worker_id is not null and not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_worker_id
  ) then
    raise exception 'That person wasn''t found.' using errcode = 'MLJB8';
  end if;

  insert into public.work_units (
    organisation_id, contract_id, site_id, worker_id, kind, work_date, unit, quantity_minutes,
    ot_minutes, contract_type, billable, rate_role, rate_band, quantity, description, recorded_by
  ) values (
    p_organisation_id, p_contract_id, v_site, p_worker_id, 'job', p_work_date, 'job', 0,
    0, 'per_job', true, v_role, v_band, p_quantity, v_description, v_uid
  )
  returning id into v_unit;

  perform private.log_audit_impl(
    p_organisation_id, 'work_unit.job_recorded', 'work_units', v_unit, null,
    jsonb_build_object(
      'contract_id', p_contract_id, 'site_id', v_site, 'no_fixed_site', p_site_id is null,
      'work_date', p_work_date,
      'role', v_role, 'band', v_band, 'quantity', p_quantity,
      'worker_named', p_worker_id is not null
    ),
    null
  );
  return jsonb_build_object('work_unit_id', v_unit, 'rate_card_line_id', v_line);
end;
$$;

revoke all on function private.record_job(uuid, uuid, uuid, date, text, text, integer, text, uuid)
  from public, anon;
grant execute on function private.record_job(uuid, uuid, uuid, date, text, text, integer, text, uuid)
  to authenticated;
