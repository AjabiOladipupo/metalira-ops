-- Slice L2.8: the no-show nudge (docs/LIRA.md stage 2 decision 34).
--
-- A manager who can see a worker on the live attendance board may send that worker one fixed
-- message about a shift they haven't clocked in for: "You were due at {site} at {time}. Clock in
-- or tell your line manager." It is an inbox item in the worker app (and an email, sent by the
-- server under the inbox caps). Lira offers it as a confirmation card; the person presses Confirm.
--
-- * At most one per shift, enforced here: inbox_items.no_show_assignment_id names the shift
--   assignment, with a unique index. A second nudge for the same assignment is refused (MLNN5),
--   whoever sends it and however.
-- * Who: the worker's own line manager (any manager role named as their line manager, migration
--   20261201300000), as for My team (decision 34 is one of the line managers' decisions). The
--   board's gate runs first (private.attendance_board, as the caller: 42501 for a role that can't
--   see live attendance), then the worker must be one of the caller's reportees
--   (private.my_reportee_ids), else 42501. An owner or HR who isn't the worker's line manager
--   gets no nudge (a question for the owner, docs/LIRA.md "What L2.8 built").
-- * When, decided here from the board itself: the assignment must be on the board now, its
--   week's roster published (the worker was told about the shift), its status `no_show` (the
--   company's no-show minutes have passed with no clock-in), and the shift not yet over.
-- * No free text: the title and body are fixed here; only the site's name and the shift's start
--   time (in the company's time zone) are filled in. A site name the inbox checks refuse (a web
--   address, angle brackets) refuses the nudge (MLNN6).
-- * Audited: the inbox item is inserted as the caller inside this definer function, so its audit
--   row (private.audit_row_change) names the caller; through a Lira card the row's channel is
--   `lira` (the card's arm token).
-- * No new table, so no new isolation entry: the column sits on inbox_items, whose RLS is
--   unchanged (the worker, owner, admin and hr read items).

alter table public.inbox_items
  add column no_show_assignment_id uuid,
  add constraint inbox_items_no_show_assignment_fkey
    foreign key (organisation_id, no_show_assignment_id)
    references public.shift_assignments (organisation_id, id);

create unique index inbox_items_no_show_assignment_key
  on public.inbox_items (no_show_assignment_id)
  where no_show_assignment_id is not null;

comment on column public.inbox_items.no_show_assignment_id is
  'Slice L2.8 (decision 34): the shift assignment a no-show nudge is about. Unique: at most one nudge per shift.';

-- The inbox guard (slices 3.1, 3.3, 5.5) again, with no_show_assignment_id among the fields that
-- never change.
create or replace function private.inbox_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Inbox items are never deleted.' using errcode = 'MLIB1';
  end if;
  if (
    new.id, new.organisation_id, new.worker_id, new.kind, new.title, new.body, new.link_path,
    new.created_at, new.roster_publication_id, new.payslip_id, new.no_show_assignment_id
  ) is distinct from (
    old.id, old.organisation_id, old.worker_id, old.kind, old.title, old.body, old.link_path,
    old.created_at, old.roster_publication_id, old.payslip_id, old.no_show_assignment_id
  ) then
    raise exception 'An inbox item never changes.' using errcode = 'MLIB1';
  end if;
  if old.read_at is not null then
    new.read_at := old.read_at;
  elsif new.read_at is not null then
    new.read_at := now();
  end if;
  if old.emailed_at is not null and new.emailed_at is distinct from old.emailed_at then
    raise exception 'An inbox item is emailed once.' using errcode = 'MLIB1';
  end if;
  if old.emailed_at is null and new.emailed_at is not null then
    new.emailed_at := now();
  end if;
  return new;
end;
$$;

-- BEFORE INSERT: a nudge goes to the worker on that assignment, whoever inserts it (the secret
-- key included).
create function private.inbox_items_no_show_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
begin
  if new.no_show_assignment_id is null then
    return new;
  end if;
  select sa.worker_id into v_worker
  from public.shift_assignments sa
  where sa.organisation_id = new.organisation_id and sa.id = new.no_show_assignment_id;
  if v_worker is null or v_worker <> new.worker_id then
    raise exception 'That nudge doesn''t match its shift.' using errcode = 'MLNN1';
  end if;
  return new;
end;
$$;

revoke all on function private.inbox_items_no_show_check() from public, anon, authenticated;

create trigger inbox_items_no_show_check before insert on public.inbox_items
  for each row execute function private.inbox_items_no_show_check();
alter table public.inbox_items enable always trigger inbox_items_no_show_check;

-- The nudge itself. Returns the item and the fixed text, for the server's email.
create function private.no_show_nudge(p_organisation_id uuid, p_assignment_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_title text := 'You haven''t clocked in';
  v_body text;
  v_item uuid;
begin
  if private.session_uid() is null or p_organisation_id is null or p_assignment_id is null then
    raise exception 'Your role can''t nudge this worker.' using errcode = '42501';
  end if;
  -- The board decides who sees whom (42501 for anyone else) and works the status out now.
  select b.* into v_row
  from private.attendance_board(p_organisation_id) b
  where b.assignment_id = p_assignment_id;
  if not found then
    raise exception 'That shift isn''t on your live attendance board now.' using errcode = 'MLNN2';
  end if;
  if not exists (select 1 from private.my_reportee_ids() r (id) where r.id = v_row.worker_id) then
    raise exception 'Only the worker''s line manager can nudge them.' using errcode = '42501';
  end if;
  if not v_row.published then
    raise exception 'That week''s roster isn''t published, so the worker wasn''t told about this shift.'
      using errcode = 'MLNN3';
  end if;
  if v_row.status <> 'no_show' then
    raise exception 'That worker isn''t a no-show on this shift now.' using errcode = 'MLNN4';
  end if;
  if v_row.board_at >= v_row.ends_at then
    raise exception 'That shift is over, so there''s nothing to clock in for.' using errcode = 'MLNN4';
  end if;

  v_body := format(
    'You were due at %s at %s. Clock in or tell your line manager.',
    v_row.site_name,
    to_char(v_row.starts_at at time zone v_row.time_zone, 'HH24:MI')
  );
  begin
    insert into public.inbox_items (
      organisation_id, worker_id, kind, title, body, link_path, no_show_assignment_id
    )
    values (
      p_organisation_id, v_row.worker_id, 'no_show_nudge', v_title, v_body, '/m',
      p_assignment_id
    )
    returning id into v_item;
  exception
    when unique_violation then
      raise exception 'That worker was already nudged about this shift.' using errcode = 'MLNN5';
    when check_violation then
      raise exception 'That site''s name can''t go in a message. Call the worker instead.'
        using errcode = 'MLNN6';
  end;

  return jsonb_build_object(
    'item_id', v_item,
    'worker_id', v_row.worker_id,
    'title', v_title,
    'body', v_body
  );
end;
$$;

comment on function private.no_show_nudge(uuid, uuid) is
  'Slice L2.8 (decision 34): one fixed inbox message to a no-show on a published shift that has not ended, from the worker''s own line manager. At most one per assignment.';

revoke all on function private.no_show_nudge(uuid, uuid) from public, anon;
grant execute on function private.no_show_nudge(uuid, uuid) to authenticated;

create function public.no_show_nudge(p_organisation_id uuid, p_assignment_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.no_show_nudge(p_organisation_id, p_assignment_id)
$$;

revoke all on function public.no_show_nudge(uuid, uuid) from public, anon;
grant execute on function public.no_show_nudge(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- discard_invoice_draft, with the draft's hash checked under the row lock (L2.8 review).
-- ---------------------------------------------------------------------------
-- Lira's discard card (decision 21) and the screen both pass the hash of the draft the person
-- saw. It is compared after FOR UPDATE, as post_invoice does (MLIN9), so a draft refreshed
-- between the server's read and the discard is never discarded. The latest definition
-- (migration 20261127130000) otherwise unchanged; the three-argument versions are dropped.

drop function public.discard_invoice_draft(uuid, uuid, text);
drop function private.discard_invoice_draft(uuid, uuid, text);

create function private.discard_invoice_draft(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_reason text,
  p_expected_sha text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_inv public.invoices%rowtype;
  v_reason text;
begin
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance', 'ops_manager']) then
    raise exception 'Only an owner, Finance or an operations manager discards draft invoices.'
      using errcode = '42501';
  end if;
  v_reason := private.invoice_text(p_reason, 3, 500,
    'Say why in plain text, 3 to 500 characters, without web addresses.');
  if p_expected_sha is null or p_expected_sha !~ '^[0-9a-f]{64}$' then
    raise exception 'Reload the draft and try again.' using errcode = '22023';
  end if;
  select i.* into v_inv from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'draft' then
    raise exception 'Only a draft is discarded. A posted invoice is credited.' using errcode = 'MLINF';
  end if;
  if v_inv.inputs_sha256 is distinct from p_expected_sha then
    raise exception 'Something changed since this draft was made: refresh it.' using errcode = 'MLIN9';
  end if;
  perform set_config('metalira.invoice_write', 'on', true);
  update public.invoices i
  set lifecycle = 'discarded', discarded_by = v_uid, discarded_at = now(), discard_reason = v_reason
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  update public.invoice_line_sources s
  set stands = false
  where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id and s.stands;
  perform set_config('metalira.invoice_write', '', true);
  perform private.log_audit_impl(
    p_organisation_id, 'invoice.draft_discarded', 'invoices', p_invoice_id,
    jsonb_build_object('lifecycle', 'draft', 'total_kobo', v_inv.total_kobo::text),
    jsonb_build_object('lifecycle', 'discarded'),
    v_reason
  );
  return jsonb_build_object('invoice_id', p_invoice_id);
end;
$$;

revoke all on function private.discard_invoice_draft(uuid, uuid, text, text) from public, anon;
grant execute on function private.discard_invoice_draft(uuid, uuid, text, text) to authenticated;

create function public.discard_invoice_draft(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_reason text,
  p_expected_sha text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$ select private.discard_invoice_draft(p_organisation_id, p_invoice_id, p_reason, p_expected_sha) $$;

revoke all on function public.discard_invoice_draft(uuid, uuid, text, text) from public, anon;
grant execute on function public.discard_invoice_draft(uuid, uuid, text, text) to authenticated;
