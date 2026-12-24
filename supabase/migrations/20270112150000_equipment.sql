-- Slice 2.4: the equipment register (docs/PHASE_12_WAVE_2.md "2.4 Equipment register").
--
-- What the company gave each person: a laptop, a radio, a till key, two uniforms. Who has it now, and who
-- had it before. Off for every company until it turns Equipment on (set_staff_part, slice 2.1).
--
-- 1. equipment_kinds: laptop, radio, uniform. One by one, or handed out in numbers. Archived, not deleted.
-- 2. equipment_items: one thing with a tag; or, in numbers, a name with no tag.
-- 3. equipment_values: an optional purchase value for the company's own reference. Its own table, because
--    fewer people read it. Nothing reads it: no cost, margin, invoice or pay.
-- 4. equipment_movements: insert-only. Each line is about one person or one place and says what is true of
--    the item after it. A straight hand-over from one person to another is two lines (back from the first,
--    given to the second) in one step, so no line is about two people.
-- 5. equipment_confirmations: insert-only. "I received this", "This is wrong", or signed on paper.
--
-- ONE HOLDER AT A TIME, FOR ANY WRITER. private.equipment_movements_engine, a trigger, locks the item,
-- reads its last line, refuses a step that doesn't follow from it, numbers the new line and writes the
-- state after it. (item_id, seq) is unique as well. The functions add who may, and that the item is still
-- where the screen said it was.
--
-- Things in numbers count what each person holds, never how many the company has: that is the materials
-- store's (7.2), which this never reads or changes. Each (item, person) is its own chain of lines.
--
-- THE REGISTER NEVER TOUCHES PAY. No function, view or policy outside this file names these tables but the
-- morning email's count (tests/rls/equipment.test.ts scans for it). A lost radio takes nothing from anyone:
-- LW.1's signed set-off agreement stays the only way, by hand, on its own screen.
--
-- Who: owner, super admin, HR, admin and ops manager keep it. A line manager sees and records for their own
-- team. Finance reads. Nobody records anything about their own record, in the trigger too. The person reads
-- their own through my_equipment and answers. Lira reads names, tags and dates, and writes nothing.
--
-- Error codes: MLEQ0 never through Lira; MLEQ1 history is never edited or deleted; MLEQ2 not found or not in
-- use; MLEQ3 the step doesn't follow from where the item is; MLEQ4 it changed since the screen was opened;
-- MLEQ5 the date; MLEQ6 one's own record; MLEQ7 whoever recorded it can't confirm it; MLEQ8 a limit; MLEQ9
-- the tag or name is taken.

set local lock_timeout = '5s';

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

create function private.equipment_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Equipment is handed over on screen, not through Lira.' using errcode = 'MLEQ0';
  end if;
end;
$$;

-- One tidy line of plain text without a web address, or characters nobody can see (two tags that look the
-- same would be two items).
create function private.equipment_text_ok(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text = btrim(p_text) and char_length(p_text) between 1 and p_max
    and p_text !~ '[\x01-\x1f\x7f-\x9f<>]' and p_text !~* '(://|www\.)'
    and p_text !~ '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\U000E0000-\U000E0FFF]'
$$;

-- How a tag or a name is compared: any case, any width, any run of spaces.
create function private.equipment_key(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$ select lower(regexp_replace(normalize(btrim(p_text), NFKC), '\s+', ' ', 'g')) $$;

create function private.equipment_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The equipment history is never edited or deleted. Put a mistake right with a new line.'
    using errcode = 'MLEQ1';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.equipment_kinds (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint equipment_kinds_name_text check (
      private.equipment_text_ok(name, 60) and not private.has_personal_number(name)
    ),
  -- Handed out in numbers (2 shirts), with no tag on each.
  counted boolean not null default false,
  status text not null default 'active'
    constraint equipment_kinds_status_value check (status in ('active', 'archived')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint equipment_kinds_organisation_id_id_key unique (organisation_id, id),
  -- What an item's own copy of `counted` points at.
  constraint equipment_kinds_counted_key unique (organisation_id, id, counted)
);
create unique index equipment_kinds_name_key
  on public.equipment_kinds (organisation_id, private.equipment_key(name)) where status = 'active';
comment on table public.equipment_kinds is
  'Kinds of equipment (slice 2.4). Written by save_equipment_kind and archive_equipment_kind. Archived, never deleted.';

create table public.equipment_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  kind_id uuid not null,
  counted boolean not null,
  -- "Motorola DP540", "Shirt". Optional when there is a tag.
  name text
    constraint equipment_items_name_text check (
      private.equipment_text_ok(name, 80) and not private.has_personal_number(name)
    ),
  -- The company's own tag or the serial number. A phone's serial has 15 digits, so long numbers are fine.
  tag text
    constraint equipment_items_tag_text check (private.equipment_text_ok(tag, 40)),
  -- As it was when it was added. Later lines say how it is now.
  condition text not null default 'good'
    constraint equipment_items_condition_value check (condition in ('new', 'good', 'worn', 'damaged')),
  -- In numbers only: no longer handed out.
  stopped boolean not null default false,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint equipment_items_organisation_id_id_key unique (organisation_id, id),
  constraint equipment_items_kind_fkey foreign key (organisation_id, kind_id, counted)
    references public.equipment_kinds (organisation_id, id, counted),
  constraint equipment_items_shape check (
    case when counted then tag is null and name is not null else tag is not null and not stopped end
  )
);
create unique index equipment_items_tag_key on public.equipment_items (organisation_id, private.equipment_key(tag)) where tag is not null;
create unique index equipment_items_counted_name_key
  on public.equipment_items (organisation_id, kind_id, private.equipment_key(name)) where counted;
create index equipment_items_kind_idx on public.equipment_items (organisation_id, kind_id);
comment on table public.equipment_items is
  'What the company hands out (slice 2.4): one thing with a tag, or a name for things handed out in numbers. Where it is comes from the last of its equipment_movements.';

create table public.equipment_values (
  item_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  value_kobo bigint
    constraint equipment_values_range check (value_kobo between 1 and 100000000000),
  currency text not null default 'NGN' constraint equipment_values_currency check (currency = 'NGN'),
  set_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint equipment_values_item_fkey foreign key (organisation_id, item_id)
    references public.equipment_items (organisation_id, id)
);
create index equipment_values_org_idx on public.equipment_values (organisation_id, item_id);
comment on table public.equipment_values is
  'What an item cost, for the company''s own reference (slice 2.4). Owner, super admin, Finance and ops manager read it. Nothing else does: no cost, margin, invoice or pay.';

create table public.equipment_movements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  item_id uuid not null,
  seq integer not null,
  kind text not null
    constraint equipment_movements_kind_value check (
      kind in ('given', 'returned', 'moved', 'lost', 'found', 'damaged', 'retired', 'corrected')
    ),
  -- What it was called at the time, so the history and a person's copy read on their own.
  item_label text not null,
  -- Whom it is about: given to, back from, lost or damaged by. Null when nobody had it.
  worker_id uuid,
  quantity integer not null default 1
    constraint equipment_movements_quantity_range check (quantity between 1 and 1000),
  happened_on date not null,
  reason text
    constraint equipment_movements_reason_text check (
      private.equipment_text_ok(reason, 300) and not private.has_personal_number(reason)
    ),
  -- After this line. In numbers: how it is between this item and this person.
  state text not null
    constraint equipment_movements_state_value check (
      state in ('with_person', 'at_site', 'in_hand', 'lost', 'retired')
    ),
  site_id uuid,
  condition text not null
    constraint equipment_movements_condition_value check (condition in ('new', 'good', 'worn', 'damaged')),
  held integer not null constraint equipment_movements_held_range check (held between 0 and 100000),
  -- The line that put it where it is.
  since_seq integer,
  -- The line still standing: this one, or for a correction the one it went back to. Null: none.
  stands_seq integer,
  corrects_id uuid,
  recorded_by uuid not null,
  -- One press of a button, so pressing twice records once.
  request_id uuid not null,
  created_at timestamptz not null default now(),
  constraint equipment_movements_organisation_id_id_key unique (organisation_id, id),
  constraint equipment_movements_item_seq_key unique (item_id, seq),
  constraint equipment_movements_corrects_key unique (corrects_id),
  constraint equipment_movements_item_fkey foreign key (organisation_id, item_id)
    references public.equipment_items (organisation_id, id),
  constraint equipment_movements_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint equipment_movements_site_fkey foreign key (organisation_id, site_id)
    references public.sites (organisation_id, id),
  constraint equipment_movements_corrects_fkey foreign key (organisation_id, corrects_id)
    references public.equipment_movements (organisation_id, id),
  constraint equipment_movements_shape check (
    (state = 'at_site') = (site_id is not null)
    and (state = 'with_person') = (held > 0)
    and (state <> 'with_person' or (worker_id is not null and since_seq is not null))
    and (kind = 'corrected') = (corrects_id is not null)
    and (kind not in ('lost', 'retired', 'corrected') or reason is not null)
    and (kind <> 'given' or state = 'with_person')
  )
);
create unique index equipment_movements_press_key
  on public.equipment_movements (request_id, item_id, worker_id, kind) nulls not distinct where kind <> 'corrected';
create index equipment_movements_chain_idx on public.equipment_movements (item_id, worker_id, seq desc);
create index equipment_movements_worker_idx on public.equipment_movements (organisation_id, worker_id, item_id);
create index equipment_movements_site_idx on public.equipment_movements (organisation_id, site_id) where site_id is not null;
comment on table public.equipment_movements is
  'Who had what, line by line (slice 2.4). Insert-only; numbered and checked by equipment_movements_engine, for any writer. The last line of an item (in numbers: of an item and a person) says where it is.';

create table public.equipment_confirmations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  movement_id uuid not null,
  worker_id uuid not null,
  answer text not null
    constraint equipment_confirmations_answer_value check (answer in ('received', 'wrong')),
  -- app: the person themselves. paper: a manager says they signed a form.
  how text not null
    constraint equipment_confirmations_how_value check (how in ('app', 'paper')),
  wrong_reason text
    constraint equipment_confirmations_wrong_reason_value check (
      wrong_reason in ('never_got', 'different_item', 'wrong_number', 'already_back', 'arrived_damaged', 'other')
    ),
  note text
    constraint equipment_confirmations_note_text check (
      private.equipment_text_ok(note, 200) and not private.has_personal_number(note)
    ),
  -- What it was called, and its kind, when they said so. A confirmation counts while both are the same.
  item_label text not null,
  kind_id uuid not null,
  -- The signed form, a paper on the same person's file (2.1).
  document_id uuid,
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  constraint equipment_confirmations_movement_fkey foreign key (organisation_id, movement_id)
    references public.equipment_movements (organisation_id, id),
  constraint equipment_confirmations_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint equipment_confirmations_kind_fkey foreign key (organisation_id, kind_id)
    references public.equipment_kinds (organisation_id, id),
  constraint equipment_confirmations_document_fkey foreign key (organisation_id, document_id)
    references public.worker_documents (organisation_id, id),
  constraint equipment_confirmations_shape check (
    (answer = 'wrong') = (wrong_reason is not null)
    and (wrong_reason is distinct from 'other' or note is not null)
    and (answer = 'wrong' or note is null)
    and (how = 'app' or answer = 'received')
    and (document_id is null or how = 'paper')
  )
);
create index equipment_confirmations_movement_idx on public.equipment_confirmations (movement_id, created_at);
create index equipment_confirmations_worker_idx on public.equipment_confirmations (organisation_id, worker_id);
create index equipment_confirmations_kind_idx on public.equipment_confirmations (organisation_id, kind_id);
create index equipment_confirmations_document_idx on public.equipment_confirmations (organisation_id, document_id)
  where document_id is not null;
comment on table public.equipment_confirmations is
  'A person''s answer to a hand-over, or that they signed on paper (slice 2.4). Insert-only; private.equipment_answer says which counts. Never by whoever recorded the hand-over.';

-- ---------------------------------------------------------------------------------------------
-- 2. The engine: one holder at a time
-- ---------------------------------------------------------------------------------------------

-- One import, so sending it twice saves it once. Kept for 2 days.
create table private.equipment_imports (
  request_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  user_id uuid not null,
  counts jsonb not null,
  at timestamptz not null default now()
);
create index equipment_imports_org_idx on private.equipment_imports (organisation_id);
revoke all on table private.equipment_imports from public, anon, authenticated, service_role;

