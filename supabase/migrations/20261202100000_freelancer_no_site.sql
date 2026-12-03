-- Freelancer pack slices FP.1 and FP.2 (docs/FREELANCER_PACK.md, owner's answers of 2 Dec 2026).
--
-- FP.1 Consultancy WHT default.
-- 1. A rate line's (and an invoice line's) service type may be 'consultancy': consultancy,
--    technical, management or professional fees. private.default_wht_rate_bps gives it 5%, as the
--    Withholding Regulations 2024 (docs/RULES_NIGERIA.md) and the accountant's 1 Dec 2026 answer
--    say; the owner decided 5% on 2 Dec 2026. It is a starting value, editable per line, and what
--    a client actually deducts shows as a WHT variance as before. The app offers the type to
--    services companies (src/lib/rate-cards.ts serviceTypesFor); workforce companies see no change.
--
-- FP.2 Jobs without a site, for services companies (organisations.business_type = 'services').
-- 2. `sites.is_placeholder`: a client's hidden "No fixed site". At most one per client
--    (sites_placeholder_client_key), always a client site with no address, pin, outline or
--    geofence, always named "No fixed site", and no real site may take that name (so the invoice
--    line, which names a site, can leave it out: src/lib/billing/pricing.ts). Nobody can set the
--    column (it isn't granted) and a placeholder never changes (private.sites_placeholder_guard,
--    ENABLE ALWAYS, MLNS1). Only the definer functions below make one.
-- 3. Hidden by RLS: sites_select and sites_update skip placeholders, and `contract_sites` gains
--    `is_placeholder` (copied from the site by private.contract_sites_placeholder_flag, never
--    from the insert) so contract_sites_select and contract_sites_delete skip those links. Every
--    site list, count, picker, roster, Live attendance, the geofence warnings, the worker app and
--    Lira read through RLS, so none of them sees it. A placeholder link is never removed
--    (private.contract_sites_keep_placeholder, ENABLE ALWAYS, MLNS1). Invoices, the unbilled
--    queue and the invoice PDF read through the definer functions of slices 6.1 and 6.2, which
--    still see it: the head-office guard (MLHO4, a placeholder is kind 'client'), invoice line
--    grouping (contract, site, rate key) and the Work Unit's site keep working unchanged.
-- 4. A placeholder takes no posts, headcount, roster requirements, shifts, checkpoints, people
--    (mapping) or clock-ins: private.refuse_placeholder_site, ENABLE ALWAYS, MLNS2.
-- 5. private.placeholder_site_for(org, client) finds or makes the client's placeholder, and
--    private.link_placeholder_site(org, contract) links it to the contract (a draft directly, a
--    live contract through 2.8's contract_site_adding flag) and returns its id. Both are
--    callable by nobody signed in. They run:
--    - after a services company's contract is inserted (private.contracts_link_placeholder);
--    - in activate_contract for a services company, before the checklist. The checklist then
--      counts the placeholder as the contract's site and asks no geofence of it (MLCT3); any
--      other company still needs a real site with a geofence;
--    - in record_job when a services company leaves the site out.
--    Existing services companies' draft and live contracts are linked below.
-- 6. record_job: p_site_id may be null for a services company only (the job goes on the
--    placeholder). A workforce company with no site, or naming a placeholder, is refused as
--    before (MLJB4). The audit event says whether the site was left out.
--
-- Refusals: MLNS1 a placeholder site changed or its contract link removed; MLNS2 a post,
-- headcount, roster requirement, shift, checkpoint, mapping or clock-in at a placeholder; MLJB4
-- (unchanged) a job's site isn't one of the contract's client sites.

-- ---------------------------------------------------------------------------
-- 1. FP.1: the consultancy service type
-- ---------------------------------------------------------------------------

alter table public.rate_card_lines drop constraint rate_card_lines_service_type_value;
alter table public.rate_card_lines
  add constraint rate_card_lines_service_type_value check (
    service_type in (
      'services', 'management_fee', 'rent_hire', 'goods', 'other', 'recruitment_fee',
      'reimbursed_cost', 'consultancy'
    )
  );

alter table public.invoice_lines drop constraint invoice_lines_service_type_value;
alter table public.invoice_lines
  add constraint invoice_lines_service_type_value check (
    service_type in (
      'services', 'management_fee', 'rent_hire', 'goods', 'other', 'recruitment_fee',
      'reimbursed_cost', 'consultancy'
    )
  );

-- The WHT rate a service type starts with (the accountant, 19 Nov and 1 Dec 2026; consultancy
-- 5%, the owner, 2 Dec 2026). The app shows the same defaults (src/lib/rate-cards.ts
-- DEFAULT_WHT_BPS).
create or replace function private.default_wht_rate_bps(p_service_type text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_service_type
    when 'management_fee' then 500
    when 'rent_hire' then 1000
    when 'recruitment_fee' then 500
    when 'consultancy' then 500
    when 'reimbursed_cost' then 0
    else 200
  end
$$;

revoke all on function private.default_wht_rate_bps(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. sites.is_placeholder
-- ---------------------------------------------------------------------------

alter table public.sites
  add column is_placeholder boolean not null default false;

alter table public.sites
  add constraint sites_placeholder_bare check (
    not is_placeholder or (
      kind = 'client' and client_id is not null and name = 'No fixed site'
      and address is null and state is null and landmark is null
      and centre is null and boundary is null and geofence is null
    )
  );

-- No real site takes the placeholder's name. NOT VALID: an older site already named so stays
-- (none is expected); every new name and rename is checked.
alter table public.sites
  add constraint sites_placeholder_name_reserved check (
    is_placeholder or lower(btrim(name)) <> 'no fixed site'
  ) not valid;

create unique index sites_placeholder_client_key on public.sites (organisation_id, client_id)
  where is_placeholder;

comment on column public.sites.is_placeholder is
  'Freelancer pack FP.2: the client''s hidden "No fixed site", which a services company''s jobs go on when they have no site. Hidden by RLS; no geofence, posts, people or clock-ins; never changes. Made only by private.placeholder_site_for.';

-- BEFORE INSERT/UPDATE on sites: a placeholder never changes, and no site becomes one. Whoever
-- writes (ENABLE ALWAYS): the secret key and the database owner too.
create function private.sites_placeholder_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (old.is_placeholder or new.is_placeholder) then
    raise exception 'The "No fixed site" placeholder never changes.' using errcode = 'MLNS1';
  end if;
  return new;
end;
$$;

revoke all on function private.sites_placeholder_guard() from public, anon, authenticated;

create trigger sites_placeholder_guard before update on public.sites
  for each row execute function private.sites_placeholder_guard();
alter table public.sites enable always trigger sites_placeholder_guard;

-- Hidden from every signed-in reader and writer (the definer functions still see it).
alter policy sites_select on public.sites
  using (
    not is_placeholder
    and (
      (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'hr', 'finance', 'ops_manager', 'line_manager'])))
      or (id in (select private.my_assignment_target_ids()))
    )
  );

