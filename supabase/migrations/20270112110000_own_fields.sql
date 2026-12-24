-- Phase 12 wave 2, slice 2.5: your own fields and the org chart (docs/PHASE_12_WAVE_2.md 2.5).
--
-- 1. public.person_fields: extra details the company chose to keep about its people (short text,
--    number, date, yes or no, or a choice from a list), each open to managers or HR only. A field is
--    archived, never deleted; its kind is fixed once it is used.
-- 2. public.person_field_values: insert-only. The newest row (by seq) of a person and field counts;
--    null means it was cleared.
-- 3. Information only: no pay, tax, leave, rota or access rule reads them. tests/rls/own-fields.test.ts
--    fails when any function, view or policy other than this slice's own names these tables.
-- 4. No field can hold a NIN, BVN, bank account or pension number, in a value, a choice or its name:
--    table checks, so every writer is refused, the secret key too.
-- 5. HR-only: the field and its values are readable by the owner, a super admin and HR alone (nobody
--    but an owner reads their own). The change log never has a value, nor the name of an HR-only field,
--    nor whom an HR-only answer is about: only that one was written.
-- 6. Nobody fills in their own, owners included. Never through Lira.
-- 7. org_chart: who reports to whom, 500 a page: names, job titles and departments, nothing else.
-- 8. public.commit_import_batch and public.log_audit are patched in place, from whatever definition
--    is in force (the lines marked "2.5").
--
-- Refusals: MLOF0 through Lira; MLOF1 history kept as written; MLOF2 the field's name; MLOF3 the
-- field's settings or a limit; MLOF4 its kind is fixed; MLOF5 the value; MLOF6 one's own record;
-- MLOF7 the field isn't available; MLOF8 an HR-only field with answers can't be opened; MLOF9 a
-- choice somebody has; MLOFA the answer changed since it was read.

-- ---------------------------------------------------------------------------------------------
-- 1. What a value and a name may hold
-- ---------------------------------------------------------------------------------------------