create function private.equipment_label(p_item public.equipment_items)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select concat_ws(' ', coalesce(p_item.name, k.name), p_item.tag)
  from public.equipment_kinds k where k.id = p_item.kind_id
$$;

create function private.equipment_movements_engine()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.equipment_items;
  v_last public.equipment_movements;
  v_undone public.equipment_movements;
  v_before public.equipment_movements;
  -- The line that stands: the last one nobody took back.
  v_stands public.equipment_movements;
  v_whose uuid;
  v_state text;
  v_today date := private.org_today(new.organisation_id);
begin
  -- Everything after this line sees every hand-over of the item that was saved before.
  select i.* into v_item from public.equipment_items i
  where i.organisation_id = new.organisation_id and i.id = new.item_id
  for update;
  if v_item.id is null then
    raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
  end if;
  if v_item.counted and new.worker_id is null then
    raise exception 'Choose the person.' using errcode = '22023';
  end if;
  select m.* into v_last from public.equipment_movements m
  where m.item_id = v_item.id and (not v_item.counted or m.worker_id = new.worker_id)
  order by m.seq desc limit 1;
  v_state := coalesce(v_last.state, 'in_hand');
  select m.* into v_stands from public.equipment_movements m
  where m.item_id = v_item.id and m.seq = v_last.stands_seq;
  -- Whom a line about an item with a tag is about: whoever has it, or had it when it was lost. So "found"
  -- is on their record as "lost" is, and nobody clears their own loss.
  v_whose := case v_state when 'with_person' then v_last.worker_id when 'lost' then v_stands.worker_id end;

  new.seq := 1 + coalesce((select max(m.seq) from public.equipment_movements m where m.item_id = v_item.id), 0);
  new.item_label := private.equipment_label(v_item);
  new.quantity := case when v_item.counted then coalesce(new.quantity, 1) else 1 end;
  new.condition := coalesce(new.condition, v_last.condition, v_item.condition);
  new.site_id := case when new.kind = 'moved' then new.site_id end;
  new.held := 0;
  new.since_seq := null;
  new.stands_seq := new.seq;

  if new.kind = 'corrected' then
    -- Takes back the line that stands, and puts back all that was true before it.
    v_undone := v_stands;
    if v_undone.id is null then
      raise exception 'There is nothing to undo.' using errcode = 'MLEQ2';
    end if;
    if new.corrects_id is not null and new.corrects_id <> v_undone.id then
      raise exception 'It changed since you opened this page. Look again.' using errcode = 'MLEQ4';
    end if;
    select m.* into v_before from public.equipment_movements m
    where m.item_id = v_item.id and (not v_item.counted or m.worker_id = v_undone.worker_id)
      and m.seq < v_undone.seq
    order by m.seq desc limit 1;
    new.corrects_id := v_undone.id;
    new.worker_id := v_undone.worker_id;
    new.quantity := v_undone.quantity;
    new.happened_on := v_today;
    new.state := coalesce(v_before.state, 'in_hand');
    new.site_id := v_before.site_id;
    new.condition := coalesce(v_before.condition, v_item.condition);
    new.held := coalesce(v_before.held, 0);
    new.since_seq := v_before.since_seq;
    new.stands_seq := v_before.stands_seq;
    if new.state = 'with_person' and new.worker_id is distinct from v_before.worker_id then
      raise exception 'There is nothing to undo.' using errcode = 'MLEQ2';
    end if;
  else
    new.corrects_id := null;
    new.happened_on := coalesce(new.happened_on, v_today);
    if new.happened_on > v_today or new.happened_on < v_today - 7305 then
      raise exception 'Choose a date up to today, in the last 20 years.' using errcode = 'MLEQ5';
    end if;
    -- Against the line that stands, never one taken back: the right hand-over keeps its real date.
    if new.happened_on < v_stands.happened_on then
      raise exception '% has a later line, on %. Choose that day or later.',
        new.item_label, to_char(v_stands.happened_on, 'FMDD Mon YYYY') using errcode = 'MLEQ5';
    end if;
    if v_state = 'retired' and not v_item.counted then
      raise exception '% is written off.', new.item_label using errcode = 'MLEQ3';
    end if;

    if new.kind = 'given' then
      if new.worker_id is null or not exists (
        select 1 from public.workers w
        where w.organisation_id = new.organisation_id and w.id = new.worker_id and w.status = 'active'
      ) then
        raise exception 'Choose someone who works here now.' using errcode = 'MLEQ2';
      end if;
      if v_item.stopped then
        raise exception '% isn''t handed out any more.', new.item_label using errcode = 'MLEQ2';
      end if;
      if not v_item.counted and v_state not in ('in_hand', 'at_site') then
        raise exception '% is %.', new.item_label,
          case v_state when 'lost' then 'marked lost. Mark it found first' else 'with somebody already' end
          using errcode = 'MLEQ3';
      end if;
      new.state := 'with_person';
      new.held := case when v_item.counted then coalesce(v_last.held, 0) + new.quantity else 1 end;
      new.since_seq := case when v_item.counted and v_last.held > 0 then v_last.since_seq else new.seq end;

    elsif v_item.counted then
      if new.kind not in ('returned', 'lost', 'retired') then
        raise exception 'Things handed out in numbers are given, returned, lost or written off.'
          using errcode = 'MLEQ3';
      end if;
      if new.quantity > coalesce(v_last.held, 0) then
        raise exception 'They hold % of %.', coalesce(v_last.held, 0), new.item_label using errcode = 'MLEQ3';
      end if;
      new.held := v_last.held - new.quantity;
      new.state := case when new.held > 0 then 'with_person' else 'in_hand' end;
      new.since_seq := case when new.held > 0 then v_last.since_seq end;

    else
      -- Never what the writer says.
      if new.worker_id is not null and new.worker_id is distinct from v_whose then
        raise exception 'It changed since you opened this page. Look again.' using errcode = 'MLEQ4';
      end if;
      new.worker_id := v_whose;
      case new.kind
        when 'returned' then
          if v_state not in ('with_person', 'at_site') then
            raise exception '% isn''t with anybody.', new.item_label using errcode = 'MLEQ3';
          end if;
          new.state := 'in_hand';
        when 'moved' then
          if v_state not in ('in_hand', 'at_site') or new.site_id is not distinct from v_last.site_id then
            raise exception '% can''t go there from where it is.', new.item_label using errcode = 'MLEQ3';
          end if;
          if not exists (
            select 1 from public.sites s
            where s.organisation_id = new.organisation_id and s.id = new.site_id and s.status = 'active'
          ) then
            raise exception 'Choose a site in use.' using errcode = 'MLEQ2';
          end if;
          new.state := 'at_site';
          new.since_seq := new.seq;
        when 'lost' then
          if v_state = 'lost' then
            raise exception '% is marked lost already.', new.item_label using errcode = 'MLEQ3';
          end if;
          new.state := 'lost';
        when 'found' then
          if v_state <> 'lost' then
            raise exception '% isn''t marked lost.', new.item_label using errcode = 'MLEQ3';
          end if;
          new.state := 'in_hand';
        when 'damaged' then
          if v_state = 'lost' then
            raise exception '% is marked lost. Mark it found first.', new.item_label using errcode = 'MLEQ3';
          end if;
          new.state := v_state;
          new.site_id := v_last.site_id;
          new.condition := 'damaged';
          new.held := coalesce(v_last.held, 0);
          new.since_seq := v_last.since_seq;
        else
          new.state := 'retired';
      end case;
    end if;
  end if;

  -- Nobody records anything about their own record, an owner included, also after a clock-in link ended.
  if new.worker_id in (select private.identity_worker_ids_for(new.recorded_by)) then
    raise exception 'Somebody else records your own equipment.' using errcode = 'MLEQ6';
  end if;
  return new;
end;
$$;

-- Whether a hand-over is what the person holds now, so it can be answered.
create function private.equipment_hand_over_stands(p_movement public.equipment_movements)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_movement.kind = 'given'
    and not exists (select 1 from public.equipment_movements c where c.corrects_id = p_movement.id)
    and coalesce((
      select l.state = 'with_person' and l.worker_id = p_movement.worker_id
        and case when i.counted then p_movement.seq >= l.since_seq else p_movement.seq = l.since_seq end
      from public.equipment_items i
      join public.equipment_movements l on l.item_id = i.id
        and (not i.counted or l.worker_id = p_movement.worker_id)
      where i.id = p_movement.item_id
      order by l.seq desc limit 1
    ), false)
$$;

-- What counts of the answers to one hand-over. The person's own last word: "received" while the item is still
-- called what they confirmed and of the same kind, or "wrong". Only without one, a signed form. So a paper
-- never closes what the person says is wrong, and a new name, tag or kind asks them again. private.equipment_now says the same in line.
create function private.equipment_answer(p_movement_id uuid, p_label text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with now as (
    select i.kind_id from public.equipment_movements m join public.equipment_items i on i.id = m.item_id
    where m.id = p_movement_id
  )
  select coalesce(
    (select c.answer from public.equipment_confirmations c
     where c.movement_id = p_movement_id and c.how = 'app'
       and (c.answer = 'wrong' or (c.item_label = p_label and c.kind_id = (select kind_id from now)))
     order by c.created_at desc, c.id desc limit 1),
    (select 'received' from public.equipment_confirmations c
     where c.movement_id = p_movement_id and c.how = 'paper' and c.item_label = p_label
       and c.kind_id = (select kind_id from now) limit 1))
$$;

create function private.equipment_confirmations_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_move public.equipment_movements;
begin
  select m.* into v_move from public.equipment_movements m
  where m.organisation_id = new.organisation_id and m.id = new.movement_id;
  -- The item's lock: an undo and an answer never cross.
  perform 1 from public.equipment_items i where i.id = v_move.item_id for update;
  if v_move.id is null or v_move.worker_id is distinct from new.worker_id
    or not private.equipment_hand_over_stands(v_move) then
    raise exception 'That item isn''t with them any more.' using errcode = 'MLEQ2';
  end if;
  select private.equipment_label(i), i.kind_id into new.item_label, new.kind_id from public.equipment_items i where i.id = v_move.item_id;
  if new.recorded_by = v_move.recorded_by then
    raise exception 'You recorded this hand-over, so somebody else has to confirm it.' using errcode = 'MLEQ7';
  end if;
  if new.how = 'app' and new.answer = 'wrong' and exists (
    select 1 from public.equipment_confirmations c
    where c.movement_id = v_move.id and c.how = 'app' and c.answer = 'received' and c.item_label = new.item_label
      and c.kind_id = new.kind_id
  ) and private.equipment_answer(v_move.id, new.item_label) = 'received' then
    raise exception 'You confirmed it already. Tell HR what is wrong.' using errcode = 'MLEQ3';
  end if;
  if new.how = 'paper' and private.equipment_answer(v_move.id, new.item_label) = 'wrong' then
    raise exception 'They say something is wrong with it. Put that right first.' using errcode = 'MLEQ3';
  end if;
  if new.how = 'paper' and new.worker_id in (select private.identity_worker_ids_for(new.recorded_by)) then
    raise exception 'Somebody else records your own equipment.' using errcode = 'MLEQ6';
  end if;
  if new.document_id is not null and not exists (
    select 1 from public.worker_documents d
    where d.id = new.document_id and d.worker_id = new.worker_id and d.status = 'active'
  ) then
    raise exception 'Choose a paper that is on this person''s file now.' using errcode = 'MLEQ2';
  end if;
  return new;
end;
$$;

create function private.equipment_items_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.id, new.organisation_id, new.counted, new.condition, new.created_by, new.created_at)
    is distinct from (old.id, old.organisation_id, old.counted, old.condition, old.created_by, old.created_at) then
    raise exception 'An item is never deleted. Write it off instead.' using errcode = 'MLEQ1';
  end if;
  return new;
end;
$$;

create function private.equipment_kinds_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.id, new.organisation_id, new.counted, new.created_by, new.created_at)
    is distinct from (old.id, old.organisation_id, old.counted, old.created_by, old.created_at) then
    raise exception 'A kind of equipment is never deleted. Archive it instead.' using errcode = 'MLEQ1';
  end if;
  return new;
end;
$$;

create function private.equipment_values_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.item_id, new.organisation_id) is distinct from (old.item_id, old.organisation_id) then
    raise exception 'A value is changed or cleared, never deleted.' using errcode = 'MLEQ1';
  end if;
  return new;
end;
$$;