alter policy sites_update on public.sites
  using (
    not is_placeholder
    and (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager'])))
  )
  with check (
    not is_placeholder
    and (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager'])))
  );

-- ---------------------------------------------------------------------------
-- 3. contract_sites.is_placeholder
-- ---------------------------------------------------------------------------

alter table public.contract_sites
  add column is_placeholder boolean not null default false;

comment on column public.contract_sites.is_placeholder is
  'Freelancer pack FP.2: the link is to the client''s hidden "No fixed site". Copied from the site on insert; hidden by RLS; never removed.';

-- BEFORE INSERT on contract_sites: the flag follows the site, never the insert. Definer so it
-- sees the site whatever the caller may read.
create function private.contract_sites_placeholder_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.is_placeholder := coalesce((
    select s.is_placeholder from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id
  ), false);
  return new;
end;
$$;

revoke all on function private.contract_sites_placeholder_flag() from public, anon, authenticated;

create trigger contract_sites_placeholder_flag before insert or update on public.contract_sites
  for each row execute function private.contract_sites_placeholder_flag();
alter table public.contract_sites enable always trigger contract_sites_placeholder_flag;

-- BEFORE DELETE on contract_sites: a placeholder link stays (a draft's site list is saved whole
-- by update_draft_contract, which runs as the caller and so never sees it).
create function private.contract_sites_keep_placeholder()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.is_placeholder then
    raise exception 'The "No fixed site" placeholder stays on its contract.' using errcode = 'MLNS1';
  end if;
  return old;
end;
$$;

revoke all on function private.contract_sites_keep_placeholder() from public, anon, authenticated;

create trigger contract_sites_keep_placeholder before delete on public.contract_sites
  for each row execute function private.contract_sites_keep_placeholder();
alter table public.contract_sites enable always trigger contract_sites_keep_placeholder;

alter policy contract_sites_select on public.contract_sites
  using (
    not is_placeholder
    and (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])))
  );

