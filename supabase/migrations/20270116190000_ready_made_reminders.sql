-- Slice 4.5: ready-made reminders (docs/PHASE_12_WAVE_4.md). Six switches, all off:
--   rota_unpublished      next week's rota isn't published            (managers)
--   hours_before_payday   hours still need approval before pay day    (managers)
--   leave_waiting         leave has waited over 2 days                (managers)
--   contract_ending       a client contract ends in 30 days           (managers)
--   pay_details_missing   no pay rate or bank details before payroll  (managers)
--   document_expiring     a person's own document expires soon        (that person)
--
-- 1. organisations.reminders_on: the switched-on reminders. Written only by set_reminder (owner,
--    super admin, admin with Settings shown; never Lira), audited by organisations_audit.
-- 2. reminder_rota_places: the places whose rota for next week isn't published, from Thursday on.
--    One private definer decides whose places these are, for Home and the morning email.
--    A company whose owner has closed it gets none of the new reminders (reminders_paused).
-- 3. reminder_digest_counts: the morning email's counts for one manager (secret key only), with
--    the same scoping as daily_digest_facts. The server asks only for keys the company has on and
--    the person's screens open.
-- 4. document_expiry_reminders and send_document_expiry_reminders (daily job): one inbox message
--    per paper, to its own person. The message names no paper. Of managers, only owners, super
--    admins and HR read the message and its history (an admin can't open restricted papers).
--
-- Refusals: MLRN0 through Lira; MLRN1 an unknown reminder; MLRN2 the reminder history is kept.

-- ---------------------------------------------------------------------------------------------
-- 1. The switches
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column reminders_on text[] not null default '{}'
    constraint organisations_reminders_on_values check (
      reminders_on <@ array['rota_unpublished', 'hours_before_payday', 'leave_waiting',
        'contract_ending', 'pay_details_missing', 'document_expiring']
    );

comment on column public.organisations.reminders_on is
  'Slice 4.5: the ready-made reminders this company switched on. Empty by default. Written only by set_reminder.';

create function private.set_reminder(p_organisation_id uuid, p_kind text, p_on boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now text[];
  v_next text[];
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Reminders are switched on or off on screen, not through Lira.'
      using errcode = 'MLRN0';
  end if;
  if p_organisation_id is null or p_organisation_id not in (
    select private.role_org_ids(array['owner', 'super_admin', 'admin'])
  ) then
    raise exception 'Only an owner or an admin switches reminders.' using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_kind is null or p_on is null or p_kind <> all (array['rota_unpublished',
    'hours_before_payday', 'leave_waiting', 'contract_ending', 'pay_details_missing',
    'document_expiring']) then
    raise exception 'That reminder wasn''t found.' using errcode = 'MLRN1';
  end if;
  select o.reminders_on into v_now
  from public.organisations o where o.id = p_organisation_id for no key update;
  if (p_kind = any (v_now)) = p_on then
    return false;
  end if;
  v_next := case when p_on then array_append(v_now, p_kind) else array_remove(v_now, p_kind) end;
  update public.organisations set reminders_on = v_next where id = p_organisation_id;
  return true;
end;
$$;

create function public.set_reminder(p_organisation_id uuid, p_kind text, p_on boolean)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$ select private.set_reminder(p_organisation_id, p_kind, p_on) $$;

revoke all on function private.set_reminder(uuid, text, boolean),
  public.set_reminder(uuid, text, boolean) from public, anon;
grant execute on function private.set_reminder(uuid, text, boolean),
  public.set_reminder(uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Next week's rota
-- ---------------------------------------------------------------------------------------------

-- An owner has closed the company's account (9.2): its new reminders stop.
create function private.company_closing(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.company_closures c
    where c.organisation_id = p_organisation_id and c.cancelled_at is null
  )
$$;
revoke all on function private.company_closing(uuid) from public, anon, authenticated;

create function private.reminders_paused(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_organisation_id in (select private.user_org_ids())
    and private.company_closing(p_organisation_id)
$$;

create function public.reminders_paused(p_organisation_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$ select private.reminders_paused(p_organisation_id) $$;

revoke all on function private.reminders_paused(uuid), public.reminders_paused(uuid)
  from public, anon;
grant execute on function private.reminders_paused(uuid), public.reminders_paused(uuid)
  to authenticated;

-- From Thursday: a place in use (a shift in the last four weeks or next week) with no publication
-- of next week. Client sites are left out while Clients and billing is off. The one place that
-- decides whose places these are, for Home and the morning email: owners, super admins, admins and
-- operations managers every place, HR offices only, everyone else none. Row-level security lets HR
-- read office publications only through this, so publications are read here, as definer.
create function private.reminder_rota_places(
  p_organisation_id uuid,
  p_user_id uuid,
  p_today date
)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  with d as (
    select date_trunc('week', p_today)::date + 7 as next_week
  ),
  who as (
    select
      coalesce(bool_or(m.packs::text[] && array['owner', 'super_admin', 'admin', 'ops_manager']),
        false) as every_place,
      coalesce(bool_or(m.packs::text[] && array['hr']), false) as offices
    from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id
  )
  select s.id, s.name
  from d
  cross join who
  join public.organisations o on o.id = p_organisation_id and o.shifts_enabled
  join public.sites s on s.organisation_id = o.id
  where extract(isodow from p_today) >= 4
    and (who.every_place or (who.offices and s.kind = 'office'))
    and not s.is_placeholder
    and (o.billing_enabled or s.kind = 'office')
    and exists (
      select 1 from public.shifts h
      where h.organisation_id = o.id and h.site_id = s.id
        and h.shift_date between p_today - 28 and d.next_week + 6
    )
    and not exists (
      select 1 from public.roster_publications p
      where p.organisation_id = o.id and p.site_id = s.id and p.week_start = d.next_week
    )
  order by lower(s.name), s.id
$$;
revoke all on function private.reminder_rota_places(uuid, uuid, date)
  from public, anon, authenticated, service_role;

-- The signed-in person's own list. One document, so the Data API's row cap never cuts it.
create function private.my_reminder_rota_places(p_organisation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'count', count(*),
    'names', coalesce(to_jsonb((array_agg(p.name))[1:3]), '[]'::jsonb)
  )
  from private.reminder_rota_places(
    p_organisation_id, private.session_uid(), private.org_today(p_organisation_id)
  ) p
  where p_organisation_id in (select private.user_org_ids())
    and p_organisation_id not in (select private.hidden_area_org_ids(array['roster']))
$$;

create function public.reminder_rota_places(p_organisation_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.my_reminder_rota_places(p_organisation_id) $$;

revoke all on function private.my_reminder_rota_places(uuid), public.reminder_rota_places(uuid)
  from public, anon;
grant execute on function private.my_reminder_rota_places(uuid), public.reminder_rota_places(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. The morning email's counts
-- ---------------------------------------------------------------------------------------------

create function private.reminder_digest_counts(
  p_organisation_id uuid,
  p_user_id uuid,
  p_keys text[],
  p_decides_all boolean,
  p_hours_from date,
  p_hours_to date,
  p_pay_start date,
  p_pay_end date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_m public.memberships%rowtype;
  v_o public.organisations%rowtype;
  v_today date;
  v_key_worker uuid;
  v_keys text[] := coalesce(p_keys, '{}'::text[]);
  v_out jsonb := '{}'::jsonb;
  v_n integer;
  v_n2 integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sends the morning email.' using errcode = '42501';
  end if;
  select m.* into v_m
  from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = p_user_id
    and m.packs && private.manager_packs()
  limit 1;
  if v_m.id is null or private.company_hold(p_organisation_id) is not null
    or private.company_closing(p_organisation_id) then
    return '{}'::jsonb;
  end if;
  select o.* into v_o from public.organisations o where o.id = p_organisation_id;
  v_today := private.org_today(p_organisation_id);
  v_key_worker := case when private.membership_clock_linked(v_m.id) then null else v_m.worker_id end;

  if 'rota_unpublished' = any (v_keys) and 'rota_unpublished' = any (v_o.reminders_on) then
    select count(*)::integer into v_n
    from private.reminder_rota_places(p_organisation_id, p_user_id, v_today);
    v_out := v_out || jsonb_build_object('rota_unpublished', v_n);
  end if;

  if 'hours_before_payday' = any (v_keys) and 'hours_before_payday' = any (v_o.reminders_on)
    and p_hours_from is not null and p_hours_to is not null then
    select count(*)::integer into v_n
    from public.timesheet_lines l
    where l.organisation_id = p_organisation_id
      and l.status in ('pending', 'disputed')
      and l.work_date between p_hours_from and p_hours_to
      and case when coalesce(p_decides_all, false)
        then v_m.worker_id is null or l.worker_id <> v_m.worker_id
        else l.worker_id in (
          select w.id from public.workers w
          where w.organisation_id = p_organisation_id
            and (w.line_manager_membership_id = v_m.id
              or (v_key_worker is not null and w.line_manager_worker_id = v_key_worker))
        )
      end;
    v_out := v_out || jsonb_build_object('hours_before_payday', v_n);
  end if;

  -- The same requests as daily_digest_facts' leave row, asked more than 2 days ago.
  if 'leave_waiting' = any (v_keys) and 'leave_waiting' = any (v_o.reminders_on) then
    select count(*)::integer into v_n
    from public.leave_requests r
    where r.organisation_id = p_organisation_id
      and r.created_at < now() - interval '2 days'
      and (v_m.worker_id is null or r.worker_id <> v_m.worker_id)
      and (
        (r.status = 'pending_line_manager'
          and case
            when private.leave_has_line_manager(p_organisation_id, r.worker_id)
              then exists (
                select 1 from public.workers w
                where w.organisation_id = p_organisation_id and w.id = r.worker_id
                  and (w.line_manager_membership_id = v_m.id
                    or (v_key_worker is not null and w.line_manager_worker_id = v_key_worker))
              )
            else v_m.packs::text[] && array['owner', 'admin', 'ops_manager']
          end)
        or (r.status = 'pending_hr' and v_m.packs::text[] && array['owner', 'admin', 'hr'])
      );
    v_out := v_out || jsonb_build_object('leave_waiting', v_n);
  end if;

  if 'contract_ending' = any (v_keys) and 'contract_ending' = any (v_o.reminders_on)
    and v_o.billing_enabled then
    select count(*)::integer into v_n
    from public.contracts c
    where c.organisation_id = p_organisation_id
      and c.status = 'active'
      and c.end_date between v_today and v_today + 30;
    v_out := v_out || jsonb_build_object('contract_ending', v_n);
  end if;

  -- The people in the coming run (as payroll readiness reads them): employed in the period and
  -- not left out of pay.
  if 'pay_details_missing' = any (v_keys) and 'pay_details_missing' = any (v_o.reminders_on)
    and p_pay_start is not null and p_pay_end is not null then
    select
      (count(*) filter (where not exists (
        select 1 from public.pay_rates r
        where r.organisation_id = w.organisation_id and r.worker_id = w.id)))::integer,
      (count(*) filter (where w.bank_account_last4 is null))::integer
    into v_n, v_n2
    from public.workers w
    where w.organisation_id = p_organisation_id
      and w.start_date <= p_pay_end
      and (w.end_date is null or w.end_date >= p_pay_start)
      and not private.pay_excluded(p_organisation_id, w.id, p_pay_start);
    v_out := v_out || jsonb_build_object('pay_no_rate', v_n, 'pay_no_bank', v_n2);
  end if;

  return v_out;
end;
$$;

create function public.reminder_digest_counts(
  p_organisation_id uuid,
  p_user_id uuid,
  p_keys text[],
  p_decides_all boolean,
  p_hours_from date default null,
  p_hours_to date default null,
  p_pay_start date default null,
  p_pay_end date default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.reminder_digest_counts(p_organisation_id, p_user_id, p_keys, p_decides_all,
    p_hours_from, p_hours_to, p_pay_start, p_pay_end)
$$;

revoke all on function
  private.reminder_digest_counts(uuid, uuid, text[], boolean, date, date, date, date),
  public.reminder_digest_counts(uuid, uuid, text[], boolean, date, date, date, date)
  from public, anon, authenticated;
grant execute on function
  private.reminder_digest_counts(uuid, uuid, text[], boolean, date, date, date, date),
  public.reminder_digest_counts(uuid, uuid, text[], boolean, date, date, date, date)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. A person's own paper
-- ---------------------------------------------------------------------------------------------

create table public.document_expiry_reminders (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  document_id uuid not null,
  inbox_item_id uuid not null references public.inbox_items (id),
  created_at timestamptz not null default now(),
  constraint document_expiry_reminders_organisation_id_id_key unique (organisation_id, id),
  constraint document_expiry_reminders_once unique (document_id),
  constraint document_expiry_reminders_document_fkey foreign key (organisation_id, document_id)
    references public.worker_documents (organisation_id, id)
);
create index document_expiry_reminders_item_idx on public.document_expiry_reminders (inbox_item_id);

comment on table public.document_expiry_reminders is
  'Slice 4.5: the one reminder sent to a person about a paper of theirs that expires soon. Insert-only, written by send_document_expiry_reminders.';

create function private.document_expiry_reminders_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Reminders are never edited or deleted.' using errcode = 'MLRN2';
end;
$$;
revoke all on function private.document_expiry_reminders_guard() from public, anon, authenticated;

create trigger document_expiry_reminders_guard before update or delete
  on public.document_expiry_reminders
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.document_expiry_reminders_guard();
create trigger document_expiry_reminders_no_truncate before truncate
  on public.document_expiry_reminders
  for each statement execute function private.append_only_no_truncate();
create trigger document_expiry_reminders_section_new before insert
  on public.document_expiry_reminders
  for each row execute function private.section_new_row_guard('documents');
create trigger document_expiry_reminders_audit after insert on public.document_expiry_reminders
  for each row execute function private.audit_row_change();

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('document_expiry_reminders', '{people}', '{people}', null, false);
insert into private.section_tables (table_name, sections)
values ('document_expiry_reminders', array['documents']);
create trigger document_expiry_reminders_area_ins after insert on public.document_expiry_reminders
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger document_expiry_reminders_area_upd after update on public.document_expiry_reminders
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger document_expiry_reminders_area_del after delete on public.document_expiry_reminders
  referencing old table as old_rows
  for each statement when (not private.deleting_company()) execute function private.area_write_guard();

alter table public.document_expiry_reminders
  enable always trigger document_expiry_reminders_guard;
alter table public.document_expiry_reminders
  enable always trigger document_expiry_reminders_no_truncate;
alter table public.document_expiry_reminders
  enable always trigger document_expiry_reminders_section_new;
alter table public.document_expiry_reminders
  enable always trigger document_expiry_reminders_area_ins;
alter table public.document_expiry_reminders
  enable always trigger document_expiry_reminders_area_upd;
alter table public.document_expiry_reminders
  enable always trigger document_expiry_reminders_area_del;

alter table public.document_expiry_reminders enable row level security;
revoke all on table public.document_expiry_reminders from anon, authenticated, service_role;
grant select on table public.document_expiry_reminders to authenticated, service_role;

create policy document_expiry_reminders_area on public.document_expiry_reminders
  as restrictive for select to authenticated
  using (organisation_id not in (select private.hidden_area_org_ids(array['people'])));
create policy document_expiry_reminders_section on public.document_expiry_reminders
  as restrictive for select to authenticated
  using (organisation_id not in (select private.section_off_org_ids(array['documents'])));
-- A row names a paper, which may be a restricted one: owners, super admins and HR only.
create policy document_expiry_reminders_select on public.document_expiry_reminders
  for select to authenticated
  using (organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr'])));
create policy audit_log_document_expiry_reminders on public.audit_log
  as restrictive for select to authenticated
  using (
    entity <> 'document_expiry_reminders'
    or organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
  );

-- The message itself, and its history: the person, owners, super admins and HR. An admin who is
-- neither can't open restricted papers, so learns of no paper's expiry from them.
create policy inbox_items_document_expiring on public.inbox_items
  as restrictive for select to authenticated
  using (
    kind <> 'document_expiring'
    or worker_id in (select private.my_worker_ids())
    or organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
  );
create policy audit_log_document_expiring on public.audit_log
  as restrictive for select to authenticated
  using (
    entity <> 'inbox_items'
    or coalesce(after ->> 'kind', before ->> 'kind', '') <> 'document_expiring'
    or organisation_id in (select private.role_org_ids(array['owner', 'super_admin', 'hr']))
  );

insert into private.audit_rules (scope, name, areas, admin_reads, kind, background)
values ('part', 'document_expiry_reminders', '{people}', false, 'people', true);

-- The daily job. A paper in date that expires within its type's warning days, of an active person,
-- that the person may open (never one for HR only), with no newer copy of the type on file or
-- waiting to be checked. Once each.
create function private.send_document_expiry_reminders(p_limit integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  d record;
  v_item uuid;
  v_out jsonb := '[]'::jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server sends document reminders.' using errcode = '42501';
  end if;
  -- One run at a time, so no paper is reminded twice.
  perform pg_advisory_xact_lock(hashtextextended('document_expiry_reminders', 0));
  for d in
    select w.organisation_id, w.id as worker_id, x.id as document_id
    from public.organisations o
    join public.worker_documents x on x.organisation_id = o.id
      and x.status = 'active' and x.expires_on is not null
    join public.document_types t on t.organisation_id = o.id and t.id = x.document_type_id
      and t.status = 'active' and not t.hr_only
    join public.workers w on w.organisation_id = o.id and w.id = x.worker_id and w.status = 'active'
    where 'document_expiring' = any (o.reminders_on)
      and x.expires_on >= private.org_today(o.id)
      and x.expires_on - t.warn_days <= private.org_today(o.id)
      and not private.section_off(o.id, 'documents')
      and private.company_hold(o.id) is null
      and not private.company_closing(o.id)
      and not exists (
        select 1 from public.worker_documents n
        where n.organisation_id = o.id and n.worker_id = x.worker_id
          and n.document_type_id = x.document_type_id and n.id <> x.id
          and (n.status = 'waiting'
            or (n.status = 'active' and (n.expires_on is null or n.expires_on > x.expires_on)))
      )
      and not exists (
        select 1 from public.document_expiry_reminders r where r.document_id = x.id
      )
    order by x.expires_on, x.id
    limit least(greatest(coalesce(p_limit, 0), 0), 500)
  loop
    insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
    values (d.organisation_id, d.worker_id, 'document_expiring', 'A document of yours expires soon',
      'Open My documents to see which one, then send the new one if your company asks for it.',
      '/m/me/documents')
    returning id into v_item;
    insert into public.document_expiry_reminders (organisation_id, document_id, inbox_item_id)
    values (d.organisation_id, d.document_id, v_item);
    v_out := v_out || jsonb_build_object(
      'organisationId', d.organisation_id, 'workerId', d.worker_id, 'itemId', v_item);
  end loop;
  return v_out;
end;
$$;

create function public.send_document_expiry_reminders(p_limit integer default 200)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.send_document_expiry_reminders(p_limit) $$;

revoke all on function private.send_document_expiry_reminders(integer),
  public.send_document_expiry_reminders(integer) from public, anon, authenticated;
grant execute on function private.send_document_expiry_reminders(integer),
  public.send_document_expiry_reminders(integer) to service_role;