-- The change log: whose, what and when. What the person typed stays with their answer.
create function private.equipment_movements_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after, reason)
  values (new.organisation_id, coalesce(auth.uid(), new.recorded_by), 'equipment.' || new.kind, 'equipment_movements', new.id,
    jsonb_strip_nulls(jsonb_build_object('worker_id', new.worker_id, 'item_id', new.item_id,
      'equipment', new.item_label, 'quantity', case when new.quantity > 1 then new.quantity end,
      'state', new.state, 'condition', new.condition, 'happened_on', new.happened_on, 'site_id', new.site_id)),
    new.reason);
  return null;
end;
$$;

create function private.equipment_confirmations_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  select new.organisation_id, coalesce(auth.uid(), new.recorded_by),
    case when new.how = 'paper' then 'equipment.signed_on_paper'
      when new.answer = 'wrong' then 'equipment.said_wrong' else 'equipment.received' end,
    'equipment_confirmations', new.id,
    jsonb_build_object('worker_id', new.worker_id, 'item_id', m.item_id, 'equipment', m.item_label)
  from public.equipment_movements m where m.id = new.movement_id;
  return null;
end;
$$;

create trigger equipment_kinds_guard before update or delete on public.equipment_kinds
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.equipment_kinds_guard();
create trigger equipment_kinds_set_updated_at before update on public.equipment_kinds
  for each row execute function private.set_updated_at();
create trigger equipment_kinds_audit after insert or update or delete on public.equipment_kinds
  for each row when (not private.deleting_company()) execute function private.audit_row_change();

create trigger equipment_items_guard before update or delete on public.equipment_items
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.equipment_items_guard();
create trigger equipment_items_set_updated_at before update on public.equipment_items
  for each row execute function private.set_updated_at();
create trigger equipment_items_audit after insert or update or delete on public.equipment_items
  for each row when (not private.deleting_company()) execute function private.audit_row_change();

create trigger equipment_values_guard before update or delete on public.equipment_values
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.equipment_values_guard();
create trigger equipment_values_set_updated_at before update on public.equipment_values
  for each row execute function private.set_updated_at();
create trigger equipment_values_audit after insert or update or delete on public.equipment_values
  for each row when (not private.deleting_company()) execute function private.audit_row_change();

create trigger equipment_movements_guard before update or delete on public.equipment_movements
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.equipment_history();
create trigger equipment_movements_engine before insert on public.equipment_movements
  for each row execute function private.equipment_movements_engine();
create trigger equipment_movements_audit after insert on public.equipment_movements
  for each row execute function private.equipment_movements_audit();

create trigger equipment_confirmations_guard before update or delete on public.equipment_confirmations
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.equipment_history();
create trigger equipment_confirmations_check before insert on public.equipment_confirmations
  for each row execute function private.equipment_confirmations_guard();
create trigger equipment_confirmations_audit after insert on public.equipment_confirmations
  for each row execute function private.equipment_confirmations_audit();

alter table public.equipment_movements enable always trigger equipment_movements_engine;
alter table public.equipment_confirmations enable always trigger equipment_confirmations_check;

-- ---------------------------------------------------------------------------------------------
-- 3. Parts, areas and who reads the tables
-- ---------------------------------------------------------------------------------------------

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('equipment_kinds', '{people}', '{people}', null, false),
  ('equipment_items', '{people}', '{people}', null, false),
  ('equipment_values', '{people}', '{people}', null, false),
  ('equipment_movements', '{people}', '{people}', null, false),
  -- The person's own answer goes in whatever their role shows.
  ('equipment_confirmations', '{people}', '{people}', 'worker_id', true);
insert into private.section_tables (table_name, sections)
select t, array['equipment'] from unnest(array[
  'equipment_kinds', 'equipment_items', 'equipment_values', 'equipment_movements', 'equipment_confirmations'
]) t;

do $guards$
declare
  t record;
begin
  for t in
    select a.table_name from private.area_tables a
    join private.section_tables s on s.table_name = a.table_name and s.sections = array['equipment']
    order by a.table_name
  loop
    execute format('alter table public.%I enable row level security', t.table_name);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t.table_name);
    execute format('grant select on table public.%I to authenticated, service_role', t.table_name);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t.table_name || '_area_ins', t.table_name);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t.table_name || '_area_upd', t.table_name);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()',
      t.table_name || '_area_del', t.table_name);
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''equipment'')',
      t.table_name || '_section_new', t.table_name);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()',
      t.table_name || '_no_truncate', t.table_name);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t.table_name, g), ' ')
      from unnest(array[
        t.table_name || '_area_ins', t.table_name || '_area_upd', t.table_name || '_area_del',
        t.table_name || '_section_new', t.table_name || '_no_truncate', t.table_name || '_guard'
      ]) g
    );
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people''])))',
      t.table_name || '_area', t.table_name);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''equipment''])))',
      t.table_name || '_section', t.table_name);
    -- A line manager and the person read through the functions below, never the table.
    execute format('create policy %I on public.%I for select to authenticated using (
      organisation_id in (select private.role_org_ids(array[%s])))',
      t.table_name || '_select', t.table_name,
      case t.table_name when 'equipment_values' then '''owner'', ''finance'', ''ops_manager'''
        else '''owner'', ''admin'', ''hr'', ''finance'', ''ops_manager''' end);
  end loop;
end;
$guards$;

-- ---------------------------------------------------------------------------------------------
-- 4. Where everything is now
-- ---------------------------------------------------------------------------------------------

-- One row an item; in numbers, one row an item and a person who holds some. p_worker_ids: only what these
-- people hold. p_item_id: only this item.
create function private.equipment_now(p_organisation_id uuid, p_worker_ids uuid[], p_item_id uuid default null)
returns table (
  item_id uuid, counted boolean, state text, worker_id uuid, site_id uuid, condition text, held integer,
  last_seq integer, since_seq integer, since_on date, given_by uuid, movement_id uuid,
  -- received, wrong or null; only while a person has it
  answer text
)
language plpgsql
stable
security definer
set search_path = ''
-- One plan can't serve both one person and the whole company.
set plan_cache_mode = force_custom_plan
-- Its callers join by hash; here each item's last line is one step through its own index.
set enable_nestloop = on
set jit = off
as $$
#variable_conflict use_column
begin
  return query
  with i as materialized (
    select x.id, x.counted, x.condition, x.kind_id, concat_ws(' ', coalesce(x.name, k.name), x.tag) as label
    from public.equipment_items x join public.equipment_kinds k on k.id = x.kind_id
    where x.organisation_id = p_organisation_id and (p_item_id is null or x.id = p_item_id) and (p_worker_ids is null or x.id in (
      select m.item_id from public.equipment_movements m
      where m.organisation_id = p_organisation_id and m.worker_id = any (p_worker_ids)))
  ),
  l as materialized (
    select i.id, i.counted, i.label, i.kind_id, coalesce(m.state, 'in_hand') as state, m.worker_id, m.site_id,
      coalesce(m.condition, i.condition) as condition, coalesce(m.held, 0) as held, coalesce(m.seq, 0) as seq, m.since_seq
    from i left join lateral (
      select * from public.equipment_movements m where m.item_id = i.id order by m.seq desc limit 1
    ) m on true
    where not i.counted
    union all
    select c.* from (
      select distinct on (m.item_id, m.worker_id) i.id, true, i.label, i.kind_id, m.state, m.worker_id, m.site_id, m.condition,
        m.held, m.seq, m.since_seq
      from i join public.equipment_movements m on m.item_id = i.id
      where i.counted
      order by m.item_id, m.worker_id, m.seq desc
    ) c where c.held > 0
  )
  select l.id, l.counted, l.state,
    -- Whoever had it when it was lost or written off is history, not a holder.
    case when l.state = 'with_person' then l.worker_id end, l.site_id, l.condition, l.held, l.seq, l.since_seq,
    s.happened_on, s.recorded_by, s.id,
    case when l.state <> 'with_person' then null
      when l.counted then (
        -- Each hand-over since they last held none: the least settled answer counts.
        select case when bool_or(a.answer = 'wrong') then 'wrong'
          when bool_and(a.answer is not distinct from 'received') then 'received' end
        from public.equipment_movements g
        -- As private.equipment_answer.
        cross join lateral (select coalesce(
            (select c.answer from public.equipment_confirmations c
             where c.movement_id = g.id and c.how = 'app' and (c.answer = 'wrong' or (c.item_label = l.label and c.kind_id = l.kind_id))
             order by c.created_at desc, c.id desc limit 1),
            (select 'received' from public.equipment_confirmations c
             where c.movement_id = g.id and c.how = 'paper' and c.item_label = l.label and c.kind_id = l.kind_id limit 1)) as answer) a
        -- "+ 0" keeps this on the index by item and person: by item and number, it would read everyone's
        -- lines of the item for each of them.
        where g.item_id = l.id and g.worker_id = l.worker_id and g.kind = 'given' and g.seq + 0 >= l.since_seq
          and not exists (select 1 from public.equipment_movements u where u.corrects_id = g.id)
      )
      else coalesce(
            (select c.answer from public.equipment_confirmations c
             where c.movement_id = s.id and c.how = 'app' and (c.answer = 'wrong' or (c.item_label = l.label and c.kind_id = l.kind_id))
             order by c.created_at desc, c.id desc limit 1),
            (select 'received' from public.equipment_confirmations c
             where c.movement_id = s.id and c.how = 'paper' and c.item_label = l.label and c.kind_id = l.kind_id limit 1)) end
  from l
  left join public.equipment_movements s on s.item_id = l.id and s.seq = l.since_seq
  where p_worker_ids is null or (l.state = 'with_person' and l.worker_id = any (p_worker_ids));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Who may do what
-- ---------------------------------------------------------------------------------------------