alter policy contract_sites_delete on public.contract_sites
  using (
    not is_placeholder
    and (organisation_id in (select private.role_org_ids(array['owner', 'admin', 'ops_manager'])))
  );

-- ---------------------------------------------------------------------------
-- 4. A placeholder takes no posts, people or clock-ins
-- ---------------------------------------------------------------------------

-- BEFORE INSERT/UPDATE OF site_id: refuses a row at a placeholder. Definer so the check sees the
-- site whatever the caller may read.
create function private.refuse_placeholder_site()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.site_id is not null and exists (
    select 1 from public.sites s
    where s.organisation_id = new.organisation_id and s.id = new.site_id and s.is_placeholder
  ) then
    raise exception 'There''s no fixed site here, so it takes no posts, people or clock-ins.'
      using errcode = 'MLNS2';
  end if;
  return new;
end;
$$;

revoke all on function private.refuse_placeholder_site() from public, anon, authenticated;

create trigger headcount_requirements_refuse_placeholder before insert or update of site_id
  on public.headcount_requirements for each row execute function private.refuse_placeholder_site();
create trigger posts_refuse_placeholder before insert or update of site_id
  on public.posts for each row execute function private.refuse_placeholder_site();
create trigger roster_requirements_refuse_placeholder before insert or update of site_id
  on public.roster_requirements for each row execute function private.refuse_placeholder_site();
create trigger shifts_refuse_placeholder before insert or update of site_id
  on public.shifts for each row execute function private.refuse_placeholder_site();
create trigger site_checkpoints_refuse_placeholder before insert or update of site_id
  on public.site_checkpoints for each row execute function private.refuse_placeholder_site();
create trigger worker_assignments_refuse_placeholder before insert or update of site_id
  on public.worker_assignments for each row execute function private.refuse_placeholder_site();
create trigger punches_refuse_placeholder before insert or update of site_id
  on public.punches for each row execute function private.refuse_placeholder_site();
create trigger crew_punch_batches_refuse_placeholder before insert or update of site_id
  on public.crew_punch_batches for each row execute function private.refuse_placeholder_site();

alter table public.headcount_requirements enable always trigger headcount_requirements_refuse_placeholder;
alter table public.posts enable always trigger posts_refuse_placeholder;
alter table public.roster_requirements enable always trigger roster_requirements_refuse_placeholder;
alter table public.shifts enable always trigger shifts_refuse_placeholder;
alter table public.site_checkpoints enable always trigger site_checkpoints_refuse_placeholder;
alter table public.worker_assignments enable always trigger worker_assignments_refuse_placeholder;
alter table public.punches enable always trigger punches_refuse_placeholder;
alter table public.crew_punch_batches enable always trigger crew_punch_batches_refuse_placeholder;

-- ---------------------------------------------------------------------------
-- 5. Making and linking the placeholder
-- ---------------------------------------------------------------------------

-- Whether the company invoices services rather than running staff at sites.
create function private.org_is_services(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select o.business_type = 'services' from public.organisations o where o.id = p_organisation_id
  ), false)
$$;

revoke all on function private.org_is_services(uuid) from public, anon, authenticated;