-- The digits of every script (Unicode 17, Adlam and N'Ko among them) as 0 to 9. private.has_personal_number knows Latin, full-width and
-- Arabic digits; a value typed in another script is read the same way here.
create function private.person_field_digits(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select (
    select coalesce(string_agg(coalesce((
      select (ascii(c.ch) - z)::text
      from unnest(array[
        1632, 1776, 1984, 2406, 2534, 2662, 2790, 2918, 3046, 3174, 3302, 3430, 3558, 3664,
        3792, 3872, 4160, 4240, 6112, 6160, 6470, 6608, 6784, 6800, 6992, 7088, 7232, 7248,
        42528, 43216, 43264, 43472, 43504, 43600, 44016, 66720, 68912, 68928, 69734, 69872,
        69942, 70096, 70384, 70736, 70864, 71248, 71360, 71376, 71386, 71472, 71904, 72016,
        72688, 72784, 73040, 73120, 73184, 73552, 90416, 92768, 92864, 93008, 93552, 123200,
        123632, 124144, 124401, 125264
      ]) as z
      where ascii(c.ch) between z and z + 9
    ), c.ch), '' order by c.n), '')
    from regexp_split_to_table(normalize(p_text, NFKC), '') with ordinality as c (ch, n)
  )
$$;

-- Ten or more digits in a row once everything but letters and digits is left out (NIN and BVN have
-- 11, a bank account 10, an RSA PIN 12 after PEN). A date with a time ("2026-12-23 10:30") is read as
-- one, not as 12 digits. Digits with letters between them are not caught: it stops a mistake, not
-- somebody set on it.
create function private.person_field_has_number(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  -- Plain text needs no more than this; anything else takes the long way round.
  select case when v.t !~ '[^\x01-\x7f]'
    then regexp_replace(v.t, '[^a-zA-Z0-9]', '', 'g') ~ '[0-9]{10}'
    else private.has_personal_number(v.t) end
  from (
    select case when d.t ~ ':' then regexp_replace(d.t,
      '\m((19|20)[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])|(0?[1-9]|[12][0-9]|3[01])/(0?[1-9]|1[0-2])/(19|20)[0-9]{2})[ T]([01]?[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?\M',
      ' x ', 'g') else d.t end as t
    from (
      select case when p_text !~ '[^\x01-\x7f]' then p_text
        else private.person_field_digits(p_text) end as t
    ) d
  ) v
$$;

-- One line of plain text: spaces collapsed, ends trimmed. Null when it holds control or invisible
-- characters.
create function private.person_field_line(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_text !~ '[^\x20-\x7e]' then btrim(regexp_replace(p_text, ' +', ' ', 'g'))
    when v.t ~ '[[:cntrl:]]'
    or v.t ~ '[\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]'
    then null else v.t end
  from (
    select btrim(regexp_replace(normalize(coalesce(p_text, ''), NFKC),
      '[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+', ' ', 'g')) as t
  ) v
$$;

-- Whether a field's name asks for a number that has its own encrypted place (or a secret). Accents
-- are dropped, letters of other scripts that look Latin are read as Latin, and N.I.N, N1N and B V N
-- are read as the words they are, and so is one at the end of another word (staffBVN). Everyday names
-- that only share a word (pin badge, food bank, bank of hours), and words that end in "nin" by nature
-- (Benin, melanin), are let through. No ordinary word ends in "bvn".
create function private.person_field_name_blocked(p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(bool_or(
    v.t ~ '(^|[^a-z])n[^a-z]*i[^a-z]*n[^a-z]*s?([^a-z]|$)'
    or v.t ~ '(^|[^a-z])b[^a-z]*v[^a-z]*n[^a-z]*s?([^a-z]|$)'
    or v.t ~ '(^|[^a-z])r[^a-z]*s[^a-z]*a([^a-z]|$)'
    or v.t ~ '(^|[^a-z])p[^a-z]*i[^a-z]*n[^a-z]*s?([^a-z]|$)'
    or v.t ~ '(nin|bvn)s?([^a-z]|$)'
    or v.t ~ '^[^a-z]*((the|my|their|staff|employee|salary|pay)[^a-z]+)?(account|accounts|acct|accts)[^a-z]*$'
    or v.t ~ '(^|[^a-z])(ninnumber|bvnnumber|ninno|bvnno|rsapin|nuban|nubans|pencom|pfa|bank|banks|pension|pensions|cvv|password|passwords|passcode)([^a-z]|$)'
    or v.t ~ '(^|[^a-z])acc?(oun)?t[^a-z]*(no|nos|num|number|numbers|detail|details)([^a-z]|$)'
    or v.t ~ '(^|[^a-z])national[^a-z]*(id|identity|identification)([^a-z]|$)'
    or v.t ~ '(^|[^a-z])bank(account|acct|name|number|no|details|verification)'
    or v.t ~ '(^|[^a-z])(retirement[^a-z]*savings|sort[^a-z]*code|card[^a-z]*(no|num|number))([^a-z]|$)'
  ), false)
  from (
    select regexp_replace(n.t,
      '(^|[^a-z])(pin[^a-z]+badges?|badge[^a-z]+pins?|(food|power|blood)[^a-z]+banks?|banks?[^a-z]+of[^a-z]+hours|benin|melanin|serotonin|melatonin|calcitonin|tannin|lignin|saponin|rennin|lenin|kalinin)(?![a-z])',
      '\1-', 'g') as t
    from (
    select f.t from (
      select translate(
        lower(regexp_replace(normalize(coalesce(p_name, ''), NFKD), '[\u0300-\u036f]', '', 'g')),
        'авеікмнорстухѕјαβεικνορτυχ', 'abeikmhopctyxsjabeiknoptux'
      ) as t
    ) f
    union all
    select translate(lower(normalize(coalesce(p_name, ''), NFKC)), '10|!', 'ioii')
    ) n
  ) v
$$;

-- A field's name as it may be kept: tidy, 1 to 60 characters, no number in it, and not asking for a
-- personal number.
create function private.person_field_name_ok(p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_name = private.person_field_line(p_name)
      and char_length(p_name) between 1 and 60
      and p_name ~ '[[:alpha:]]'
      and not private.person_field_has_number(p_name)
      and not private.person_field_name_blocked(p_name),
    false)
$$;

create function private.person_field_choices_ok(p_choices text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(cardinality(p_choices), 0) between 1 and 50
    and (
      select bool_and(
        coalesce(c = private.person_field_line(c), false)
          and char_length(c) between 1 and 60 and not private.person_field_has_number(c))
        and count(distinct lower(c)) = count(*)
      from unnest(p_choices) as c
    )
$$;

-- One header for one field: "Uniform size" and "uniform-size" are the same column in a file.
create function private.person_field_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(lower(p_name), '[[:space:]_-]+', '_', 'g')
$$;

-- What was typed, checked for the field's kind: the value to keep (null: nothing, so it is cleared),
-- or what is wrong with it. The one parser: forms and files both come through here.
create function private.person_field_parse(
  p_kind text, p_choices text[], p_raw text, out value text, out problem text
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := private.person_field_line(p_raw);
  v_parts text[];
  v_date date;
begin
  if p_kind = 'date' then
    -- A spreadsheet's date with a time: the day is what is kept.
    v_text := regexp_replace(v_text, '[ T][0-9]{1,2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?$', '');
  end if;
  if v_text is null then
    problem := 'Use plain text on one line.';
    return;
  end if;
  if v_text = '' then
    return;
  end if;
  if private.person_field_has_number(v_text) then
    problem := 'This looks like a personal number (10 digits or more). A NIN, BVN, bank account or pension number has its own protected place.';
    return;
  end if;
  if p_kind = 'text' then
    if char_length(v_text) > 200 then
      problem := 'Keep it to 200 characters.';
      return;
    end if;
    value := v_text;
  elsif p_kind = 'number' then
    v_text := replace(replace(v_text, ',', ''), ' ', '');
    if v_text !~ '^-?[0-9]{1,9}(\.[0-9]{1,4})?$'
      or char_length(regexp_replace(v_text, '[^0-9]', '', 'g')) > 9 then
      problem := 'Use a number of up to 9 digits.';
      return;
    end if;
    value := trim_scale(v_text::numeric)::text;
  elsif p_kind = 'date' then
    if v_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      v_parts := string_to_array(v_text, '-');
    elsif v_text ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$' then
      v_parts := array[split_part(v_text, '/', 3), split_part(v_text, '/', 2), split_part(v_text, '/', 1)];
    end if;
    begin
      v_date := make_date(v_parts[1]::integer, v_parts[2]::integer, v_parts[3]::integer);
    exception when others then
      v_date := null;
    end;
    if v_date is null or v_date not between '1900-01-01' and '2100-12-31' then
      problem := 'Use a date, for example 31/01/2027.';
      return;
    end if;
    value := to_char(v_date, 'YYYY-MM-DD');
  elsif p_kind = 'yes_no' then
    value := case
      when lower(v_text) in ('yes', 'y', 'true') then 'Yes'
      when lower(v_text) in ('no', 'n', 'false') then 'No'
    end;
    if value is null then
      problem := 'Use Yes or No.';
    end if;
  elsif p_kind = 'choice' then
    select c into value from unnest(p_choices) as c where lower(c) = lower(v_text);
    if value is null then
      problem := 'Choose one from the list: '
        || array_to_string(p_choices[1:6], ', ')
        || case when cardinality(p_choices) > 6 then ' and others.' else '.' end;
    end if;
  else
    problem := 'This field can''t be filled in.';
  end if;
end;
$$;

revoke all on function private.person_field_digits(text) from public, anon, authenticated;
revoke all on function private.person_field_has_number(text) from public, anon, authenticated;
revoke all on function private.person_field_line(text) from public, anon, authenticated;
revoke all on function private.person_field_name_blocked(text) from public, anon, authenticated;
revoke all on function private.person_field_name_ok(text) from public, anon, authenticated;
revoke all on function private.person_field_choices_ok(text[]) from public, anon, authenticated;
revoke all on function private.person_field_key(text) from public, anon, authenticated;
revoke all on function private.person_field_parse(text, text[], text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. The tables
-- ---------------------------------------------------------------------------------------------

create table public.person_fields (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null constraint person_fields_name check (private.person_field_name_ok(name)),
  kind text not null
    constraint person_fields_kind check (kind in ('text', 'number', 'date', 'yes_no', 'choice')),
  choices text[] constraint person_fields_choices check (
    case when kind = 'choice' then private.person_field_choices_ok(choices) else choices is null end
  ),
  -- 'open': managers who may see the person, and the person. 'hr': owner, super admin and HR only.
  visibility text not null
    constraint person_fields_visibility check (visibility in ('open', 'hr')),
  -- Never an HR-only field: a filter puts the answer in the page's address, so in the browser's history
  -- and in links people share.
  is_filter boolean not null default false
    constraint person_fields_filter check (not is_filter or visibility = 'open'),
  position integer not null default 0,
  archived_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint person_fields_organisation_id_id_key unique (organisation_id, id)
);

create unique index person_fields_name_key
  on public.person_fields (organisation_id, private.person_field_key(name)) where archived_at is null;

comment on table public.person_fields is
  'The company''s own fields about its people (slice 2.5). Information only: no pay, tax, leave, rota or access rule reads them. Archived, never deleted. Written only by save_person_field and set_person_field_order.';

create table public.person_field_values (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  field_id uuid not null,
  -- The newest seq of a person and field counts.
  seq bigint generated always as identity,
  -- Null: cleared.
  value text constraint person_field_values_value check (
    value is null
    or (char_length(value) between 1 and 200 and not private.person_field_has_number(value))
  ),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint person_field_values_organisation_id_id_key unique (organisation_id, id),
  constraint person_field_values_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint person_field_values_field_fkey foreign key (organisation_id, field_id)
    references public.person_fields (organisation_id, id)
);

create index person_field_values_worker_idx
  on public.person_field_values (organisation_id, worker_id, field_id, seq desc);
create index person_field_values_field_idx
  on public.person_field_values (organisation_id, field_id, worker_id, seq desc);

comment on table public.person_field_values is
  'What the company''s own fields say about each person (slice 2.5). Insert-only: the newest row of a person and field counts, null when cleared. Written only by save_person_field_values.';

create function private.person_fields_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A field is archived, never deleted.' using errcode = 'MLOF1';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;
  if new.id <> old.id or new.organisation_id <> old.organisation_id
    or new.created_by <> old.created_by or new.created_at <> old.created_at then
    raise exception 'That part of a field never changes.' using errcode = 'MLOF1';
  end if;
  -- For every writer: a used field keeps its kind, and one with HR-only answers stays HR only.
  if (new.kind <> old.kind or (new.visibility = 'open' and old.visibility = 'hr'))
    and exists (
      select 1 from public.person_field_values v
      where v.organisation_id = old.organisation_id and v.field_id = old.id
    ) then
    if new.kind <> old.kind then
      raise exception 'This field already has answers, so its kind is fixed.' using errcode = 'MLOF4';
    end if;
    raise exception 'This HR-only field already has answers, so managers can''t be shown it.'
      using errcode = 'MLOF8';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create function private.person_field_values_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'What was written about a person is kept. Add a change instead.'
      using errcode = 'MLOF1';
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function private.person_fields_guard() from public, anon, authenticated;
revoke all on function private.person_field_values_guard() from public, anon, authenticated;

create trigger person_fields_stamp before insert or update on public.person_fields
  for each row execute function private.person_fields_guard();
create trigger person_fields_guard before delete on public.person_fields
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.person_fields_guard();
create trigger person_fields_no_truncate before truncate on public.person_fields
  for each statement execute function private.append_only_no_truncate();
create trigger person_field_values_stamp before insert or update on public.person_field_values
  for each row execute function private.person_field_values_guard();
create trigger person_field_values_guard before delete on public.person_field_values
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.person_field_values_guard();
create trigger person_field_values_no_truncate before truncate on public.person_field_values
  for each statement execute function private.append_only_no_truncate();
alter table public.person_fields enable always trigger person_fields_stamp;
alter table public.person_fields enable always trigger person_fields_guard;
alter table public.person_fields enable always trigger person_fields_no_truncate;
alter table public.person_field_values enable always trigger person_field_values_stamp;
alter table public.person_field_values enable always trigger person_field_values_guard;
alter table public.person_field_values enable always trigger person_field_values_no_truncate;

-- ---------------------------------------------------------------------------------------------
-- 3. Who reads them
-- ---------------------------------------------------------------------------------------------

-- The open fields of the caller's companies, read once a statement by the policy below.
create function private.open_person_field_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.id
  from public.person_fields f
  where f.visibility = 'open'
    and f.organisation_id in (
      select m.organisation_id from public.memberships m
      where m.user_id = (select private.session_uid())
    )
$$;

revoke all on function private.open_person_field_ids() from public, anon;
grant execute on function private.open_person_field_ids() to authenticated, service_role;

alter table public.person_fields enable row level security;
create policy person_fields_select on public.person_fields
  for select to authenticated
  using (
    organisation_id in (select private.role_org_ids(array['owner', 'hr']))
    or (
      visibility = 'open'
      and organisation_id in (
        select private.role_org_ids(array['admin', 'ops_manager', 'line_manager']))
    )
  );
create policy person_fields_area on public.person_fields as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));

alter table public.person_field_values enable row level security;
create policy person_field_values_select on public.person_field_values
  for select to authenticated
  using (
    (
      organisation_id in (select private.role_org_ids(array['owner', 'hr']))
      or (
        field_id in (select private.open_person_field_ids())
        and (
          organisation_id in (select private.role_org_ids(array['admin', 'ops_manager']))
          or (
            organisation_id in (select private.role_org_ids(array['line_manager']))
            and worker_id in (select private.my_reportee_ids())
          )
        )
      )
    )
    -- What HR keeps about somebody in HR is not theirs to open here; an owner may.
    and (
      field_id in (select private.open_person_field_ids())
      or organisation_id in (select private.role_org_ids(array['owner']))
      or worker_id not in (select private.my_identity_worker_ids())
    )
  );
create policy person_field_values_area on public.person_field_values as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(array['people'])));

revoke all on table public.person_fields from anon, authenticated, service_role;
revoke all on table public.person_field_values from anon, authenticated, service_role;
grant select on table public.person_fields to authenticated, service_role;
grant select on table public.person_field_values to authenticated, service_role;

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values
  ('person_fields', '{people}', '{people}', null, false, null),
  ('person_field_values', '{people}', '{people}', null, false, null);

create trigger person_fields_area_ins after insert on public.person_fields
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger person_fields_area_upd after update on public.person_fields
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger person_fields_area_del after delete on public.person_fields
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
create trigger person_field_values_area_ins after insert on public.person_field_values
  referencing new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger person_field_values_area_upd after update on public.person_field_values
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.area_write_guard();
create trigger person_field_values_area_del after delete on public.person_field_values
  referencing old table as old_rows
  for each statement when (not private.deleting_company())
  execute function private.area_write_guard();
alter table public.person_fields enable always trigger person_fields_area_ins;
alter table public.person_fields enable always trigger person_fields_area_upd;
alter table public.person_fields enable always trigger person_fields_area_del;
alter table public.person_field_values enable always trigger person_field_values_area_ins;
alter table public.person_field_values enable always trigger person_field_values_area_upd;
alter table public.person_field_values enable always trigger person_field_values_area_del;

-- What each person's fields say now, as the caller may read them: {person: {field: value}}. One JSON
-- value, so a long list isn't cut at the API's 1,000 rows.
create function public.person_field_current(
  p_organisation_id uuid, p_worker_ids uuid[] default null, p_field_ids uuid[] default null
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(p.worker_id, p.answers), '{}'::jsonb)
  from (
    select l.worker_id, jsonb_object_agg(l.field_id, l.value) as answers
    from (
      select distinct on (v.worker_id, v.field_id) v.worker_id, v.field_id, v.value
      from public.person_field_values v
      where v.organisation_id = p_organisation_id
        and (p_worker_ids is null or v.worker_id = any (p_worker_ids))
        and (p_field_ids is null or v.field_id = any (p_field_ids))
      order by v.worker_id, v.field_id, v.seq desc
    ) l
    where l.value is not null
    group by l.worker_id
  ) p
$$;

revoke all on function public.person_field_current(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.person_field_current(uuid, uuid[], uuid[]) to authenticated, service_role;

-- One person's open fields, for Lira: never an HR-only one, whoever asks.
create function public.person_open_fields(p_organisation_id uuid, p_worker_id uuid)
returns table (name text, value text)
language sql
stable
set search_path = ''
as $$
  select f.name, l.value
  from public.person_fields f
  cross join lateral (
    select v.value from public.person_field_values v
    where v.organisation_id = f.organisation_id and v.worker_id = p_worker_id and v.field_id = f.id
    order by v.seq desc
    limit 1
  ) l
  where f.organisation_id = p_organisation_id and f.visibility = 'open' and f.archived_at is null
    and l.value is not null
  order by f.position, f.name
$$;

revoke all on function public.person_open_fields(uuid, uuid) from public, anon;
grant execute on function public.person_open_fields(uuid, uuid) to authenticated, service_role;

-- The worker app: one's own open fields, read only.
create function private.my_person_fields(p_organisation_id uuid)
returns table (name text, kind text, value text)
language sql
stable
security definer
set search_path = ''
as $$
  select f.name, f.kind, l.value
  from public.workers w
  join public.person_fields f on f.organisation_id = w.organisation_id
  cross join lateral (
    select v.value from public.person_field_values v
    where v.organisation_id = w.organisation_id and v.worker_id = w.id and v.field_id = f.id
    order by v.seq desc
    limit 1
  ) l
  where w.organisation_id = p_organisation_id and w.status <> 'ended'
    and w.id in (select private.my_worker_ids())
    and f.visibility = 'open' and f.archived_at is null and l.value is not null
  order by f.position, f.name
$$;

create function public.my_person_fields(p_organisation_id uuid)
returns table (name text, kind text, value text)
language sql
stable
set search_path = ''
as $$
  select * from private.my_person_fields(p_organisation_id)
$$;

revoke all on function private.my_person_fields(uuid) from public, anon;
revoke all on function public.my_person_fields(uuid) from public, anon;
grant execute on function private.my_person_fields(uuid) to authenticated, service_role;
grant execute on function public.my_person_fields(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. Setting fields up
-- ---------------------------------------------------------------------------------------------

-- Who may, for a field that managers see or an HR-only one, after the checks every change makes.
create function private.assert_person_field_editor(p_organisation_id uuid, p_hr boolean)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.from_lira_card() then
    raise exception 'Your own fields are changed on screen, not through Lira.' using errcode = 'MLOF0';
  end if;
  if private.session_uid() is null or p_organisation_id is null or not private.has_role(
    p_organisation_id,
    case when p_hr then array['owner', 'hr'] else array['owner', 'admin', 'hr'] end
  ) then
    raise exception 'Your role can''t change these fields.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['people']);
end;
$$;

revoke all on function private.assert_person_field_editor(uuid, boolean) from public, anon, authenticated;

-- Adds a field (p_field_id null), or changes, archives or brings one back.
create function private.save_person_field(
  p_organisation_id uuid, p_field_id uuid, p_name text, p_kind text, p_choices text[],
  p_visibility text, p_is_filter boolean, p_archived boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.person_fields;
  v_id uuid := coalesce(p_field_id, gen_random_uuid());
  v_name text := private.person_field_line(p_name);
  v_choices text[];
  v_active integer;
  v_filters integer;
  v_total integer;
  v_taken text;
  v_people integer;
  v_hidden boolean;
  v_owner boolean;
  -- Turning an open field HR only takes its filter off.
  v_filter boolean := coalesce(p_is_filter, false);
begin
  perform private.assert_person_field_editor(p_organisation_id, p_visibility is distinct from 'open');
  v_owner := private.has_role(p_organisation_id, array['owner']);
  perform pg_advisory_xact_lock(hashtextextended('person_fields:' || p_organisation_id::text, 0));
  if p_field_id is not null then
    select f.* into v_old from public.person_fields f
    where f.organisation_id = p_organisation_id and f.id = p_field_id;
    -- An HR-only field isn't there for an admin.
    if v_old.id is null or (v_old.visibility = 'hr'
      and not private.has_role(p_organisation_id, array['owner', 'hr'])) then
      raise exception 'That field isn''t available.' using errcode = 'MLOF7';
    end if;
  end if;

  if v_name is null or char_length(v_name) not between 1 and 60 or v_name !~ '[[:alpha:]]' then
    raise exception 'Give the field a name of up to 60 characters.' using errcode = 'MLOF2';
  end if;
  if not private.person_field_name_ok(v_name) then
    raise exception 'A NIN, BVN, bank account, pension number, PIN or password can''t be kept in a field of your own. Those numbers have their own protected place on the person''s page.'
      using errcode = 'MLOF2';
  end if;
  if p_kind is null or p_kind not in ('text', 'number', 'date', 'yes_no', 'choice')
    or p_visibility is null or p_visibility not in ('open', 'hr') then
    raise exception 'Choose a kind, and who sees it.' using errcode = 'MLOF3';
  end if;
  if p_visibility = 'hr' and v_filter then
    if v_old.visibility is distinct from 'open' then
      raise exception 'The People list can''t be filtered by an HR-only field: the answer would be in the page''s address.'
        using errcode = 'MLOF3';
    end if;
    v_filter := false;
  end if;
  if p_kind = 'choice' then
    select array_agg(x.c order by x.n) into v_choices from (
      select private.person_field_line(c) as c, n from unnest(p_choices) with ordinality as u (c, n)
    ) x where x.c is distinct from '';
    if not private.person_field_choices_ok(v_choices) then
      raise exception 'Give 1 to 50 different choices of up to 60 characters each, with no personal numbers in them.'
        using errcode = 'MLOF3';
    end if;
  end if;

  if v_old.kind = 'choice' and p_kind = 'choice' then
    select x.value, count(*) into v_taken, v_people
    from (
      select distinct on (v.worker_id) v.value
      from public.person_field_values v
      where v.organisation_id = p_organisation_id and v.field_id = p_field_id
        -- An HR-only answer about the person asking, which they may not see, is neither counted nor
        -- hinted at: it doesn't stop the change, and stays as it was written.
        and (
          v_old.visibility = 'open' or v_owner
          or v.worker_id not in (select private.my_identity_worker_ids())
        )
      order by v.worker_id, v.seq desc
    ) x
    where x.value is not null and not x.value = any (v_choices)
    group by x.value order by x.value limit 1;
    if v_taken is not null then
      raise exception '% % "%". Change that first, or keep the choice.', v_people,
        case when v_people = 1 then 'person has' else 'people have' end, v_taken
        using errcode = 'MLOF9';
    end if;
  end if;

  select count(*) filter (where f.archived_at is null and f.id <> v_id),
    count(*) filter (where f.archived_at is null and f.is_filter and f.id <> v_id),
    count(*) filter (where f.id <> v_id)
  into v_active, v_filters, v_total
  from public.person_fields f where f.organisation_id = p_organisation_id;
  if not coalesce(p_archived, false) then
    if v_active >= 30 then
      raise exception 'A company can have 30 fields of its own. Archive one first.' using errcode = 'MLOF3';
    end if;
    if v_filter and v_filters >= 5 then
      raise exception 'Up to 5 fields can be filters. Take one off first.' using errcode = 'MLOF3';
    end if;
    if exists (
      select 1 from public.person_fields f
      where f.organisation_id = p_organisation_id and f.id <> v_id and f.archived_at is null
        and private.person_field_key(f.name) = private.person_field_key(v_name)
    ) then
      raise exception 'That name is already used. Choose another.' using errcode = 'MLOF2';
    end if;
  end if;

  if v_old.id is null then
    if v_total >= 200 then
      raise exception 'A company can have 200 fields, archived ones included. Bring an archived one back instead.'
        using errcode = 'MLOF3';
    end if;
    insert into public.person_fields (
      id, organisation_id, name, kind, choices, visibility, is_filter, position, created_by
    ) values (
      v_id, p_organisation_id, v_name, p_kind, v_choices, p_visibility, v_filter,
      coalesce((select max(f.position) from public.person_fields f
        where f.organisation_id = p_organisation_id), 0) + 1,
      private.session_uid()
    );
  else
    update public.person_fields f
    set name = v_name, kind = p_kind, choices = v_choices, visibility = p_visibility,
      is_filter = v_filter,
      archived_at = case when coalesce(p_archived, false) then coalesce(f.archived_at, clock_timestamp()) end
    where f.organisation_id = p_organisation_id and f.id = p_field_id;
  end if;

  -- Admins read the change log, so an HR-only field is named in it nowhere.
  v_hidden := p_visibility = 'hr' or coalesce(v_old.visibility = 'hr', false);
  perform private.log_audit_impl(
    p_organisation_id, 'person_fields.set_up', 'person_fields', v_id,
    case when v_old.id is null then null
      when v_hidden then jsonb_build_object(
        'visibility', v_old.visibility, 'archived', v_old.archived_at is not null)
      else jsonb_build_object('name', v_old.name, 'kind', v_old.kind, 'visibility', v_old.visibility,
        'choices', cardinality(v_old.choices), 'filter', v_old.is_filter,
        'archived', v_old.archived_at is not null) end,
    case when v_hidden then jsonb_build_object(
        'visibility', p_visibility, 'archived', coalesce(p_archived, false))
      else jsonb_build_object('name', v_name, 'kind', p_kind, 'visibility', p_visibility,
        'choices', cardinality(v_choices), 'filter', v_filter,
        'archived', coalesce(p_archived, false)) end,
    null
  );
  return v_id;
end;
$$;

create function public.save_person_field(
  p_organisation_id uuid, p_field_id uuid, p_name text, p_kind text, p_choices text[],
  p_visibility text, p_is_filter boolean, p_archived boolean default false
)
returns uuid
language sql
set search_path = ''
as $$
  select private.save_person_field(
    p_organisation_id, p_field_id, p_name, p_kind, p_choices, p_visibility, p_is_filter, p_archived
  )
$$;

-- The order fields show in: the ones named swap places among themselves, so an admin's order never
-- moves (or shows) an HR-only field.
create function private.set_person_field_order(p_organisation_id uuid, p_field_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_found integer;
begin
  perform private.assert_person_field_editor(p_organisation_id, false);
  perform pg_advisory_xact_lock(hashtextextended('person_fields:' || p_organisation_id::text, 0));
  select count(*) into v_found from public.person_fields f
  where f.organisation_id = p_organisation_id and f.id = any (p_field_ids) and f.archived_at is null
    and (f.visibility = 'open' or private.has_role(p_organisation_id, array['owner', 'hr']));
  if v_found = 0 or v_found <> cardinality(p_field_ids) then
    raise exception 'That field isn''t available.' using errcode = 'MLOF7';
  end if;
  update public.person_fields f
  set position = s.position
  from (
    select u.id, p.position
    from unnest(p_field_ids) with ordinality as u (id, n)
    join (
      select f2.position, row_number() over (order by f2.position, f2.id) as n
      from public.person_fields f2
      where f2.organisation_id = p_organisation_id and f2.id = any (p_field_ids)
    ) p on p.n = u.n
  ) s
  where f.organisation_id = p_organisation_id and f.id = s.id and f.position <> s.position;
  perform private.log_audit_impl(p_organisation_id, 'person_fields.ordered', 'person_fields', null,
    null, jsonb_build_object('fields', v_found), null);
end;
$$;

create function public.set_person_field_order(p_organisation_id uuid, p_field_ids uuid[])
returns void
language sql
set search_path = ''
as $$
  select private.set_person_field_order(p_organisation_id, p_field_ids)
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Filling them in
-- ---------------------------------------------------------------------------------------------

-- p_rows: [{"worker_id": …, "values": {"<field>": "what was typed", …}, "was": {"<field>": "…"}}], at
-- most 5,000 people (as many as the people import takes); a null or blank value clears. "was" is what
-- the person saving saw: an answer that has changed since refuses the lot (MLOFA). It is left out only
-- for people who are new. Only what changes is written. All or
-- nothing: a value that can't be kept refuses the lot (MLOF5). p_dry_run writes nothing and says what
-- is wrong and what would change instead: {"people", "changes", "problems": [{"row", "field_id",
-- "message"}], "cells": [{"row", "field_id", "was", "becomes"}]}, rows counted from 1; a row there may
-- have no worker yet (a new employee in a file).
create function private.save_person_field_values(
  p_organisation_id uuid, p_rows jsonb, p_dry_run boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dry boolean := coalesce(p_dry_run, false);
  -- Read once: it checks the session, and an insert would ask again for every row.
  v_uid uuid := private.session_uid();
  v_hr boolean;
  v_own uuid[];
  v_problems jsonb;
  v_cells jsonb;
  v_people integer;
  v_changes integer;
  v_names jsonb;
  v_open_people integer;
  v_open_changes integer;
  v_moved boolean;
begin
  perform private.assert_person_field_editor(p_organisation_id, false);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 5000
    or exists (
      select 1 from jsonb_array_elements(p_rows) as r (j)
      where jsonb_typeof(r.j -> 'values') is distinct from 'object'
        or (not v_dry and r.j ->> 'worker_id' is null)
    ) then
    raise exception 'Fill in between 1 and 5,000 people at a time.' using errcode = '22023';
  end if;
  v_hr := private.has_role(p_organisation_id, array['owner', 'hr']);
  -- One at a time a company, so what is compared with stays true, and no field is archived midway.
  perform pg_advisory_xact_lock(hashtextextended('person_fields:' || p_organisation_id::text, 0));

  if exists (
    select 1 from jsonb_array_elements(p_rows) as r (j)
    where r.j ->> 'worker_id' is not null and not exists (
      select 1 from public.workers w
      where w.organisation_id = p_organisation_id and w.id = (r.j ->> 'worker_id')::uuid
    )
  ) or (
    select count(r.j ->> 'worker_id') <> count(distinct (r.j ->> 'worker_id')::uuid)
    from jsonb_array_elements(p_rows) as r (j)
  ) then
    raise exception 'Someone here wasn''t found, or is named twice.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from (
      select distinct k.field_id
      from jsonb_array_elements(p_rows) as r (j), jsonb_object_keys(r.j -> 'values') as k (field_id)
    ) named
    where not exists (
      select 1 from public.person_fields f
      where f.organisation_id = p_organisation_id and f.id::text = named.field_id
        and f.archived_at is null and (f.visibility = 'open' or v_hr)
    )
  ) then
    raise exception 'That field isn''t available.' using errcode = 'MLOF7';
  end if;
  v_own := array(select private.my_identity_worker_ids());
  if exists (
    select 1 from jsonb_array_elements(p_rows) as r (j) where (r.j ->> 'worker_id')::uuid = any (v_own)
  ) then
    raise exception 'This is your own record, so someone else must fill it in.' using errcode = 'MLOF6';
  end if;

  with typed as materialized (
    select r.n, (r.j ->> 'worker_id')::uuid as worker_id, c.field_id::uuid as field_id,
      coalesce(c.raw, '') as raw, coalesce(r.j -> 'was', '{}'::jsonb) ? c.field_id as compared,
      nullif(r.j -> 'was' ->> c.field_id, '') as seen
    from jsonb_array_elements(p_rows) with ordinality as r (j, n)
    cross join lateral jsonb_each_text(r.j -> 'values') as c (field_id, raw)
  ),
  -- The same answer is worked out once, however many people have it.
  parsed as materialized (
    select t.field_id, t.raw, f.name, f.position, f.visibility, p.value, p.problem
    from (select distinct x.field_id, x.raw from typed x) t
    join public.person_fields f on f.organisation_id = p_organisation_id and f.id = t.field_id
    cross join lateral private.person_field_parse(f.kind, f.choices, t.raw) p
  ),
  cells as materialized (
    select t.n, t.worker_id, t.field_id, p.name, p.position, p.visibility, p.value, p.problem,
      w.value as before,
      p.problem is null and p.value is distinct from w.value as changes,
      t.compared and t.seen is distinct from w.value as moved
    from typed t
    join parsed p on p.field_id = t.field_id and p.raw = t.raw
    -- One look-up an answer, so a second save of the same people is as quick as the first.
    left join lateral (
      select v.value from public.person_field_values v
      where v.organisation_id = p_organisation_id and v.worker_id = t.worker_id
        and v.field_id = t.field_id
      order by v.seq desc
      limit 1
    ) w on true
  )
  select
    coalesce(jsonb_agg(jsonb_build_object('row', c.n, 'field_id', c.field_id, 'message', c.problem)
      order by c.n, c.position) filter (where c.problem is not null), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object('row', c.n, 'worker_id', c.worker_id, 'field_id', c.field_id,
      'was', c.before, 'becomes', c.value) order by c.n, c.position) filter (where c.changes), '[]'::jsonb),
    count(distinct c.n) filter (where c.changes),
    count(*) filter (where c.changes),
    coalesce(jsonb_agg(distinct c.name) filter (where c.changes and c.visibility = 'open'), '[]'::jsonb),
    count(distinct c.n) filter (where c.changes and c.visibility = 'open'),
    count(*) filter (where c.changes and c.visibility = 'open'),
    coalesce(bool_or(c.moved), false)
  into v_problems, v_cells, v_people, v_changes, v_names, v_open_people, v_open_changes, v_moved
  from cells c;

  if v_dry then
    return jsonb_build_object(
      'people', v_people, 'changes', v_changes, 'problems', v_problems, 'cells', v_cells);
  end if;
  if v_moved then
    raise exception 'Somebody else changed this while you had it open. Open it again, then save.'
      using errcode = 'MLOFA';
  end if;
  if v_problems <> '[]'::jsonb then
    raise exception '%', (
      select f.name || ': ' || (v_problems -> 0 ->> 'message') from public.person_fields f
      where f.organisation_id = p_organisation_id and f.id = (v_problems -> 0 ->> 'field_id')::uuid
    ) using errcode = 'MLOF5';
  end if;

  if v_changes > 0 then
    insert into public.person_field_values (organisation_id, worker_id, field_id, value, created_by)
    select p_organisation_id, c.worker_id, c.field_id, c.becomes, v_uid
    from jsonb_to_recordset(v_cells) as c (worker_id uuid, field_id uuid, becomes text);
    -- One row a save for the open fields, with their names and no answer. Admins read the change log,
    -- so it says nothing about HR-only fields. Those get a row of their own that names no person, no
    -- field and no number; who wrote what about whom is in the answers' own history, for those who may
    -- read them.
    if v_open_changes > 0 then
      perform private.log_audit_impl(
        p_organisation_id, 'person_fields.filled_in',
        case when jsonb_array_length(p_rows) = 1 then 'workers' else 'person_field_values' end,
        case when jsonb_array_length(p_rows) = 1 then (p_rows -> 0 ->> 'worker_id')::uuid end,
        null,
        jsonb_build_object('people', v_open_people, 'changes', v_open_changes, 'fields', v_names),
        null
      );
    end if;
    if v_open_changes < v_changes then
      perform private.log_audit_impl(
        p_organisation_id, 'person_fields.hr_only_filled_in', 'person_field_values', null,
        null, null, null);
    end if;
  end if;
  return jsonb_build_object('people', v_people, 'changes', v_changes, 'problems', v_problems);
end;
$$;

create function public.save_person_field_values(
  p_organisation_id uuid, p_rows jsonb, p_dry_run boolean default false
)
returns jsonb
language sql
set search_path = ''
as $$
  select private.save_person_field_values(p_organisation_id, p_rows, p_dry_run)
$$;

revoke all on function private.save_person_field(uuid, uuid, text, text, text[], text, boolean, boolean) from public, anon;
revoke all on function public.save_person_field(uuid, uuid, text, text, text[], text, boolean, boolean) from public, anon;
revoke all on function private.set_person_field_order(uuid, uuid[]) from public, anon;
revoke all on function public.set_person_field_order(uuid, uuid[]) from public, anon;
revoke all on function private.save_person_field_values(uuid, jsonb, boolean) from public, anon;
revoke all on function public.save_person_field_values(uuid, jsonb, boolean) from public, anon;
grant execute on function private.save_person_field(uuid, uuid, text, text, text[], text, boolean, boolean) to authenticated;
grant execute on function public.save_person_field(uuid, uuid, text, text, text[], text, boolean, boolean) to authenticated;
grant execute on function private.set_person_field_order(uuid, uuid[]) to authenticated;
grant execute on function public.set_person_field_order(uuid, uuid[]) to authenticated;
grant execute on function private.save_person_field_values(uuid, jsonb, boolean) to authenticated;
grant execute on function public.save_person_field_values(uuid, jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. The org chart
-- ---------------------------------------------------------------------------------------------

-- Who works here now, and the chart id of who each reports to: "w:…" an employee, "m:…" a manager who
-- isn't on the employee list. A line manager who has left is no line manager.
create function private.org_chart_people(p_organisation_id uuid)
returns table (id uuid, name text, title text, department text, parent text)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, btrim(w.first_name || ' ' || w.last_name), w.job_title, d.name,
    case
      when lw.id is not null then 'w:' || lw.id
      when mw.id is not null then case when mw.id <> w.id then 'w:' || mw.id end
      when m.id is not null then 'm:' || m.id
    end
  from public.workers w
  left join public.departments d on d.organisation_id = w.organisation_id and d.id = w.department_id
  left join public.workers lw on lw.organisation_id = w.organisation_id
    and lw.id = w.line_manager_worker_id and lw.status <> 'ended'
  left join public.memberships m on m.organisation_id = w.organisation_id
    and m.id = w.line_manager_membership_id
  left join public.workers mw on mw.organisation_id = m.organisation_id and mw.id = m.worker_id
    and mw.status <> 'ended'
  where w.organisation_id = p_organisation_id and w.status <> 'ended'
$$;

revoke all on function private.org_chart_people(uuid) from public, anon, authenticated;

-- One page (at most 500) of who reports to whom: {"scope", "me", "total", "rows": [{"id", "name",
-- "title", "department", "parent"}], "next"}. Names, job titles and departments, nothing else.
-- Owner, super admin, admin, HR and ops managers see everyone ("all"), and by name the managers off the
-- employee list whom people report to. A line manager ("team") sees the people who report to them,
-- themselves, and by name alone the people above them.
create function private.org_chart(p_organisation_id uuid, p_after text, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_all boolean;
  v_me text;
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 500);
begin
  if v_uid is null or p_organisation_id is null or not private.has_role(
    p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager', 'line_manager']) then
    raise exception 'The org chart is for managers.' using errcode = '42501';
  end if;
  perform private.assert_any_area_visible(p_organisation_id, array['people']);
  v_all := private.has_role(p_organisation_id, array['owner', 'admin', 'hr', 'ops_manager']);
  select coalesce('w:' || w.id, 'm:' || m.id) into v_me
  from public.memberships m
  left join public.workers w on w.organisation_id = m.organisation_id and w.id = m.worker_id
    and w.status <> 'ended'
  where m.organisation_id = p_organisation_id and m.user_id = v_uid;

  return (
    with recursive people as materialized (
      select 'w:' || p.id as id, p.id as worker_id, p.name, p.title, p.department, p.parent
      from private.org_chart_people(p_organisation_id) p
    ),
    -- Up from the caller, one manager at a time; union drops a loop.
    above as (
      select p.parent as id from people p where p.id = v_me and not v_all and p.parent is not null
      union
      select p.parent from above a join people p on p.id = a.id where p.parent is not null
    ),
    team as materialized (
      select p.id from people p
      where not v_all and p.worker_id in (select private.my_reportee_ids())
    ),
    nodes as materialized (
      select p.id, p.name,
        case when full_row then p.title end as title,
        case when full_row then p.department end as department,
        p.parent
      from (
        select x.*, v_all or x.id = v_me or x.id in (select t.id from team t) as full_row from people x
      ) p
      where p.full_row or p.id in (select a.id from above a)
      union all
      select 'm:' || m.id, coalesce(nullif(btrim(f.full_name), ''), 'A manager'), null, null, null
      from public.memberships m
      left join public.profiles f on f.user_id = m.user_id
      where m.organisation_id = p_organisation_id
        and case when v_all then 'm:' || m.id in (select p.parent from people p)
          else 'm:' || m.id = v_me or 'm:' || m.id in (select a.id from above a) end
    ),
    page as materialized (
      select n.* from nodes n
      where p_after is null or n.id collate "C" > p_after collate "C"
      order by n.id collate "C"
      limit v_limit
    )
    select jsonb_build_object(
      'scope', case when v_all then 'all' else 'team' end,
      'me', v_me,
      'total', (select count(*) from nodes),
      'rows', coalesce((select jsonb_agg(to_jsonb(g) order by g.id collate "C") from page g), '[]'::jsonb),
      'next', case when (select count(*) from page) = v_limit
        then (select max(g.id collate "C") from page g) end
    )
  );
end;
$$;

create function public.org_chart(
  p_organisation_id uuid, p_after text default null, p_limit integer default 500
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.org_chart(p_organisation_id, p_after, p_limit)
$$;

revoke all on function private.org_chart(uuid, text, integer) from public, anon;
revoke all on function public.org_chart(uuid, text, integer) from public, anon;
grant execute on function private.org_chart(uuid, text, integer) to authenticated;
grant execute on function public.org_chart(uuid, text, integer) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. The people import, and the change log's reserved events
-- ---------------------------------------------------------------------------------------------

do $patch$
declare
  v_step record;
  v_def text;
begin
  for v_step in
    select * from (values
      ('public.commit_import_batch(uuid, uuid, jsonb)'::regprocedure,
        E'  v_bank_saved integer := 0;\nbegin',
        E'  v_bank_saved integer := 0;\n  v_own_fields jsonb[] := ''{}''; -- 2.5\nbegin'),
      ('public.commit_import_batch(uuid, uuid, jsonb)'::regprocedure,
        E'    v_created := v_created + 1;\n  end loop;\n',
        E'    if jsonb_typeof(v_item -> ''own_fields'') = ''object'' then -- 2.5\n'
          || E'      v_own_fields := v_own_fields || jsonb_build_object(\n'
          || E'        ''worker_id'', v_worker_id, ''values'', v_item -> ''own_fields'');\n'
          || E'    end if;\n'
          || E'    v_created := v_created + 1;\n  end loop;\n'
          || E'  -- 2.5: the company''s own fields, with every check of filling them in on screen. A\n'
          || E'  -- Lira card''s import is sent without them, and is refused here if it isn''t (MLOF0).\n'
          || E'  if cardinality(v_own_fields) > 0 then\n'
          || E'    perform public.save_person_field_values(p_organisation_id, to_jsonb(v_own_fields));\n'
          || E'  end if;\n'),
      ('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
        E'  or p_action = ''billing.payment_confirmed'' -- 13.8\n',
        E'  or p_action = ''billing.payment_confirmed'' -- 13.8\n'
          || E'  or p_action like ''person\\_fields.%'' -- 2.5\n')
    ) as s (fn, was, becomes)
  loop
    v_def := pg_get_functiondef(v_step.fn);
    if length(v_def) - length(replace(v_def, v_step.was, '')) <> length(v_step.was) then
      raise exception 'Slice 2.5: % isn''t as expected, so it wasn''t changed.', v_step.fn;
    end if;
    execute replace(v_def, v_step.was, v_step.becomes);
  end loop;
end;
$patch$;