-- 'keep' (records everything), 'read' (Finance) or 'team' (a line manager's own team). Rights add up: a
-- Finance person who is somebody's line manager reads all and records for their team.
create function private.equipment_scope(p_organisation_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  if private.session_uid() is null or p_organisation_id is null then
    raise exception 'Your role can''t do this with equipment.' using errcode = '42501';
  end if;
  v_scope := case
    when private.has_role(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']) then 'keep'
    when private.has_role(p_organisation_id, array['finance']) then 'read'
    when private.is_line_manager_in(p_organisation_id) then 'team' end;
  if v_scope is null then
    raise exception 'Your role can''t do this with equipment.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'equipment');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_scope;
end;
$$;

-- A change: never through Lira, and by someone who keeps the register, or (p_team) a line manager.
create function private.equipment_writer(p_organisation_id uuid, p_team boolean)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text;
begin
  perform private.equipment_not_lira();
  v_scope := private.equipment_scope(p_organisation_id);
  if v_scope = 'keep' or (p_team and private.is_line_manager_in(p_organisation_id)) then
    return v_scope;
  end if;
  raise exception 'Your role can''t do this with equipment.' using errcode = '42501';
end;
$$;

create function private.equipment_not_own(p_worker_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Somebody else records your own equipment.' using errcode = 'MLEQ6';
  end if;
end;
$$;

-- What somebody holds, or lost, isn't theirs to rename, retag or put a value on: it would change what their
-- own record says. p_kind_id: anything of that kind without a name of its own.
create function private.equipment_not_with_me(p_organisation_id uuid, p_item_id uuid, p_kind_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_mine uuid[] := array(select private.my_identity_worker_ids());
begin
  if exists (
    select 1 from private.equipment_now(p_organisation_id, v_mine) n
    join public.equipment_items i on i.id = n.item_id
    where i.id = p_item_id or (i.kind_id = p_kind_id and i.name is null)
  ) or exists (
    select 1 from public.equipment_items i
    cross join lateral (
      select m.state, m.stands_seq from public.equipment_movements m where m.item_id = i.id order by m.seq desc limit 1) l
    join public.equipment_movements s on s.item_id = i.id and s.seq = l.stands_seq
    where i.id = p_item_id and not i.counted and l.state = 'lost' and s.worker_id = any (v_mine)
  ) then
    raise exception 'Somebody else changes what is under your own name.' using errcode = 'MLEQ6';
  end if;
end;
$$;

-- A line manager's reach: the people who report to them now, whoever they were given it by.
create function private.equipment_team_only(p_scope text, p_worker_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_scope <> 'keep' and (p_worker_id is null or p_worker_id not in (select private.my_reportee_ids())) then
    raise exception 'You can record equipment for your own team only.' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Kinds and items
-- ---------------------------------------------------------------------------------------------

create function private.save_equipment_kind(p_organisation_id uuid, p_kind_id uuid, p_name text, p_counted boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_kind_id;
begin
  perform private.equipment_writer(p_organisation_id, false);
  perform pg_advisory_xact_lock(hashtextextended('equipment:' || p_organisation_id::text, 0));
  if exists (
    select 1 from public.equipment_kinds k
    where k.organisation_id = p_organisation_id and k.status = 'active'
      and private.equipment_key(k.name) = private.equipment_key(p_name) and k.id is distinct from p_kind_id
  ) then
    raise exception 'You already have a kind with this name.' using errcode = 'MLEQ9';
  end if;
  if p_kind_id is null then
    if (select count(*) from public.equipment_kinds k
        where k.organisation_id = p_organisation_id and k.status = 'active') >= 40 then
      raise exception 'A company keeps at most 40 kinds. Archive one first.' using errcode = 'MLEQ8';
    end if;
    insert into public.equipment_kinds (organisation_id, name, counted, created_by)
    values (p_organisation_id, btrim(p_name), coalesce(p_counted, false), private.session_uid())
    returning id into v_id;
    return v_id;
  end if;
  perform private.equipment_not_with_me(p_organisation_id, null, p_kind_id);
  -- One by one or in numbers is fixed: every item of the kind was added that way.
  update public.equipment_kinds k set name = btrim(p_name)
  where k.organisation_id = p_organisation_id and k.id = p_kind_id and k.status = 'active';
  if not found then
    raise exception 'That kind isn''t in use.' using errcode = 'MLEQ2';
  end if;
  return v_id;
end;
$$;

create function private.archive_equipment_kind(p_organisation_id uuid, p_kind_id uuid, p_archive boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind public.equipment_kinds;
begin
  perform private.equipment_writer(p_organisation_id, false);
  if p_archive is null then
    raise exception 'Choose archive or bring back.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('equipment:' || p_organisation_id::text, 0));
  select k.* into v_kind from public.equipment_kinds k
  where k.organisation_id = p_organisation_id and k.id = p_kind_id;
  if v_kind.id is null then
    raise exception 'That kind wasn''t found.' using errcode = 'MLEQ2';
  end if;
  if not p_archive and v_kind.status = 'archived' then
    if (select count(*) from public.equipment_kinds k
        where k.organisation_id = p_organisation_id and k.status = 'active') >= 40 then
      raise exception 'A company keeps at most 40 kinds. Archive one first.' using errcode = 'MLEQ8';
    end if;
    if exists (select 1 from public.equipment_kinds k where k.organisation_id = p_organisation_id
        and k.status = 'active' and private.equipment_key(k.name) = private.equipment_key(v_kind.name)) then
      raise exception 'You already have a kind with this name.' using errcode = 'MLEQ9';
    end if;
  end if;
  update public.equipment_kinds k set status = case when p_archive then 'archived' else 'active' end
  where k.id = v_kind.id;
end;
$$;

-- What a company starts with, the first time Equipment is turned on.
create function private.seed_equipment_kinds(p_organisation_id uuid, p_actor uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.equipment_kinds (organisation_id, name, counted, created_by)
  select p_organisation_id, x.name, x.counted, p_actor
  from (values ('Laptop', false), ('Phone', false), ('Radio', false), ('Key', false), ('Vehicle', false),
    ('Uniform', true), ('ID lanyard', true)) x(name, counted)
  where not exists (select 1 from public.equipment_kinds k where k.organisation_id = p_organisation_id)
$$;

-- An active kind, and room for one more item: 5,000 a company, written-off ones aside. The company's lock is
-- held, so two people adding at once can't pass the limit or take one tag.
create function private.add_equipment_item(
  p_organisation_id uuid, p_kind_id uuid, p_name text, p_tag text, p_condition text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind public.equipment_kinds;
  v_tag text := nullif(btrim(p_tag), '');
  v_name text := nullif(btrim(p_name), '');
  v_id uuid;
begin
  select k.* into v_kind from public.equipment_kinds k
  where k.organisation_id = p_organisation_id and k.id = p_kind_id and k.status = 'active';
  if v_kind.id is null then
    raise exception 'Choose one of the company''s kinds.' using errcode = 'MLEQ2';
  end if;
  if v_kind.counted then
    v_tag := null;
    if v_name is null then
      raise exception 'Give it a name, such as Shirt.' using errcode = '22023';
    end if;
    if exists (select 1 from public.equipment_items i where i.organisation_id = p_organisation_id and i.counted
        and i.kind_id = p_kind_id and private.equipment_key(i.name) = private.equipment_key(v_name)) then
      raise exception 'You already have % under this kind.', v_name using errcode = 'MLEQ9';
    end if;
  else
    if v_tag is null then
      raise exception 'Give it a tag or a serial number.' using errcode = '22023';
    end if;
    if exists (select 1 from public.equipment_items i
        where i.organisation_id = p_organisation_id and private.equipment_key(i.tag) = private.equipment_key(v_tag)) then
      raise exception 'Something else has the tag %.', v_tag using errcode = 'MLEQ9';
    end if;
  end if;
  if (select count(*) from public.equipment_items i where i.organisation_id = p_organisation_id) >= 5000
    and (
      select count(*) from public.equipment_items i
      where i.organisation_id = p_organisation_id and not i.stopped and coalesce((
        select m.state from public.equipment_movements m where not i.counted and m.item_id = i.id
        order by m.seq desc limit 1), 'in_hand') <> 'retired'
    ) >= 5000 then
    raise exception 'A company keeps up to 5,000 items. Write off what is gone first.' using errcode = 'MLEQ8';
  end if;
  insert into public.equipment_items (organisation_id, kind_id, counted, name, tag, condition, created_by)
  values (p_organisation_id, p_kind_id, v_kind.counted, v_name, v_tag, coalesce(p_condition, 'good'), private.session_uid())
  returning id into v_id;
  return v_id;
end;
$$;

create function private.write_equipment_value(p_organisation_id uuid, p_item_id uuid, p_value_kobo bigint)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.equipment_values as v (item_id, organisation_id, value_kobo, set_by)
  values (p_item_id, p_organisation_id, p_value_kobo, private.session_uid())
  on conflict (item_id) do update set value_kobo = excluded.value_kobo, set_by = excluded.set_by
  where v.value_kobo is distinct from excluded.value_kobo
$$;

-- Adds an item (p_item_id null) or corrects its kind, name and tag. Its history keeps what it was called, and
-- whoever confirmed it under the old name is asked again.
create function private.save_equipment_item(
  p_organisation_id uuid, p_item_id uuid, p_kind_id uuid, p_name text, p_tag text, p_condition text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.equipment_items;
  v_kind public.equipment_kinds;
  v_tag text := nullif(btrim(p_tag), '');
  v_name text := nullif(btrim(p_name), '');
begin
  perform private.equipment_writer(p_organisation_id, false);
  perform pg_advisory_xact_lock(hashtextextended('equipment:' || p_organisation_id::text, 0));
  if p_item_id is null then
    return private.add_equipment_item(p_organisation_id, p_kind_id, p_name, p_tag, p_condition);
  end if;
  select i.* into v_item from public.equipment_items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id for update;
  if v_item.id is null then
    raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
  end if;
  perform private.equipment_not_with_me(p_organisation_id, v_item.id, null);
  select k.* into v_kind from public.equipment_kinds k
  where k.organisation_id = p_organisation_id and k.id = p_kind_id;
  if v_kind.id is null or (v_kind.id <> v_item.kind_id and (v_kind.status <> 'active' or v_kind.counted <> v_item.counted)) then
    raise exception 'Choose a kind that is handed out the same way.' using errcode = 'MLEQ2';
  end if;
  if (v_item.counted and v_name is null) or (not v_item.counted and v_tag is null) then
    raise exception 'It needs a % to be told apart.', case when v_item.counted then 'name' else 'tag' end
      using errcode = '22023';
  end if;
  if exists (
    select 1 from public.equipment_items i
    where i.organisation_id = p_organisation_id and i.id <> v_item.id
      and case when v_item.counted then i.counted and i.kind_id = v_kind.id
        and private.equipment_key(i.name) = private.equipment_key(v_name)
        else private.equipment_key(i.tag) = private.equipment_key(v_tag) end
  ) then
    raise exception 'Something else has that %.', case when v_item.counted then 'name' else 'tag' end
      using errcode = 'MLEQ9';
  end if;
  update public.equipment_items i
  set kind_id = v_kind.id, name = v_name, tag = case when not v_item.counted then v_tag end
  where i.id = v_item.id;
  return v_item.id;
end;
$$;

-- In numbers only: hand out no more of it, or start again. What people hold stays with them.
create function private.stop_equipment_item(p_organisation_id uuid, p_item_id uuid, p_stop boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.equipment_writer(p_organisation_id, false);
  update public.equipment_items i set stopped = coalesce(p_stop, true)
  where i.organisation_id = p_organisation_id and i.id = p_item_id and i.counted;
  if not found then
    raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
  end if;
end;
$$;

-- For the company's own reference. Null clears it. Owner, super admin and ops manager; Finance reads it.
create function private.set_equipment_value(p_organisation_id uuid, p_item_id uuid, p_value_kobo bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.equipment_writer(p_organisation_id, false);
  if not private.has_role(p_organisation_id, array['owner', 'ops_manager']) then
    raise exception 'Your role can''t set what an item cost.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.equipment_items i where i.organisation_id = p_organisation_id and i.id = p_item_id) then
    raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
  end if;
  perform private.equipment_not_with_me(p_organisation_id, p_item_id, null);
  perform private.write_equipment_value(p_organisation_id, p_item_id, p_value_kobo);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Giving, taking back and the rest
-- ---------------------------------------------------------------------------------------------

-- "Radio R-014, 2 Shirt" for a person's inbox. A tag as long as a phone's serial is left out: the inbox takes
-- no long number.
create function private.equipment_notice(p_request_id uuid, p_organisation_id uuid, p_worker_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_names text;
  v_n integer;
  v_item uuid;
begin
  with g as (
    -- The number in front counts: "20 2024-2025 diary" reads as ten digits.
    select case
        when not private.has_personal_number(q.n || m.item_label) then q.n || m.item_label
        when not private.has_personal_number(q.n || coalesce(i.name, k.name)) then q.n || coalesce(i.name, k.name)
        when not private.has_personal_number(q.n || k.name) then q.n || k.name
        else k.name end as label
    from public.equipment_movements m
    join public.equipment_items i on i.id = m.item_id
    join public.equipment_kinds k on k.id = i.kind_id
    cross join lateral (select case when m.quantity > 1 then m.quantity || ' ' else '' end as n) q
    where m.request_id = p_request_id and m.worker_id = p_worker_id and m.kind = 'given'
  )
  select count(*), (select string_agg(x.label, E'\n' order by x.label) from (select label from g order by label limit 6) x)
  into v_n, v_names from g;
  if v_n = 0 then
    return null;
  end if;
  insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path)
  values (p_organisation_id, p_worker_id, 'equipment_given',
    case when v_n = 1 then 'Something was handed to you' else v_n || ' things were handed to you' end,
    v_names || case when v_n > 6 then E'\nand ' || v_n - 6 || ' more' else '' end
      || E'\nOpen My equipment to say you received ' || case when v_n = 1 then 'it.' else 'them.' end,
    '/m/me/equipment')
  returning id into v_item;
  return v_item;
end;
$$;

-- One press. p_action: give, take_back, to_site, lost, found, damaged, write_off. p_items: up to 50 of
-- {"item_id", "seen", "quantity"}. `seen` is the number of the item's last line on the screen (0: none), and
-- has to be right: the screen may be old, and somebody else may have it by now. In numbers it is about this
-- person's own lines, and giving more needs none: that is no answer to anything on the screen.
-- p_worker_id: who gets it, or for things in numbers whose it is. Giving something that is with another
-- person takes it back from them first, in the same step.
create function private.record_equipment(
  p_organisation_id uuid, p_action text, p_items jsonb, p_worker_id uuid, p_site_id uuid, p_condition text,
  p_happened_on date, p_reason text, p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.equipment_writer(p_organisation_id, true);
  v_uid uuid := private.session_uid();
  v_reason text := nullif(btrim(p_reason), '');
  v_kind text;
  v_row record;
  v_last public.equipment_movements;
  v_by uuid;
  v_n integer := 0;
  v_notice uuid;
begin
  if p_action is null or p_action not in ('give', 'take_back', 'to_site', 'lost', 'found', 'damaged', 'write_off')
    or p_request_id is null or p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 50 then
    raise exception 'Choose 1 to 50 things and what happened to them.' using errcode = '22023';
  end if;
  if p_action in ('to_site', 'found', 'write_off') and v_scope <> 'keep' then
    raise exception 'You can record equipment for your own team only.' using errcode = '42501';
  end if;

  -- The same press again: what it did stands.
  perform pg_advisory_xact_lock(hashtextextended('equipment_press:' || p_request_id::text, 0));
  select m.recorded_by, count(*) over () into v_by, v_n from public.equipment_movements m
  where m.request_id = p_request_id and m.organisation_id = p_organisation_id limit 1;
  if v_by is not null then
    if v_by <> v_uid then
      raise exception 'Try again.' using errcode = '22023';
    end if;
    return jsonb_build_object('recorded', 0, 'again', true, 'item_id', null);
  end if;
  v_n := 0;

  if p_action = 'give' then
    if p_worker_id is null then
      raise exception 'Choose the person.' using errcode = '22023';
    end if;
    perform private.equipment_team_only(v_scope, p_worker_id);
    perform private.equipment_not_own(p_worker_id);
    -- Two people giving to one person at once can't pass the limit together.
    perform pg_advisory_xact_lock(hashtextextended('equipment_person:' || p_worker_id::text, 0));
    if (
      select count(distinct x.item_id) from (
        select n.item_id from private.equipment_now(p_organisation_id, array[p_worker_id]) n
        union all
        select (j ->> 'item_id')::uuid from jsonb_array_elements(p_items) j
      ) x
    ) > 50 then
      raise exception 'A person holds up to 50 things. Take something back first.' using errcode = 'MLEQ8';
    end if;
  end if;
  if p_action = 'to_site' then
    -- A client's site is only for those who see Clients.
    if not exists (
      select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = p_site_id
        and (s.kind = 'office' or not (private.member_area_hidden(p_organisation_id, v_uid, 'clients')
          or 'clients' = any (private.company_areas_off(p_organisation_id))))
    ) then
      raise exception 'Choose a site in use.' using errcode = 'MLEQ2';
    end if;
  end if;

  v_kind := case p_action when 'give' then 'given' when 'take_back' then 'returned' when 'to_site' then 'moved'
    when 'write_off' then 'retired' else p_action end;

  -- In one order, so two presses over the same things never wait on each other.
  perform 1 from public.equipment_items i
  where i.organisation_id = p_organisation_id
    and i.id in (select (j ->> 'item_id')::uuid from jsonb_array_elements(p_items) j)
  order by i.id for update;

  for v_row in
    select i.id, i.counted, (j ->> 'seen')::integer as seen, coalesce((j ->> 'quantity')::integer, 1) as quantity
    from jsonb_array_elements(p_items) j
    left join public.equipment_items i on i.organisation_id = p_organisation_id and i.id = (j ->> 'item_id')::uuid
    order by i.id
  loop
    if v_row.id is null then
      raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
    end if;
    v_last := null;
    select m.* into v_last from public.equipment_movements m
    where m.item_id = v_row.id and (not v_row.counted or m.worker_id = p_worker_id)
    order by m.seq desc limit 1;
    if not (v_row.counted and p_action = 'give') and v_row.seen is distinct from coalesce(v_last.seq, 0) then
      raise exception 'It changed since you opened this page. Look again.' using errcode = 'MLEQ4';
    end if;

    if not v_row.counted and v_last.state = 'with_person' then
      perform private.equipment_team_only(v_scope, v_last.worker_id);
      if p_action in ('give', 'to_site') then
        if v_last.worker_id = p_worker_id then
          raise exception 'They have it already.' using errcode = 'MLEQ3';
        end if;
        insert into public.equipment_movements (organisation_id, item_id, kind, happened_on, condition, recorded_by, request_id)
        values (p_organisation_id, v_row.id, 'returned', p_happened_on, p_condition, v_uid, p_request_id);
      end if;
    elsif p_action <> 'give' then
      -- Nobody has it: the register's keepers only.
      perform private.equipment_team_only(v_scope, case when v_row.counted then p_worker_id end);
    end if;

    insert into public.equipment_movements (
      organisation_id, item_id, kind, worker_id, quantity, happened_on, reason, site_id, condition, recorded_by, request_id
    ) values (
      p_organisation_id, v_row.id, v_kind, case when p_action = 'give' or v_row.counted then p_worker_id end,
      v_row.quantity, p_happened_on, v_reason, p_site_id, p_condition, v_uid, p_request_id
    );
    v_n := v_n + 1;
  end loop;

  if p_action = 'give' then
    v_notice := private.equipment_notice(p_request_id, p_organisation_id, p_worker_id);
  end if;
  return jsonb_build_object('recorded', v_n, 'again', false, 'item_id', v_notice);
end;
$$;

-- "That was a mistake": takes back the last line that stands and puts back what was true before, with a new
-- line and a reason. A hand-over from one person to another goes back as a whole. No limit stops it. A line
-- manager undoes only what they recorded themselves.
create function private.undo_equipment(
  p_organisation_id uuid, p_item_id uuid, p_worker_id uuid, p_seen integer, p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.equipment_writer(p_organisation_id, true);
  v_uid uuid := private.session_uid();
  v_item public.equipment_items;
  v_last public.equipment_movements;
  v_undone public.equipment_movements;
  v_press uuid;
begin
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Say what was wrong.' using errcode = '22023';
  end if;
  select i.* into v_item from public.equipment_items i
  where i.organisation_id = p_organisation_id and i.id = p_item_id for update;
  if v_item.id is null then
    raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
  end if;
  loop
    select m.* into v_last from public.equipment_movements m
    where m.item_id = v_item.id and (not v_item.counted or m.worker_id = p_worker_id)
    order by m.seq desc limit 1;
    if v_press is null and p_seen is distinct from v_last.seq then
      raise exception 'It changed since you opened this page. Look again.' using errcode = 'MLEQ4';
    end if;
    select m.* into v_undone from public.equipment_movements m
    where m.item_id = v_item.id and m.seq = v_last.stands_seq;
    exit when v_press is not null and v_undone.request_id is distinct from v_press;
    if v_undone.id is null then
      raise exception 'There is nothing to undo.' using errcode = 'MLEQ2';
    end if;
    if v_scope <> 'keep' then
      perform private.equipment_team_only(v_scope, v_undone.worker_id);
      if v_undone.recorded_by <> v_uid then
        raise exception 'You can undo only what you recorded yourself. Ask HR.' using errcode = '42501';
      end if;
    end if;
    v_press := v_undone.request_id;
    insert into public.equipment_movements (
      organisation_id, item_id, kind, worker_id, reason, corrects_id, recorded_by, request_id
    ) values (
      p_organisation_id, v_item.id, 'corrected', v_undone.worker_id, btrim(p_reason), v_undone.id, v_uid, gen_random_uuid()
    );
    -- In numbers a press is one line for this person.
    exit when v_item.counted;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. The person's answer
-- ---------------------------------------------------------------------------------------------

create function private.answer_equipment(
  p_organisation_id uuid, p_movement_id uuid, p_received boolean, p_wrong_reason text, p_note text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_label text;
  v_kind uuid;
begin
  perform private.equipment_not_lira();
  perform private.assert_section_on(p_organisation_id, 'equipment');
  -- MLCN1 when the login isn't the employee's own, MLCN2 when they have left.
  v_worker := private.my_worker_in(p_organisation_id);
  if p_received is null then
    raise exception 'Say whether you received it.' using errcode = '22023';
  end if;
  -- The item first, so a second tap finds the first one's answer.
  select private.equipment_label(i), i.kind_id into v_label, v_kind from public.equipment_movements m
  join public.equipment_items i on i.id = m.item_id
  where m.organisation_id = p_organisation_id and m.id = p_movement_id and m.worker_id = v_worker
  for update of i;
  if v_label is null or not (
    select private.equipment_hand_over_stands(m) from public.equipment_movements m where m.id = p_movement_id) then
    raise exception 'That item isn''t with you any more.' using errcode = 'MLEQ2';
  end if;
  if private.equipment_answer(p_movement_id, v_label) = 'wrong' and not p_received
    or p_received and exists (
      select 1 from public.equipment_confirmations c
      where c.movement_id = p_movement_id and c.how = 'app' and c.answer = 'received' and c.item_label = v_label and c.kind_id = v_kind
    ) and private.equipment_answer(p_movement_id, v_label) = 'received' then
    return;
  end if;
  insert into public.equipment_confirmations (organisation_id, movement_id, worker_id, answer, how, wrong_reason, note, recorded_by)
  values (p_organisation_id, p_movement_id, v_worker, case when p_received then 'received' else 'wrong' end, 'app',
    case when not p_received then p_wrong_reason end, case when not p_received then nullif(btrim(p_note), '') end,
    private.session_uid());
end;
$$;

-- They signed a form, and somebody other than whoever gave it says so. The form itself is a paper on their file (2.1), when the company keeps those here and
-- the one recording it may open that paper.
create function private.equipment_signed_on_paper(p_organisation_id uuid, p_movement_id uuid, p_document_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_scope text := private.equipment_writer(p_organisation_id, true);
  v_worker uuid;
  v_item uuid;
begin
  select m.worker_id, m.item_id into v_worker, v_item from public.equipment_movements m
  where m.organisation_id = p_organisation_id and m.id = p_movement_id and m.kind = 'given';
  if v_worker is null then
    raise exception 'That item isn''t with them any more.' using errcode = 'MLEQ2';
  end if;
  perform private.equipment_team_only(v_scope, v_worker);
  perform private.equipment_not_own(v_worker);
  if p_document_id is not null and not exists (
    select 1 from public.worker_documents d
    where d.organisation_id = p_organisation_id and d.id = p_document_id and d.worker_id = v_worker
      and private.staff_document_way_in(d, false) = 'manager'
  ) then
    raise exception 'Choose a paper that is on this person''s file now.' using errcode = 'MLEQ2';
  end if;
  insert into public.equipment_confirmations (organisation_id, movement_id, worker_id, answer, how, document_id, recorded_by)
  select p_organisation_id, p_movement_id, v_worker, 'received', 'paper', p_document_id, private.session_uid()
  -- Pressed twice: once is enough, unless this one brings the form.
  where p_document_id is not null
    or private.equipment_answer(p_movement_id, (
      select private.equipment_label(i) from public.equipment_items i where i.id = v_item)) is distinct from 'received';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9. The first load, from a file
-- ---------------------------------------------------------------------------------------------

-- p_rows: up to 500 of {"line", "kind", "name", "tag", "condition", "staff_id", "site", "given_on",
-- "quantity", "value_kobo"}. Without p_save everything is done and then undone, so the check says exactly
-- what saving would do. A row with a problem is left out and named. Saving asks for what the check gave, with a
-- fingerprint of the rows and of what was wrong with which: a register that changed in between is checked again. It never confirms for anybody: each person who
-- gets something is asked in the app, once.
create function private.import_equipment(
  p_organisation_id uuid, p_rows jsonb, p_save boolean, p_expected jsonb, p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_clients boolean;
  v_value boolean;
  v_row jsonb;
  v_kind public.equipment_kinds;
  v_item uuid;
  v_site uuid;
  v_sites integer;
  v_worker public.workers;
  v_given_on date;
  v_qty integer;
  v_items integer := 0;
  v_given integer := 0;
  v_placed integer := 0;
  v_people uuid[] := '{}';
  v_problems jsonb := '[]'::jsonb;
  v_out jsonb;
  v_who uuid;
  -- Costs in the file that this person's role can't set.
  v_unset integer := 0;
begin
  perform private.equipment_writer(p_organisation_id, false);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 500
    or p_request_id is null then
    raise exception 'A file has 1 to 500 rows.' using errcode = 'MLEQ8';
  end if;
  v_value := private.has_role(p_organisation_id, array['owner', 'ops_manager']);
  v_clients := not (private.member_area_hidden(p_organisation_id, v_uid, 'clients')
    or 'clients' = any (private.company_areas_off(p_organisation_id)));
  perform pg_advisory_xact_lock(hashtextextended('equipment:' || p_organisation_id::text, 0));
  if coalesce(p_save, false) then
    select e.counts into v_out from private.equipment_imports e
    where e.request_id = p_request_id and e.organisation_id = p_organisation_id and e.user_id = v_uid;
    if v_out is not null then
      return jsonb_build_object('counts', v_out, 'problems', '[]'::jsonb, 'again', true);
    end if;
  end if;
  -- The locks a hand-over takes, in its order, before anything is written: the people (for the 50 each), then
  -- the things in numbers that are in the register already.
  perform pg_advisory_xact_lock(hashtextextended('equipment_person:' || x.id::text, 0))
  from (
    select w.id from public.workers w
    where w.organisation_id = p_organisation_id
      and lower(w.staff_id) in (select lower(btrim(j ->> 'staff_id')) from jsonb_array_elements(p_rows) j)
    order by w.id
  ) x;
  perform 1 from public.equipment_items i
  where i.organisation_id = p_organisation_id and i.counted
    and private.equipment_key(i.name) in (
      select private.equipment_key(j ->> 'name') from jsonb_array_elements(p_rows) j)
  order by i.id for update;
  begin
    for v_row in select r from jsonb_array_elements(p_rows) with ordinality x(r, o) order by o loop
      begin
        v_worker := null;
        v_site := null;
        v_item := null;
        select k.* into v_kind from public.equipment_kinds k
        where k.organisation_id = p_organisation_id and k.status = 'active'
          and private.equipment_key(k.name) = private.equipment_key(v_row ->> 'kind');
        if v_kind.id is null then
          raise exception 'No kind has this name. Add it in Settings, Equipment kinds.' using errcode = 'MLEQ2';
        end if;
        if nullif(btrim(v_row ->> 'staff_id'), '') is not null then
          select w.* into v_worker from public.workers w
          where w.organisation_id = p_organisation_id and lower(w.staff_id) = lower(btrim(v_row ->> 'staff_id'));
          if v_worker.id is null then
            raise exception 'Nobody has this staff ID.' using errcode = 'MLEQ2';
          end if;
        end if;
        if nullif(btrim(v_row ->> 'site'), '') is not null then
          if v_worker.id is not null then
            raise exception 'Give a staff ID or a site, not both.' using errcode = '22023';
          end if;
          select count(*), (array_agg(s.id))[1] into v_sites, v_site from public.sites s
          where s.organisation_id = p_organisation_id and s.status = 'active'
            and lower(s.name) = lower(btrim(v_row ->> 'site')) and (s.kind = 'office' or v_clients);
          if v_sites <> 1 then
            raise exception '%', case when v_sites = 0 then 'No site in use has this name.'
              else v_sites || ' sites have this name. Put it there by hand.' end using errcode = 'MLEQ2';
          end if;
        end if;
        v_qty := coalesce((v_row ->> 'quantity')::integer, 1);
        v_given_on := (v_row ->> 'given_on')::date;
        if v_kind.counted then
          if v_site is not null then
            raise exception 'Things handed out in numbers go to people.' using errcode = '22023';
          end if;
          select i.id into v_item from public.equipment_items i
          where i.organisation_id = p_organisation_id and i.counted and i.kind_id = v_kind.id
            and private.equipment_key(i.name) = private.equipment_key(v_row ->> 'name');
        elsif v_qty <> 1 then
          raise exception 'Each thing with a tag has its own row.' using errcode = '22023';
        end if;
        if v_item is null then
          v_item := private.add_equipment_item(
            p_organisation_id, v_kind.id, v_row ->> 'name', v_row ->> 'tag', v_row ->> 'condition');
          v_items := v_items + 1;
          if v_value and v_row ->> 'value_kobo' is not null then
            perform private.write_equipment_value(p_organisation_id, v_item, (v_row ->> 'value_kobo')::bigint);
          end if;
        elsif v_worker.id is null then
          raise exception 'This is in the register already.' using errcode = 'MLEQ9';
        end if;
        if v_worker.id is not null then
          if (select count(*) from private.equipment_now(p_organisation_id, array[v_worker.id]) n where n.item_id <> v_item) >= 50 then
            raise exception 'This person holds 50 things already, the most.' using errcode = 'MLEQ8';
          end if;
          insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, quantity, happened_on, condition, recorded_by, request_id)
          values (p_organisation_id, v_item, 'given', v_worker.id, v_qty, v_given_on, v_row ->> 'condition', v_uid, p_request_id);
          v_given := v_given + 1;
          if not v_worker.id = any (v_people) then
            v_people := v_people || v_worker.id;
          end if;
        elsif v_site is not null then
          insert into public.equipment_movements (organisation_id, item_id, kind, site_id, happened_on, condition, recorded_by, request_id)
          values (p_organisation_id, v_item, 'moved', v_site, v_given_on, v_row ->> 'condition', v_uid, p_request_id);
          v_placed := v_placed + 1;
        end if;
      exception
        -- The row is undone; its counts are put right below.
        when others then
          if sqlstate = 'MLAR1' or sqlstate !~ '^(MLEQ|22|23)' then
            raise;
          end if;
          v_problems := v_problems || jsonb_build_object('line', (v_row ->> 'line')::integer, 'problem',
            case when sqlstate ~ '^MLEQ' or sqlstate = '22023' then sqlerrm
              when sqlstate = '23505' then 'The same person has this twice in the file.'
              else 'Something in this row isn''t allowed.' end);
      end;
    end loop;
    -- From what is there, not from counters: a refused row may have added its item first.
    select count(*) filter (where m.kind = 'given'), count(*) filter (where m.kind = 'moved'),
      coalesce(array_agg(distinct m.worker_id) filter (where m.kind = 'given'), '{}')
    into v_given, v_placed, v_people
    from public.equipment_movements m where m.request_id = p_request_id;
    select count(*) into v_items from public.equipment_items i
    where i.organisation_id = p_organisation_id and i.created_at = now() and i.created_by = v_uid;
    if not v_value then
      select count(*) into v_unset from jsonb_array_elements(p_rows) j
      where j ->> 'value_kobo' is not null
        and not exists (select 1 from jsonb_array_elements(v_problems) x where x -> 'line' = j -> 'line');
    end if;
    v_out := jsonb_build_object('items', v_items, 'given', v_given, 'placed', v_placed,
      'people', cardinality(v_people), 'left_out', jsonb_array_length(v_problems), 'values_left_out', v_unset,
      'fingerprint', md5(p_rows::text || v_problems::text));
    if not coalesce(p_save, false) then
      raise exception using errcode = 'EQ000', message = 'checked';
    end if;
    if p_expected is distinct from v_out then
      raise exception 'The register changed since the file was checked. Check it again.' using errcode = 'MLEQ4';
    end if;
    foreach v_who in array v_people loop
      perform private.equipment_notice(p_request_id, p_organisation_id, v_who);
    end loop;
    delete from private.equipment_imports e where e.at < now() - interval '2 days';
    insert into private.equipment_imports (request_id, organisation_id, user_id, counts)
    values (p_request_id, p_organisation_id, v_uid, v_out);
  exception when sqlstate 'EQ000' then
    null;
  end;
  return jsonb_build_object('counts', v_out, 'problems', v_problems, 'again', false);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 10. What the screens read
-- ---------------------------------------------------------------------------------------------

create function private.equipment_person_name(p_worker_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select btrim(w.first_name || ' ' || w.last_name) from public.workers w where w.id = p_worker_id $$;

-- Who holds what. p_view: all, people, sites, in_hand, unconfirmed, wrong, leavers, lost, retired. A line
-- manager gets their own team's. The purchase value is never in it.
-- Joined by hash: without statistics the planner expects one worker and one thing, and would pair 1,500
-- with 10,000 row by row. By company too, so no other company's rows are read for it.
create function private.equipment_register(
  p_organisation_id uuid, p_view text, p_kind_id uuid, p_site_id uuid, p_q text, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
set enable_nestloop = off
set jit = off
as $$
declare
  v_scope text := private.equipment_scope(p_organisation_id);
  v_team uuid[] := case when v_scope = 'team' then array(select private.my_reportee_ids()) end;
  v_mine uuid[] := array(select private.my_reportee_ids());
  v_own uuid[] := array(select private.my_identity_worker_ids());
  v_q text := nullif(lower(btrim(p_q)), '');
  v_out jsonb;
begin
  if p_view is null or p_view not in ('all', 'people', 'sites', 'in_hand', 'unconfirmed', 'wrong', 'leavers', 'lost', 'retired') then
    raise exception 'Choose a list.' using errcode = '22023';
  end if;
  with n as materialized (
    select * from private.equipment_now(p_organisation_id, v_team)
  ),
  r as materialized (
    select n.item_id, n.state, n.worker_id, n.site_id, n.condition, n.held, n.last_seq, n.since_on, n.answer, 1 as holders
    from n where not n.counted or p_view <> 'all'
    union all
    -- In the whole list, a thing in numbers is one line: how many are out, with how many people.
    select i.id, 'in_hand', null, null, i.condition, coalesce(sum(n.held), 0)::integer, 0, null, null, count(n.worker_id)::integer
    from public.equipment_items i left join n on n.item_id = i.id
    where i.organisation_id = p_organisation_id and i.counted
      and case when p_view = 'all' then v_team is null or n.item_id is not null
        else p_view = 'in_hand' and v_team is null and not i.stopped end
    group by i.id
  ),
  picked as materialized (
    select r.*, i.counted, i.name, i.tag, i.stopped, k.name as kind, w.first_name, w.last_name, w.staff_id,
      w.status = 'ended' as has_left, w.end_date
    from r
    join public.equipment_items i on i.organisation_id = p_organisation_id and i.id = r.item_id
    join public.equipment_kinds k on k.organisation_id = p_organisation_id and k.id = i.kind_id
    left join public.workers w on w.organisation_id = p_organisation_id and w.id = r.worker_id
    where (p_kind_id is null or i.kind_id = p_kind_id)
      and (p_site_id is null or r.site_id = p_site_id)
      and case p_view
        when 'all' then r.state <> 'retired'
        when 'people' then r.state = 'with_person'
        when 'sites' then r.state = 'at_site'
        when 'in_hand' then r.state = 'in_hand'
        when 'unconfirmed' then r.state = 'with_person' and r.answer is distinct from 'received' and w.status = 'active'
        when 'wrong' then r.answer = 'wrong' and w.status = 'active'
        when 'leavers' then w.status = 'ended'
        when 'lost' then r.state = 'lost'
        else r.state = 'retired' end
      and (v_q is null
        or strpos(lower(concat_ws(' ', k.name, i.name, i.tag)), v_q) > 0
        or strpos(lower(concat_ws(' ', w.first_name, w.last_name, w.staff_id)), v_q) > 0)
  )
  select jsonb_build_object(
    'scope', v_scope,
    'total', (select count(*) from picked),
    'rows', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'item_id', x.item_id, 'kind', x.kind, 'name', x.name, 'tag', x.tag, 'counted', x.counted, 'stopped', x.stopped,
        'state', x.state, 'condition', x.condition, 'quantity', x.held, 'holders', case when x.counted then x.holders end,
        'worker_id', x.worker_id, 'worker', btrim(x.first_name || ' ' || x.last_name), 'staff_id', x.staff_id,
        'left_on', case when x.has_left then x.end_date end, 'has_left', x.has_left, 'site_id', x.site_id, 'since_on', x.since_on,
        'answer', x.answer, 'seen', x.last_seq,
        'can_record', case when x.worker_id is null then v_scope = 'keep'
          else x.worker_id <> all (v_own) and (v_scope = 'keep' or x.worker_id = any (v_mine)) end
      )) order by x.n)
      from (
        select p.*, row_number() over (order by
          case when p_view in ('people', 'unconfirmed', 'wrong', 'leavers') then lower(p.last_name) end,
          case when p_view in ('people', 'unconfirmed', 'wrong', 'leavers') then lower(p.first_name) end,
          case when p_view in ('people', 'unconfirmed', 'wrong', 'leavers') then p.worker_id end,
          case when p_view = 'sites' then p.site_id end,
          lower(p.kind), lower(coalesce(p.tag, p.name)), p.item_id, p.worker_id) as n
        from picked p order by n
        limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
      ) x
    ), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

-- How many are in each list, one line for each thing a person holds.
create function private.equipment_counts(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set enable_nestloop = off
set jit = off
as $$
declare
  v_scope text := private.equipment_scope(p_organisation_id);
begin
  return (
    select jsonb_build_object(
      'people', count(*) filter (where n.state = 'with_person'),
      'sites', count(*) filter (where n.state = 'at_site'),
      'in_hand', count(*) filter (where n.state = 'in_hand') + case when v_scope = 'team' then 0 else (
        select count(*) from public.equipment_items i
        where i.organisation_id = p_organisation_id and i.counted and not i.stopped) end,
      'unconfirmed', count(*) filter (where n.state = 'with_person' and n.answer is distinct from 'received' and w.status = 'active'),
      'wrong', count(*) filter (where n.answer = 'wrong' and w.status = 'active'),
      'leavers', count(*) filter (where w.status = 'ended'),
      'lost', count(*) filter (where n.state = 'lost'),
      'retired', count(*) filter (where n.state = 'retired'),
      'any', exists (select 1 from public.equipment_items i where i.organisation_id = p_organisation_id))
    from private.equipment_now(p_organisation_id,
      case when v_scope = 'team' then array(select private.my_reportee_ids()) end) n
    left join public.workers w on w.organisation_id = p_organisation_id and w.id = n.worker_id
  );
end;
$$;

-- For Home and the morning email: with people who left, and what somebody says is wrong. Never one's own.
create function private.equipment_counts_for(p_organisation_id uuid, p_user_id uuid)
returns table (leavers integer, wrong integer)
language sql
stable
security definer
set search_path = ''
set enable_nestloop = off
set jit = off
as $$
  select count(*) filter (where w.status = 'ended')::integer,
    count(*) filter (where n.answer = 'wrong' and w.status = 'active')::integer
  from private.equipment_now(p_organisation_id, null) n
  join public.workers w on w.organisation_id = p_organisation_id and w.id = n.worker_id
  where n.worker_id not in (select private.identity_worker_ids_for(p_user_id))
$$;

create function private.equipment_to_do(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.equipment_scope(p_organisation_id) <> 'keep' then
    raise exception 'Your role can''t do this with equipment.' using errcode = '42501';
  end if;
  return (select jsonb_build_object('leavers', c.leavers, 'wrong', c.wrong)
    from private.equipment_counts_for(p_organisation_id, private.session_uid()) c);
end;
$$;

-- What can be handed out now, for the giver to pick from: nobody has it. Things in numbers always can.
create function private.equipment_to_give(p_organisation_id uuid, p_q text, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set jit = off
as $$
declare
  v_q text := nullif(lower(btrim(p_q)), '');
begin
  if private.equipment_scope(p_organisation_id) <> 'keep' and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t do this with equipment.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('item_id', x.id, 'kind', x.kind, 'name', x.name, 'tag', x.tag,
      'counted', x.counted, 'condition', x.condition, 'site_id', x.site_id, 'seen', x.seq)) order by x.n)
    from (
      select i.id, k.name as kind, i.name, i.tag, i.counted, coalesce(m.condition, i.condition) as condition, m.site_id,
        coalesce(m.seq, 0) as seq, row_number() over (order by lower(k.name), lower(coalesce(i.tag, i.name)), i.id) as n
      from public.equipment_items i
      join public.equipment_kinds k on k.id = i.kind_id
      left join lateral (
        select l.* from public.equipment_movements l where not i.counted and l.item_id = i.id order by l.seq desc limit 1
      ) m on true
      where i.organisation_id = p_organisation_id and not i.stopped
        and (i.counted or coalesce(m.state, 'in_hand') in ('in_hand', 'at_site'))
        and (v_q is null or strpos(lower(concat_ws(' ', k.name, i.name, i.tag)), v_q) > 0)
      order by n limit least(greatest(coalesce(p_limit, 20), 1), 50)
    ) x
  ), '[]'::jsonb);
end;
$$;

-- Lines of history as every screen shows them, newest first.
create function private.equipment_lines(
  p_organisation_id uuid, p_item_id uuid, p_worker_id uuid, p_team uuid[], p_limit integer, p_own boolean
)
returns jsonb
language sql
stable
security definer
set search_path = ''
set jit = off
as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'id', m.id, 'kind', m.kind, 'item_id', m.item_id, 'item', m.item_label, 'quantity', m.quantity,
    'worker_id', m.worker_id, 'worker', private.equipment_person_name(m.worker_id), 'site_id', m.site_id,
    'condition', m.condition, 'happened_on', m.happened_on, 'recorded_at', m.created_at, 
    -- Why a mistake was undone may name somebody else: managers read it, the person it is about doesn't,
    -- on a manager's screen either.
    'reason', case when not (m.kind = 'corrected' and (p_own or m.worker_id in (select private.my_identity_worker_ids())))
      then m.reason end,
    'by', (select p.full_name from public.profiles p where p.user_id = m.recorded_by),
    -- For a correction, what it took back; for a line taken back, that it was.
    'corrects', (select u.kind from public.equipment_movements u where u.id = m.corrects_id),
    'undone', exists (select 1 from public.equipment_movements c where c.corrects_id = m.id),
    'answers', (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('answer', c.answer, 'how', c.how,
        'wrong_reason', c.wrong_reason, 'note', c.note, 'at', c.created_at, 'called', c.item_label, 'document', c.document_id is not null)) order by c.created_at)
      from public.equipment_confirmations c where c.movement_id = m.id)
  )) order by m.created_at desc, m.seq desc), '[]'::jsonb)
  from (
    select l.* from public.equipment_movements l
    where l.organisation_id = p_organisation_id
      and (p_item_id is null or l.item_id = p_item_id)
      and (p_worker_id is null or l.worker_id = p_worker_id)
      and (p_team is null or l.worker_id = any (p_team))
    order by l.created_at desc, l.seq desc limit p_limit
  ) m
$$;

-- What one person holds, and what they had.
create function private.person_equipment(p_organisation_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set jit = off
as $$
declare
  v_scope text := private.equipment_scope(p_organisation_id);
  v_team boolean := p_worker_id in (select private.my_reportee_ids());
  v_own boolean := p_worker_id in (select private.my_identity_worker_ids());
  v_uid uuid := private.session_uid();
  v_worker public.workers;
begin
  select w.* into v_worker from public.workers w where w.organisation_id = p_organisation_id and w.id = p_worker_id;
  if v_worker.id is null or (v_scope = 'team' and not v_team) then
    raise exception 'That person wasn''t found.' using errcode = 'MLEQ2';
  end if;
  return jsonb_build_object(
    'own', v_own, 'has_left', v_worker.status = 'ended', 'most', 50,
    'can_record', not v_own and (v_scope = 'keep' or v_team),
    'held', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'item_id', n.item_id, 'kind', k.name, 'name', i.name, 'tag', i.tag, 'counted', n.counted, 'quantity', n.held,
        'condition', n.condition, 'since_on', n.since_on, 'seen', n.last_seq, 'answer', n.answer,
        'movement_id', o.id, 'wrong_reason', a.wrong_reason, 'note', a.note, 'how', r.how,
        -- Whoever gave it never says they signed for it; and not while the person says it is wrong.
        'can_paper', o.id is not null and o.recorded_by <> v_uid and o.answer is null,
        'confirmed_as', o.confirmed_as,
        'can_undo', not v_own and (v_scope = 'keep' or (v_team and s.recorded_by = private.session_uid()))
      )) order by lower(k.name), lower(coalesce(i.tag, i.name)))
      from private.equipment_now(p_organisation_id, array[p_worker_id]) n
      join public.equipment_items i on i.id = n.item_id
      join public.equipment_kinds k on k.id = i.kind_id
      left join public.equipment_movements l on l.item_id = n.item_id and l.seq = n.last_seq
      left join public.equipment_movements s on s.item_id = n.item_id and s.seq = l.stands_seq
      -- The hand-over still to be settled, a "wrong" one first; one with a tag has only one.
      left join lateral (
        select g.id, g.recorded_by, x.answer, (
          select c.item_label from public.equipment_confirmations c
          where c.movement_id = g.id and c.answer = 'received' and x.answer is null
          order by c.created_at desc limit 1) as confirmed_as
        from public.equipment_movements g
        cross join lateral (select private.equipment_answer(g.id, private.equipment_label(i)) as answer) x
        where g.item_id = n.item_id and g.worker_id = p_worker_id and g.kind = 'given' and g.seq + 0 >= n.since_seq
          and not exists (select 1 from public.equipment_movements u where u.corrects_id = g.id)
          and x.answer is distinct from 'received'
        order by (x.answer = 'wrong') desc nulls last, g.seq limit 1) o on true
      left join lateral (
        select c.wrong_reason, c.note from public.equipment_confirmations c
        where c.movement_id = o.id and o.answer = 'wrong' and c.answer = 'wrong'
        order by c.created_at desc limit 1) a on true
      left join lateral (
        select c.how from public.equipment_confirmations c
        where c.movement_id = n.movement_id and n.answer = 'received' and c.answer = 'received'
        order by (c.how = 'app') desc limit 1) r on true
    ), '[]'::jsonb),
    'lines', private.equipment_lines(p_organisation_id, null, p_worker_id, null, 100, false)
  );
end;
$$;

-- One item: where it is and its history. A line manager opens one that is free or with their team, and
-- reads the lines about their team.
create function private.equipment_item(p_organisation_id uuid, p_item_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set jit = off
as $$
declare
  v_scope text := private.equipment_scope(p_organisation_id);
  v_team uuid[] := case when v_scope = 'team' then array(select private.my_reportee_ids()) end;
  v_item public.equipment_items;
  v_last public.equipment_movements;
  v_stands public.equipment_movements;
  v_since public.equipment_movements;
  v_holder public.workers;
  v_can boolean;
  v_out integer;
  v_people integer;
  v_confirmed integer;
  v_holders jsonb;
begin
  select i.* into v_item from public.equipment_items i where i.organisation_id = p_organisation_id and i.id = p_item_id;
  if not v_item.counted then
    select m.* into v_last from public.equipment_movements m where m.item_id = v_item.id order by m.seq desc limit 1;
    select m.* into v_stands from public.equipment_movements m where m.item_id = v_item.id and m.seq = v_last.stands_seq;
    select m.* into v_since from public.equipment_movements m where m.item_id = v_item.id and m.seq = v_last.since_seq;
    if v_last.state = 'with_person' then
      select w.* into v_holder from public.workers w where w.id = v_last.worker_id;
    end if;
  end if;
  if v_item.id is null or (v_team is not null and not v_item.counted
    and coalesce(v_last.state, 'in_hand') not in ('in_hand', 'at_site')
    and not coalesce(v_holder.id = any (v_team), false)
    -- What their own team lost, too: their undo is there.
    and not coalesce(v_last.state = 'lost' and v_stands.worker_id = any (v_team), false)) then
    raise exception 'That item wasn''t found.' using errcode = 'MLEQ2';
  end if;
  -- Not what is with them, nor what they lost.
  v_can := coalesce(v_holder.id, case when v_last.state = 'lost' then v_stands.worker_id end)
    not in (select private.my_identity_worker_ids());
  v_can := coalesce(v_can, true);
  if v_item.counted then
    select coalesce(sum(h.held), 0), count(*), count(*) filter (where h.answer = 'received'),
      coalesce(jsonb_agg(jsonb_build_object('worker_id', h.id, 'worker', h.name, 'staff_id', h.staff_id,
        'quantity', h.held, 'has_left', h.has_left, 'answer', h.answer) order by h.n) filter (where h.n <= 200), '[]'::jsonb)
    into v_out, v_people, v_confirmed, v_holders
    from (
      select w.id, btrim(w.first_name || ' ' || w.last_name) as name, w.staff_id, n.held, n.answer,
        w.status = 'ended' as has_left, row_number() over (order by lower(w.last_name), lower(w.first_name), w.id) as n
      from private.equipment_now(p_organisation_id, v_team, v_item.id) n
      -- "is not distinct from" leaves only the person's own index: without statistics it would pair every
      -- holder with everyone in the company.
      join public.workers w on w.organisation_id is not distinct from p_organisation_id and w.id = n.worker_id
    ) h;
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'item_id', v_item.id, 'kind_id', v_item.kind_id,
    'kind', (select k.name from public.equipment_kinds k where k.id = v_item.kind_id),
    'name', v_item.name, 'tag', v_item.tag, 'counted', v_item.counted, 'stopped', v_item.stopped,
    'state', coalesce(v_last.state, 'in_hand'), 'condition', coalesce(v_last.condition, v_item.condition),
    'seen', coalesce(v_last.seq, 0), 'site_id', v_last.site_id, 'since_on', v_since.happened_on,
    'worker_id', v_holder.id, 'worker', btrim(v_holder.first_name || ' ' || v_holder.last_name), 'staff_id', v_holder.staff_id,
    'has_left', v_holder.status = 'ended',
    'answer', case when v_holder.id is not null then
      private.equipment_answer(v_since.id, private.equipment_label(v_item)) end,
    -- For the note beside the form that renames it: whoever confirmed it is asked again.
    'asks_again', case when v_item.counted then v_confirmed > 0 else v_holder.id is not null and
      private.equipment_answer(v_since.id, private.equipment_label(v_item)) = 'received' end,
    -- In numbers: how many are out, with how many people, and the first 200 of them.
    'out', v_out, 'people', v_people,
    -- Finance who is somebody's line manager records for their team only.
    'can_keep', v_scope = 'keep',
    'can_record', v_can and (v_scope = 'keep' or (private.is_line_manager_in(p_organisation_id)
      and coalesce(v_last.state, 'in_hand') <> 'lost'
      and (v_holder.id is null or v_holder.id in (select private.my_reportee_ids())))),
    'can_undo', v_stands.id is not null
      and coalesce(v_stands.worker_id not in (select private.my_identity_worker_ids()), true)
      and (v_scope = 'keep' or (v_stands.recorded_by = private.session_uid()
        and v_stands.worker_id in (select private.my_reportee_ids()))),
    'holders', v_holders,
    'lines', private.equipment_lines(p_organisation_id, v_item.id, null, v_team, 200, false)
  ));
end;
$$;

-- The note on the leaving screens and the final-pay form: what these people still hold. Information only.
create function private.equipment_held_by(p_organisation_id uuid, p_worker_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set jit = off
as $$
declare
  v_scope text := private.equipment_scope(p_organisation_id);
begin
  if coalesce(cardinality(p_worker_ids), 0) not between 1 and 500 then
    raise exception 'Ask about 1 to 500 people.' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('worker_id', n.worker_id, 'item', private.equipment_label(i), 'quantity', n.held)
      order by n.worker_id, private.equipment_label(i))
    from private.equipment_now(p_organisation_id, p_worker_ids) n
    join public.equipment_items i on i.id = n.item_id
    where v_scope <> 'team' or n.worker_id in (select private.my_reportee_ids())
  ), '[]'::jsonb);
end;
$$;

-- The person's own, while they work here: what they hold, what they are asked about, and what was recorded.
create function private.my_equipment(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set jit = off
as $$
declare
  v_worker uuid;
  v_uid uuid := private.session_uid();
begin
  perform private.assert_section_on(p_organisation_id, 'equipment');
  v_worker := private.my_worker_in(p_organisation_id);
  return jsonb_build_object(
    'held', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('item_id', n.item_id, 'kind', k.name, 'name', i.name, 'tag', i.tag,
        'quantity', n.held, 'condition', n.condition, 'since_on', n.since_on, 'answer', n.answer,
        -- Each hand-over they haven't confirmed themselves.
        'to_answer', (
          select jsonb_agg(jsonb_build_object('movement_id', g.id, 'quantity', g.quantity, 'on', g.happened_on,
            'by', (select p.full_name from public.profiles p where p.user_id = g.recorded_by),
            'said_wrong', x.answer is not distinct from 'wrong',
            -- A manager says they signed a form: settled, but theirs to say otherwise.
            'on_paper', x.answer is not distinct from 'received',
            'confirmed_as', case when x.answer is null then (
              select c.item_label from public.equipment_confirmations c
              where c.movement_id = g.id and c.answer = 'received' order by c.created_at desc limit 1) end,
            'mine', g.recorded_by = v_uid) order by g.seq)
          from public.equipment_movements g
          cross join lateral (select private.equipment_label(i) as label) y
          cross join lateral (select private.equipment_answer(g.id, y.label) as answer) x
          where g.item_id = n.item_id and g.worker_id = v_worker and g.kind = 'given' and g.seq + 0 >= n.since_seq
            and not exists (select 1 from public.equipment_movements u where u.corrects_id = g.id)
            and (x.answer is distinct from 'received' or not exists (
              select 1 from public.equipment_confirmations c
              where c.movement_id = g.id and c.how = 'app' and c.answer = 'received' and c.item_label = y.label
                and c.kind_id = i.kind_id)))
      )) order by lower(k.name), lower(coalesce(i.tag, i.name)))
      from private.equipment_now(p_organisation_id, array[v_worker]) n
      join public.equipment_items i on i.id = n.item_id
      join public.equipment_kinds k on k.id = i.kind_id
    ), '[]'::jsonb),
    'lines', private.equipment_lines(p_organisation_id, null, v_worker, null, 50, true)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 11. Public wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.save_equipment_kind(p_organisation_id uuid, p_name text, p_counted boolean default false, p_kind_id uuid default null)