-- The client's "No fixed site", made if it isn't there. Nobody signed in calls it; the callers
-- have checked the company and the client. The sites row audit trigger logs a new one.
create function private.placeholder_site_for(p_organisation_id uuid, p_client_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_site uuid;
begin
  insert into public.sites (organisation_id, client_id, kind, name, is_placeholder)
  values (p_organisation_id, p_client_id, 'client', 'No fixed site', true)
  on conflict (organisation_id, client_id) where is_placeholder do nothing;
  select s.id into v_site
  from public.sites s
  where s.organisation_id = p_organisation_id and s.client_id = p_client_id and s.is_placeholder;
  return v_site;
end;
$$;

revoke all on function private.placeholder_site_for(uuid, uuid) from public, anon, authenticated;

-- Links the contract's client's placeholder to the contract (once) and returns its id. A draft
-- takes it directly; a live contract through the transaction-local flag 2.8's add_contract_site
-- uses (private.contract_sites_guard); an ended contract can't gain a site (MLJB4). Nobody
-- signed in calls it.
create function private.link_placeholder_site(p_organisation_id uuid, p_contract_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_site uuid;
begin
  select c.* into v_contract
  from public.contracts c
  where c.organisation_id = p_organisation_id and c.id = p_contract_id;
  if not found then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;
  v_site := private.placeholder_site_for(p_organisation_id, v_contract.client_id);
  if exists (
    select 1 from public.contract_sites cs
    where cs.organisation_id = p_organisation_id and cs.contract_id = p_contract_id
      and cs.site_id = v_site
  ) then
    return v_site;
  end if;
  if v_contract.status not in ('draft', 'active') then
    raise exception 'Choose one of this contract''s sites.' using errcode = 'MLJB4';
  end if;
  if v_contract.status = 'active' then
    perform set_config('metalira.contract_site_adding', p_contract_id::text, true);
  end if;
  insert into public.contract_sites (organisation_id, contract_id, site_id)
  values (p_organisation_id, p_contract_id, v_site)
  on conflict (contract_id, site_id) do nothing;
  if v_contract.status = 'active' then
    perform set_config('metalira.contract_site_adding', '', true);
  end if;
  return v_site;
end;
$$;

revoke all on function private.link_placeholder_site(uuid, uuid) from public, anon, authenticated;

-- AFTER INSERT on contracts: a services company's new contract carries its client's placeholder.
create function private.contracts_link_placeholder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.org_is_services(new.organisation_id) then
    perform private.link_placeholder_site(new.organisation_id, new.id);
  end if;
  return null;
end;
$$;

revoke all on function private.contracts_link_placeholder() from public, anon, authenticated;

create trigger contracts_link_placeholder after insert on public.contracts
  for each row execute function private.contracts_link_placeholder();

-- Existing services companies: every draft and live contract gets its client's placeholder.
do $$
declare
  v_row record;
begin
  for v_row in
    select c.organisation_id, c.id
    from public.contracts c
    join public.organisations o on o.id = c.organisation_id
    where o.business_type = 'services' and c.status in ('draft', 'active')
    order by c.organisation_id, c.created_at, c.id
  loop
    perform private.link_placeholder_site(v_row.organisation_id, v_row.id);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. activate_contract (its latest definition, slice 2.6) and record_job (slice 6.1)
-- ---------------------------------------------------------------------------

-- Unchanged from slice 2.6 except: a services company's contract is linked to its client's
-- placeholder before the checklist; the placeholder counts as a site for a services company and
-- is skipped by the archived-site and geofence checks.
create or replace function private.activate_contract(
  p_organisation_id uuid,
  p_contract_id uuid,
  p_go_live_date date default null,
  p_send_welcome boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_client_status text;
  v_today date;
  v_go_live date;
  v_failures jsonb := '[]'::jsonb;
  v_list text;
  v_has_card boolean;
  v_version record;
  v_posts integer;
  v_requirements integer;
  v_services boolean;
begin
  if auth.uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t activate contracts.' using errcode = '42501';
  end if;

  select * into v_contract
  from public.contracts c
  where c.id = p_contract_id and c.organisation_id = p_organisation_id
  for update;
  if not found then
    raise exception 'That contract wasn''t found.' using errcode = 'P0002';
  end if;

  if v_contract.status = 'active' then
    return private.contract_activation_summary(p_contract_id, false, false);
  end if;
  if v_contract.status <> 'draft' then
    raise exception 'This contract has ended and can''t be activated.'
      using errcode = 'MLCT1', detail = jsonb_build_array(jsonb_build_object(
        'code', 'MLCT1', 'message', 'This contract has ended and can''t be activated.'
      ))::text;
  end if;

  -- Freelancer pack FP.2: a services company's contract carries its client's hidden "No fixed
  -- site" (made and linked here if it isn't yet, while the contract is still a draft).
  v_services := private.org_is_services(p_organisation_id);
  if v_services then
    perform private.link_placeholder_site(p_organisation_id, p_contract_id);
  end if;

  v_today := private.org_today(p_organisation_id);
  v_go_live := coalesce(p_go_live_date, greatest(v_contract.start_date, v_today));

  -- MLCT7: the go-live date sits inside the contract's dates and isn't in the past.
  if v_go_live < v_contract.start_date then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT7',
      'message', 'The go-live date is before the contract starts.');
  end if;
  if v_go_live < v_today then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT7',
      'message', 'The go-live date is in the past.');
  end if;
  if v_contract.end_date is not null and v_contract.end_date < v_go_live then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT7',
      'message', 'The contract ends before the go-live date.');
  end if;

  -- MLCT2: someone to send invoices to.
  if not exists (
    select 1 from public.client_contacts k
    where k.organisation_id = p_organisation_id
      and k.client_id = v_contract.client_id
      and k.role = 'billing'
      and k.status = 'active'
      and k.email is not null
  ) then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT2',
      'message', 'The client has no billing contact. Add one with an email address.');
  end if;

  -- MLCT8: the client and every site are in use.
  select c.status into v_client_status
  from public.clients c
  where c.id = v_contract.client_id and c.organisation_id = p_organisation_id;
  if v_client_status = 'archived' then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT8',
      'message', 'The client is archived. Restore it first.');
  end if;
  select string_agg(s.name, ', ' order by s.name) into v_list
  from public.contract_sites cs
  join public.sites s on s.id = cs.site_id and s.organisation_id = cs.organisation_id
  where cs.contract_id = p_contract_id and s.status = 'archived' and not s.is_placeholder;
  if v_list is not null then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT8',
      'message', 'Archived sites: ' || v_list || '. Restore them or take them off the contract.');
  end if;

  -- MLCT3: sites, each with a geofence. A services company's "No fixed site" counts as a site
  -- and needs no geofence; any other company needs a real site.
  if not exists (
    select 1 from public.contract_sites cs
    where cs.contract_id = p_contract_id and (v_services or not cs.is_placeholder)
  ) then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT3',
      'message', 'The contract has no sites. Add at least one.');
  end if;
  select string_agg(s.name, ', ' order by s.name) into v_list
  from public.contract_sites cs
  join public.sites s on s.id = cs.site_id and s.organisation_id = cs.organisation_id
  where cs.contract_id = p_contract_id and s.geofence is null and not s.is_placeholder;
  if v_list is not null then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT3',
      'message', 'No geofence at ' || v_list || '. Set one on each site.');
  end if;

  -- MLCT4: a rate card in force on the go-live date.
  select exists (
    select 1 from public.rate_cards r
    where r.contract_id = p_contract_id
      and r.effective_from <= v_go_live
      and (r.effective_to is null or r.effective_to >= v_go_live)
  ) into v_has_card;
  if not v_has_card then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT4',
      'message', 'No rate card is in force on ' || to_char(v_go_live, 'FMDD Mon YYYY') || '.');
  else
    -- MLCT5: every headcount row has a matching rate line on every rate card version from the
    -- go-live date to the end (a change scheduled while the contract was a draft too: nothing
    -- re-checks it once the posts exist). Keys are written as the app writes them
    -- (formatRateKey: "Guard · Night (shift)", "Guard (shift)" for the standard band).
    -- (Skipped when the go-live date is outside the contract's dates: MLCT7 says so already.)
    for v_version in
      select greatest(r.effective_from, v_go_live) as on_date
      from public.rate_cards r
      where r.contract_id = p_contract_id
        and (r.effective_to is null or r.effective_to >= v_go_live)
        and (v_contract.end_date is null or r.effective_from <= v_contract.end_date)
        and v_go_live >= v_contract.start_date
        and (v_contract.end_date is null or v_go_live <= v_contract.end_date)
      order by r.effective_from
    loop
      select string_agg(k.label, ', ' order by k.first_seen)
      into v_list
      from (
        select u.role || case when private.rate_key_part(u.band) = 'standard' then '' else ' · ' || u.band end
            || ' (' || u.unit || ')' as label,
          min(u.ord) as first_seen
        from private.headcount_unpriced_rows(p_organisation_id, p_contract_id, v_version.on_date)
          with ordinality as u(headcount_requirement_id, role, band, unit, ord)
        group by 1
      ) k;
      if v_list is not null then
        v_failures := v_failures || jsonb_build_object('code', 'MLCT5',
          'message', 'No rate for ' || v_list
            || case when v_version.on_date = v_go_live then ''
               else ' from ' || to_char(v_version.on_date, 'FMDD Mon YYYY') end
            || '. Add it to the rate card.');
      end if;
    end loop;
    -- MLCT9: every line in force carries a service type and WHT rate (the table guarantees it).
    if exists (
      select 1 from public.rate_cards r
      join public.rate_card_lines l on l.rate_card_id = r.id
      where r.contract_id = p_contract_id
        and r.effective_from <= v_go_live
        and (r.effective_to is null or r.effective_to >= v_go_live)
        and (l.service_type is null or l.wht_rate_bps is null)
    ) then
      v_failures := v_failures || jsonb_build_object('code', 'MLCT9',
        'message', 'A rate line has no service type or WHT rate.');
    end if;
  end if;

  -- MLCT6: two headcount rows at one site that would open posts of the same name (compared as
  -- rate keys are: "Gate A · Night" from a Night band, or a post named that on the standard band).
  select string_agg(d.label, ', ' order by d.label) into v_list
  from (
    select min(s.name) || ': ' || min(n.post_name) as label
    from (
      select h.site_id,
        coalesce(h.post_name, h.role)
          || case when private.rate_key_part(h.band) = 'standard' then '' else ' · ' || h.band end
          as post_name
      from public.headcount_requirements h
      where h.contract_id = p_contract_id and h.organisation_id = p_organisation_id
    ) n
    join public.sites s on s.id = n.site_id
    group by n.site_id, private.rate_key_part(n.post_name)
    having count(*) > 1
  ) d;
  if v_list is not null then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT6',
      'message', 'Two headcount rows would open posts with the same name (' || v_list
        || '). Rename one.');
  end if;

  -- MLCT6: a manned-post contract says who it staffs.
  if v_contract.type = 'manned_post' and not exists (
    select 1 from public.headcount_requirements h where h.contract_id = p_contract_id
  ) then
    v_failures := v_failures || jsonb_build_object('code', 'MLCT6',
      'message', 'A manned-post contract needs headcount. Add the posts first.');
  end if;

  if jsonb_array_length(v_failures) > 0 then
    select string_agg(f ->> 'message', ' ') into v_list from jsonb_array_elements(v_failures) f;
    raise exception '%', v_list
      using errcode = v_failures -> 0 ->> 'code', detail = v_failures::text;
  end if;

  update public.contracts c
  set status = 'active',
    go_live_date = v_go_live,
    activated_at = now(),
    activated_by = auth.uid()
  where c.id = p_contract_id;

  -- A fixed-term contract's last rate card version closes with it, so no version is left open
  -- past the end once the contract has ended (and can no longer be written).
  if v_contract.end_date is not null then
    update public.rate_cards r
    set effective_to = v_contract.end_date
    where r.contract_id = p_contract_id and r.effective_to is null;
  end if;

  insert into public.posts (
    organisation_id, contract_id, site_id, headcount_requirement_id, name, role, band, unit,
    opened_on
  )
  select h.organisation_id, h.contract_id, h.site_id, h.id,
    coalesce(h.post_name, h.role)
      || case when private.rate_key_part(h.band) = 'standard' then '' else ' · ' || h.band end,
    h.role, h.band, h.unit, v_go_live
  from public.headcount_requirements h
  where h.contract_id = p_contract_id and h.organisation_id = p_organisation_id
  order by h.created_at, h.id;
  get diagnostics v_posts = row_count;

  insert into public.roster_requirements (
    organisation_id, post_id, contract_id, site_id, effective_from, effective_to,
    days_of_week, start_time, end_time, required_count
  )
  select p.organisation_id, p.id, p.contract_id, p.site_id, v_go_live, v_contract.end_date,
    h.days_of_week, h.start_time, h.end_time, h.required_count
  from public.posts p
  join public.headcount_requirements h on h.id = p.headcount_requirement_id
  where p.contract_id = p_contract_id;
  get diagnostics v_requirements = row_count;

  perform private.log_audit_impl(
    p_organisation_id, 'contract.activated', 'contracts', p_contract_id,
    jsonb_build_object('status', 'draft'),
    jsonb_build_object(
      'status', 'active', 'go_live_date', v_go_live, 'posts', v_posts,
      'requirements', v_requirements, 'send_welcome', coalesce(p_send_welcome, false)
    ),
    null
  );

  return private.contract_activation_summary(p_contract_id, true, p_send_welcome);
end;
$$;

revoke all on function private.activate_contract(uuid, uuid, date, boolean) from public, anon;
grant execute on function private.activate_contract(uuid, uuid, date, boolean) to authenticated;

-- Unchanged from slice 6.1 except: a services company may leave the site out (the job goes on
-- its client's placeholder), and only a services company's job may be at a placeholder (MLJB4).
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