returns uuid language sql set search_path = ''
as $$ select private.save_equipment_kind(p_organisation_id, p_kind_id, p_name, p_counted) $$;
create function public.archive_equipment_kind(p_organisation_id uuid, p_kind_id uuid, p_archive boolean)
returns void language sql set search_path = ''
as $$ select private.archive_equipment_kind(p_organisation_id, p_kind_id, p_archive) $$;
create function public.save_equipment_item(
  p_organisation_id uuid, p_kind_id uuid, p_name text default null, p_tag text default null, p_condition text default null,
  p_item_id uuid default null
)
returns uuid language sql set search_path = ''
as $$ select private.save_equipment_item(p_organisation_id, p_item_id, p_kind_id, p_name, p_tag, p_condition) $$;
create function public.stop_equipment_item(p_organisation_id uuid, p_item_id uuid, p_stop boolean)
returns void language sql set search_path = ''
as $$ select private.stop_equipment_item(p_organisation_id, p_item_id, p_stop) $$;
create function public.set_equipment_value(p_organisation_id uuid, p_item_id uuid, p_value_kobo bigint default null)
returns void language sql set search_path = ''
as $$ select private.set_equipment_value(p_organisation_id, p_item_id, p_value_kobo) $$;
create function public.record_equipment(
  p_organisation_id uuid, p_action text, p_items jsonb, p_request_id uuid, p_worker_id uuid default null,
  p_site_id uuid default null, p_condition text default null, p_happened_on date default null, p_reason text default null
)
returns jsonb language sql set search_path = ''
as $$ select private.record_equipment(p_organisation_id, p_action, p_items, p_worker_id, p_site_id, p_condition,
  p_happened_on, p_reason, p_request_id) $$;
create function public.undo_equipment(
  p_organisation_id uuid, p_item_id uuid, p_seen integer, p_reason text, p_worker_id uuid default null
)
returns void language sql set search_path = ''
as $$ select private.undo_equipment(p_organisation_id, p_item_id, p_worker_id, p_seen, p_reason) $$;
create function public.answer_equipment(
  p_organisation_id uuid, p_movement_id uuid, p_received boolean, p_wrong_reason text default null, p_note text default null
)
returns void language sql set search_path = ''
as $$ select private.answer_equipment(p_organisation_id, p_movement_id, p_received, p_wrong_reason, p_note) $$;
create function public.equipment_signed_on_paper(p_organisation_id uuid, p_movement_id uuid, p_document_id uuid default null)
returns void language sql set search_path = ''
as $$ select private.equipment_signed_on_paper(p_organisation_id, p_movement_id, p_document_id) $$;
create function public.import_equipment(
  p_organisation_id uuid, p_rows jsonb, p_request_id uuid, p_save boolean default false, p_expected jsonb default null
)
returns jsonb language sql set search_path = ''
as $$ select private.import_equipment(p_organisation_id, p_rows, p_save, p_expected, p_request_id) $$;
create function public.equipment_register(
  p_organisation_id uuid, p_view text, p_kind_id uuid default null, p_site_id uuid default null, p_q text default null,
  p_limit integer default 50, p_offset integer default 0
)
returns jsonb language sql stable set search_path = ''
as $$ select private.equipment_register(p_organisation_id, p_view, p_kind_id, p_site_id, p_q, p_limit, p_offset) $$;
create function public.equipment_counts(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.equipment_counts(p_organisation_id) $$;
create function public.equipment_to_do(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.equipment_to_do(p_organisation_id) $$;
create function public.equipment_to_give(p_organisation_id uuid, p_q text default null, p_limit integer default 20)
returns jsonb language sql stable set search_path = ''
as $$ select private.equipment_to_give(p_organisation_id, p_q, p_limit) $$;
create function public.person_equipment(p_organisation_id uuid, p_worker_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.person_equipment(p_organisation_id, p_worker_id) $$;
create function public.equipment_item(p_organisation_id uuid, p_item_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.equipment_item(p_organisation_id, p_item_id) $$;
create function public.equipment_held_by(p_organisation_id uuid, p_worker_ids uuid[])
returns jsonb language sql stable set search_path = ''
as $$ select private.equipment_held_by(p_organisation_id, p_worker_ids) $$;
create function public.my_equipment(p_organisation_id uuid)
returns jsonb language sql stable set search_path = ''
as $$ select private.my_equipment(p_organisation_id) $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array[
    'save_equipment_kind', 'archive_equipment_kind', 'save_equipment_item', 'stop_equipment_item', 'set_equipment_value',
    'record_equipment', 'undo_equipment', 'answer_equipment', 'equipment_signed_on_paper', 'import_equipment',
    'equipment_register', 'equipment_counts', 'equipment_to_do', 'equipment_to_give', 'person_equipment', 'equipment_item',
    'equipment_held_by', 'my_equipment'
  ];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname ~ 'equipment'
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- 12. The switch, the morning email and the change history
-- ---------------------------------------------------------------------------------------------

do $patch$
begin
  perform private.patch_once('private.set_staff_part(uuid, text, boolean)'::regprocedure,
    $l$  perform private.log_audit_impl($l$,
    $l$  if p_part = 'equipment' and p_enabled then -- 2.4
    perform private.seed_equipment_kinds(p_organisation_id, private.session_uid());
  end if;
  perform private.log_audit_impl($l$);

  perform private.patch_once(
    'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure,
    $l$  if 'worker_invites' = any (v_keys) then$l$,
    $l$  -- 2.4. Counts only.
  if 'equipment' = any (v_keys) and not private.section_off(p_organisation_id, 'equipment')
    and v_m.packs::text[] && array['owner', 'hr', 'admin', 'ops_manager']
    and not private.member_area_hidden(p_organisation_id, p_user_id, 'people') then
    select v_out || jsonb_build_object('equipment_leavers', c.leavers, 'equipment_wrong', c.wrong) into v_out
    from private.equipment_counts_for(p_organisation_id, p_user_id) c;
  end if;

  if 'worker_invites' = any (v_keys) then$l$);

  -- Why a mistake was undone may name whoever it was meant for, so a person's copy has the line without it.
  -- (The table's own column: src/server/data-export/worker-export.ts.)
  perform private.patch_once('private.data_export_worker_audit(uuid, timestamptz, uuid, integer)'::regprocedure,
    $l$         case when a.action in (select e.name from private.audit_app_events e) then null else a.reason end,$l$,
    $l$         case when a.action in (select e.name from private.audit_app_events e)
           or a.action = 'equipment.corrected' then null else a.reason end, -- 2.4$l$);

  -- The starting kinds, like the starting document types, are the app's own: the switch is the news.
  perform private.patch_once(
    'public.change_history(uuid, date, date, uuid, uuid, text, text, boolean, timestamptz, uuid, integer)'::regprocedure,
    $l$l.action <> 'document_types.insert'$l$,
    $l$l.action <> all (array['document_types.insert', 'equipment_kinds.insert']) /* 2.4 */$l$);
end;
$patch$;

insert into private.audit_rules (scope, name, areas, admin_reads, kind, staff_part) values
  ('part', 'equipment_kinds', '{people}', true, 'people', 'equipment'),
  ('part', 'equipment_items', '{people}', true, 'people', 'equipment'),
  -- What an item cost: not an admin's on screen either.
  ('part', 'equipment_values', '{people}', false, 'people', 'equipment'),
  ('part', 'equipment_movements', '{people}', true, 'people', 'equipment'),
  ('part', 'equipment_confirmations', '{people}', true, 'people', 'equipment');
insert into private.audit_database_events (name)
select 'equipment.' || n from unnest(array[
  'given', 'returned', 'moved', 'lost', 'found', 'damaged', 'retired', 'corrected', 'received', 'said_wrong', 'signed_on_paper'
]) n;

drop function private.patch_once(regprocedure, text, text);
