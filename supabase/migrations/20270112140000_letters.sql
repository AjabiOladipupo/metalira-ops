-- Slice 2.2a (docs/PHASE_12_WAVE_2.md "2.2 Letters, signing and policies"): letters and policies for people
-- already in the app, read and signed after signing in. Off until a company turns Letters on (2.1's switch).
--
-- What a person signed is fixed for good:
--   letters           who, which template version, who signed for the company. Only the status moves on.
--   letter_contents   the filled-in text and its fingerprint, set when it is sent; and the fingerprints of
--                     the PDF they were shown and of the signed copy, each recorded once.
--   letter_signatures one row a letter: the answer, the typed name, when, and both fingerprints.
-- A change of template is a new version and touches nothing sent.
--
-- Who reads the text: the person, an owner, and a super admin or HR (never on their own record). Admins and
-- ops managers send read-and-confirm letters that aren't private, see who has read those, and learn nothing
-- of a private letter. Nobody writes to these tables but the functions here.
--
-- Signing needs the server's word that the PIN or password was typed again just now, for that letter and
-- that session (private.letter_checks). The database can't check a PIN itself: its pepper is the server's.
--
-- Lira: may list who hasn't signed and remind them (section 11). Everything else refuses it (MLLT0).
--
-- For 2.2b (job offers by link): everything after sending takes a letter, not a role. Only my_letter,
-- sign_letter, confirm_letter and decline_letter know that the reader is a signed-in employee.
--
-- Error codes: MLLT0 never through Lira; MLLT1 history is never edited or deleted; MLLT2 not found or not
-- open for that any more; MLLT3 the text or the people can't be sent; MLLT4 a detail is missing; MLLT5 it
-- changed since it was looked at; MLLT6 the PDF; MLLT7 the PIN, password or name; MLLT8 the "Signed letters"
-- type; MLLT9 a limit; MLLTA one's own record.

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

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

create function private.letters_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card()
    or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Letters are written, sent, opened and signed on screen, not through Lira.' using errcode = 'MLLT0';
  end if;
end;
$$;

create function private.letters_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Letters are kept as they were: nothing here is edited or deleted.' using errcode = 'MLLT1';
end;
$$;

-- A detail as it goes into a letter: one line, and without the braces that mark a blank.
create function private.letter_clean(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$ select nullif(btrim(regexp_replace(translate(normalize(p_text, NFC), '{}<>', ''), '[\s\x01-\x1f\x7f-\x9f]+', ' ', 'g')), '') $$;

-- The first thing in a text the letters' PDF can't print, by name: "☐ (U+2610)", "a hidden character
-- (U+202E)". Null when it all prints. The one list of what does: tests/unit/pdf/font-letters.test.ts reads it
-- from here and checks every character against every font file the PDFs embed.
-- An accent on its own goes only on a letter, with at most one below and one above, as the fonts have them.
create function private.letter_unprintable(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
      when x.c ~ '^[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffc]'
        or ascii(x.c) between 917504 and 921599 then 'a hidden character ('
      else x.c || ' (' end || (
        select string_agg('U+' || case when ascii(k) > 65535 then upper(to_hex(ascii(k))) else upper(lpad(to_hex(ascii(k)), 4, '0')) end, ' ' order by n)
        from regexp_split_to_table(x.c, '') with ordinality q(k, n)) || ')'
  from (
    select coalesce(
      (regexp_match(t.n, '[^\n -~\u00a0-\u00ac\u00ae-\u0148\u014a-\u01c3\u01c5-\u0254\u0256-\u027b\u02b9-\u02dd\u0300-\u0304\u0307\u0308\u030c\u0323\u0329\u1e00-\u1e9b\u1ea0-\u1eff\u2010-\u2027\u2030-\u2055\u2070\u2074-\u208e\u20a0-\u20af\u20b1-\u20b5\u20b8-\u20ba\u20bc-\u20bf\u2116\u2122\u2150-\u215f\u2190-\u2193\u2212\u2248\u2260\u2264\u2265\u25a0\u25a1\u25cf\u2713]'))[1],
      (select m[1] from regexp_matches(t.n, '(.?[\u0300-\u036f]+)', 'g') m
        where normalize(m[1], NFD) !~ '^[A-Za-zƁƊƘƳɓɗƙƴ][\u0323\u0329]?[\u0300-\u0304\u0307\u0308\u030c]?$' limit 1)) as c
    from (select normalize(p_text, NFC) as n) t
  ) x where x.c is not null
$$;

create function private.letter_naira(p_kobo bigint, p_currency text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_currency = 'NGN' then '₦' else p_currency || ' ' end
    || to_char(p_kobo / 100, 'FM999,999,999,999,990')
    || case when p_kobo % 100 = 0 then '' else '.' || lpad((p_kobo % 100)::text, 2, '0') end
$$;

-- An amount of money typed into a text: "₦150,000", "N150000", "NGN: 5000", "150k", "150 000", "five thousand
-- naira". It would rather take a long number for an amount than miss one.
create function private.letter_has_figure(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    t.x ~* '(₦|\mngn|\mnaira|\mn)\s*[:=]?\s*[0-9]' or t.x ~ '#[0-9]'
    or t.x ~* '[0-9]\s*(naira|ngn|kobo|k|thousand|million|m)\M'
    or t.x ~ '[0-9]{1,3}([, ][0-9]{3})+' or t.x ~ '[0-9]{5,}'
    or t.x ~* '\m(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)\M[a-z ,-]{0,80}\mnaira\M', false)
  from (select normalize(p_text, NFKC) as x) t
$$;

-- The blanks a letter can have, and those nobody can be missing: a policy uses only these, so it always
-- goes out, to somebody who joins later too.
create function private.letter_blanks(p_kind text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['full_name', 'first_name', 'staff_id', 'company_name', 'letter_date', 'signed_by']
    || case when p_kind = 'sign' then array['job_title', 'department', 'start_date', 'line_manager', 'pay',
      'company_address'] else '{}' end
$$;

create function private.letter_blanks_in(p_body text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(distinct m[1] order by m[1]), '{}')
  from regexp_matches(p_body, '\{\{([a-z_]+)\}\}', 'g') m
$$;

-- What the company calls each blank, for a sentence about a missing one: "has no job title", "has no job
-- title a PDF can show: it has ☐ (U+2610)".
create function private.letter_blank_name(p_blank text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case split_part(p_blank, '|', 1) when 'pay' then 'pay rate' when 'company_address' then 'company address'
    when 'full_name' then 'name' else replace(split_part(p_blank, '|', 1), '_', ' ') end
    || case when p_blank like '%|%' then ' a PDF can show: it has ' || substr(p_blank, strpos(p_blank, '|') + 1) else '' end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('staff-letters', 'staff-letters', false, 10485760, array['application/pdf'])
on conflict (id) do update
set public = excluded.public, file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.letter_templates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  name text not null
    constraint letter_templates_name_text check (
      name = btrim(name) and char_length(name) between 1 and 80
      and name !~ '[\x01-\x1f\x7f-\x9f<>{}]' and name !~* '(://|www\.)'
      and not private.has_personal_number(name) and not private.letter_has_figure(name)
    ),
  kind text not null constraint letter_templates_kind_value check (kind in ('sign', 'confirm')),
  -- Only an owner, a super admin and HR know of its letters.
  private boolean not null default true,
  -- An employment contract: shown beside the date the written statement of terms is due (L2.18).
  is_contract boolean not null default false,
  status text not null default 'active'
    constraint letter_templates_status_value check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint letter_templates_organisation_id_id_key unique (organisation_id, id),
  constraint letter_templates_contract check (not is_contract or (kind = 'sign' and private))
);
create unique index letter_templates_active_name_key
  on public.letter_templates (organisation_id, lower(name)) where status = 'active';
comment on table public.letter_templates is
  'Letters a company writes once and sends to many (slice 2.2a). Written by save_letter_template and archive_letter_template: owner, super admin, HR. Archived, never deleted.';

create table public.letter_template_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  template_id uuid not null,
  version integer not null constraint letter_template_versions_from_one check (version >= 1),
  body text not null
    constraint letter_template_versions_body_text check (
      body = btrim(body, E' \n') and char_length(body) between 1 and 20000
      and body !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f<>]'
      -- Every brace belongs to a blank.
      and regexp_replace(body, '\{\{[a-z_]+\}\}', '', 'g') !~ '[{}]'
    ),
  blanks text[] not null,
  -- A pay blank, or in a letter to sign an amount typed in.
  contains_pay boolean not null,
  -- As the letter was when this text was written. Opening a letter to more people writes a new version, so
  -- its old texts stay closed.
  private boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  constraint letter_template_versions_pay_private check (private or not contains_pay),
  constraint letter_template_versions_organisation_id_id_key unique (organisation_id, id),
  constraint letter_template_versions_template_version_key unique (template_id, version),
  constraint letter_template_versions_template_fkey foreign key (organisation_id, template_id)
    references public.letter_templates (organisation_id, id)
);
create index letter_template_versions_org_idx on public.letter_template_versions (organisation_id, template_id);
comment on table public.letter_template_versions is
  'The dated texts of a letter (slice 2.2a). Insert-only: a change is the next version, and a sent letter keeps its own.';

create table public.policy_sends (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  template_id uuid not null,
  template_version_id uuid not null,
  private boolean not null,
  audience text not null
    constraint policy_sends_audience_value check (audience in ('everyone', 'departments', 'categories', 'offices')),
  -- Each with the departments under it (12.6).
  department_ids uuid[] not null default '{}',
  categories public.worker_category[] not null default '{}',
  office_ids uuid[] not null default '{}',
  due_days integer constraint policy_sends_due_days_range check (due_days between 1 and 365),
  -- Somebody added later gets it on their first day.
  new_joiners boolean not null default false,
  sent_by uuid not null,
  signer_name text not null,
  signer_role text not null,
  people integer not null constraint policy_sends_people_count check (people >= 0),
  sent_at timestamptz not null default now(),
  stopped_at timestamptz,
  stopped_by uuid,
  constraint policy_sends_organisation_id_id_key unique (organisation_id, id),
  constraint policy_sends_template_fkey foreign key (organisation_id, template_id)
    references public.letter_templates (organisation_id, id),
  constraint policy_sends_version_fkey foreign key (organisation_id, template_version_id)
    references public.letter_template_versions (organisation_id, id),
  constraint policy_sends_lists check (
    (audience = 'departments') = (cardinality(department_ids) > 0)
    and (audience = 'categories') = (cardinality(categories) > 0)
    and (audience = 'offices') = (cardinality(office_ids) > 0)
    and cardinality(department_ids) <= 100 and cardinality(office_ids) <= 100
  ),
  constraint policy_sends_stopped check ((stopped_at is null) = (stopped_by is null))
);
create index policy_sends_template_idx on public.policy_sends (organisation_id, template_id);
create index policy_sends_joiners_idx on public.policy_sends (organisation_id) where new_joiners and stopped_at is null;
comment on table public.policy_sends is
  'One letter or policy sent to a group (slice 2.2a). Who got it is fixed as letters rows when it is sent.';

create table public.letters (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  template_id uuid not null,
  template_version_id uuid not null,
  policy_send_id uuid,
  -- As they were when it was sent.
  name text not null,
  kind text not null constraint letters_kind_value check (kind in ('sign', 'confirm')),
  private boolean not null,
  contains_pay boolean not null,
  is_contract boolean not null,
  sent_by uuid not null,
  signer_name text not null,
  signer_role text not null,
  -- For a letter to sign, the login the name belongs to: a name can be edited. Left out of one to read, so
  -- that a policy doesn't give everybody a manager's sign-in email.
  signer_email text,
  sent_at timestamptz not null default now(),
  due_on date,
  inbox_item_id uuid not null references public.inbox_items (id),
  status text not null default 'sent'
    constraint letters_status_value check (
      status in ('sent', 'signed', 'confirmed', 'declined', 'paper', 'replaced', 'withdrawn', 'cancelled')
    ),
  -- When it was answered, withdrawn, cancelled or put on paper.
  answered_at timestamptz,
  ended_by uuid,
  -- Why it was withdrawn. The person reads it.
  reason text
    constraint letters_reason_text check (
      reason = btrim(reason) and char_length(reason) between 1 and 300
      and reason !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(reason)
    ),
  -- wrong_person: it was about somebody else, so its text is left out of a copy of this person's data.
  withdrawn_kind text
    constraint letters_withdrawn_kind_value check (withdrawn_kind in ('mistake', 'wrong_person')),
  -- The signed one this takes the place of once it is signed too, and the other way round.
  replaces uuid,
  replaced_by uuid,
  replaced_at timestamptz,
  -- The signed copy, or the scan of the paper, in Documents (2.1).
  document_id uuid,
  reminded_at timestamptz,
  due_reminded_at timestamptz,
  constraint letters_organisation_id_id_key unique (organisation_id, id),
  constraint letters_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint letters_template_fkey foreign key (organisation_id, template_id)
    references public.letter_templates (organisation_id, id),
  constraint letters_version_fkey foreign key (organisation_id, template_version_id)
    references public.letter_template_versions (organisation_id, id),
  constraint letters_policy_fkey foreign key (organisation_id, policy_send_id)
    references public.policy_sends (organisation_id, id),
  constraint letters_replaces_fkey foreign key (organisation_id, replaces)
    references public.letters (organisation_id, id),
  constraint letters_replaced_by_fkey foreign key (organisation_id, replaced_by)
    references public.letters (organisation_id, id),
  constraint letters_document_fkey foreign key (organisation_id, document_id)
    references public.worker_documents (organisation_id, id),
  constraint letters_signer_email check ((kind = 'sign') = (signer_email is not null)),
  constraint letters_pay_private check (private or not contains_pay),
  constraint letters_state check (
    (status = 'sent') = (answered_at is null)
    and (status = 'withdrawn') = (reason is not null)
    and (status = 'withdrawn') = (withdrawn_kind is not null)
    and (status = 'replaced') = (replaced_by is not null)
    and (replaced_by is null) = (replaced_at is null)
    and (status <> 'paper' or document_id is not null)
    and (kind = 'sign' or status not in ('signed', 'declined', 'replaced'))
    and (kind = 'confirm' or status <> 'confirmed')
  )
);
-- One waiting letter of a template for a person.
create unique index letters_one_waiting on public.letters (worker_id, template_id) where status = 'sent';
create index letters_worker_idx on public.letters (organisation_id, worker_id, sent_at);
create index letters_org_status_idx on public.letters (organisation_id, status, sent_at);
create index letters_template_idx on public.letters (organisation_id, template_id, status);
create index letters_policy_idx on public.letters (policy_send_id, worker_id) where policy_send_id is not null;
create index letters_document_idx on public.letters (document_id) where document_id is not null;
create index letters_item_idx on public.letters (inbox_item_id);
create index letters_replaces_idx on public.letters (replaces) where replaces is not null;
-- For the daily job, which looks across companies.
create index letters_waiting_idx on public.letters (sent_at) where status = 'sent';
create index letters_unfiled_idx on public.letters (answered_at)
  where kind = 'sign' and document_id is null and status in ('signed', 'replaced');
comment on table public.letters is
  'Each letter sent to a person (slice 2.2a). Added to, never rewritten: only the status moves on. Holds no text and no pay: letter_contents does.';

create table public.letter_contents (
  letter_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  worker_id uuid not null,
  body text not null constraint letter_contents_body_length check (char_length(body) between 1 and 40000),
  body_sha256 text not null,
  company_name text not null,
  company_address text,
  logo_path text,
  person_name text not null,
  staff_id text not null,
  -- The PDF they were shown, made when it is first opened, and the copy with the page of facts, made after
  -- signing. Each set once, by the server, from the stored object.
  sent_pdf_sha256 text constraint letter_contents_sent_sha check (sent_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  sent_pdf_bytes integer,
  sent_pdf_at timestamptz,
  -- Which stored object that is: its id, version and ETag. Signing compares them with what is stored then.
  sent_pdf_object text,
  signed_pdf_sha256 text constraint letter_contents_signed_sha check (signed_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  signed_pdf_bytes integer,
  signed_pdf_at timestamptz,
  signed_pdf_object text,
  constraint letter_contents_letter_fkey foreign key (organisation_id, letter_id)
    references public.letters (organisation_id, id),
  constraint letter_contents_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint letter_contents_body_sha check (
    body_sha256 = encode(extensions.digest(convert_to(body, 'UTF8'), 'sha256'), 'hex')),
  constraint letter_contents_pdfs check (
    num_nulls(sent_pdf_sha256, sent_pdf_bytes, sent_pdf_at, sent_pdf_object) in (0, 4)
    and num_nulls(signed_pdf_sha256, signed_pdf_bytes, signed_pdf_at, signed_pdf_object) in (0, 4)
    and (signed_pdf_sha256 is null or sent_pdf_sha256 is not null)
  )
);
create index letter_contents_worker_idx on public.letter_contents (organisation_id, worker_id);
comment on table public.letter_contents is
  'What a letter says (slice 2.2a). Kept apart because it may show pay: the person, an owner, a super admin and HR read it. Never in the change log.';

create table public.letter_signatures (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  letter_id uuid not null constraint letter_signatures_one_a_letter unique,
  worker_id uuid not null,
  answer text not null
    constraint letter_signatures_answer_value check (answer in ('signed', 'confirmed', 'declined')),
  -- The words they agreed to.
  statement text not null,
  typed_name text constraint letter_signatures_name_text check (
    typed_name = btrim(typed_name) and char_length(typed_name) between 2 and 160
    and typed_name !~ '[\x01-\x1f\x7f-\x9f<>]'),
  -- Why they don't agree.
  reason text constraint letter_signatures_reason_text check (
    reason = btrim(reason) and char_length(reason) between 1 and 500
    and reason !~ '[\x01-\x1f\x7f-\x9f<>]'),
  user_id uuid not null,
  session_id uuid not null,
  -- How the session was signed in, as the session says; and what was typed again to sign.
  signed_in_with text,
  checked_with text constraint letter_signatures_checked_value check (checked_with in ('pin', 'password')),
  body_sha256 text not null,
  pdf_sha256 text,
  -- For a PIN: when it was last set, the sign-in invite it was set from (when it was sent and by whom),
  -- and whether whoever sent the letter sent that invite too.
  pin_set_at timestamptz,
  invite_sent_at timestamptz,
  invite_sent_by text,
  invite_by_sender boolean,
  at timestamptz not null default now(),
  constraint letter_signatures_organisation_id_id_key unique (organisation_id, id),
  constraint letter_signatures_letter_fkey foreign key (organisation_id, letter_id)
    references public.letters (organisation_id, id),
  constraint letter_signatures_worker_fkey foreign key (organisation_id, worker_id)
    references public.workers (organisation_id, id),
  constraint letter_signatures_state check (
    (answer = 'signed') = (typed_name is not null)
    and (answer = 'signed') = (checked_with is not null)
    and (answer <> 'signed' or pdf_sha256 is not null)
    and (answer = 'declined') = (reason is not null)
  )
);
create index letter_signatures_worker_idx on public.letter_signatures (organisation_id, worker_id);
comment on table public.letter_signatures is
  'What a person answered to a letter (slice 2.2a): signed, read or not agreed, with the fingerprints of what they were shown. Insert-only, one a letter.';

-- "The PIN (or password) was right, just now", by the server, for one login, session and letter. Used once.
create table private.letter_checks (
  id bigint generated always as identity primary key,
  letter_id uuid not null,
  user_id uuid not null,
  session_id uuid not null,
  checked_with text not null check (checked_with in ('pin', 'password')),
  at timestamptz not null default now(),
  used_at timestamptz
);
create index letter_checks_letter_idx on private.letter_checks (letter_id, user_id);
alter table private.letter_checks enable row level security;
revoke all on table private.letter_checks from public, anon, authenticated, service_role;

-- Documents (2.1) keeps signed copies under a type of its own, which nobody changes.
alter table public.document_types add column for_letters boolean not null default false,
  add constraint document_types_for_letters check (
    not for_letters or (restricted and not hr_only and not manager_reads and not needs_expiry
      and required_of = 'nobody' and status = 'active'));
create unique index document_types_one_for_letters on public.document_types (organisation_id) where for_letters;
alter table public.worker_documents drop constraint worker_documents_source_value;
alter table public.worker_documents add constraint worker_documents_source_value
  check (source in ('manager', 'worker', 'moved', 'letter'));

-- ---------------------------------------------------------------------------------------------
-- 3. Guards and the change log
-- ---------------------------------------------------------------------------------------------

create function private.letter_templates_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.id, new.organisation_id, new.kind, new.created_at, new.created_by)
    is distinct from (old.id, old.organisation_id, old.kind, old.created_at, old.created_by) then
    raise exception 'A letter''s wording is never deleted. Archive it instead.' using errcode = 'MLLT1';
  end if;
  return new;
end;
$$;

create function private.policy_sends_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or old.stopped_at is not null
    or (to_jsonb(new) - array['stopped_at', 'stopped_by']) is distinct from (to_jsonb(old) - array['stopped_at', 'stopped_by']) then
    raise exception 'Letters are kept as they were: nothing here is edited or deleted.' using errcode = 'MLLT1';
  end if;
  return new;
end;
$$;

-- Facts never change. The status moves on, and an answer needs its signature.
create function private.letters_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_moves constant text[] := array['status', 'answered_at', 'ended_by', 'reason', 'withdrawn_kind', 'replaced_by', 'replaced_at',
    'document_id', 'reminded_at', 'due_reminded_at'];
  v_paper_gone boolean;
begin
  if tg_op = 'DELETE' or (to_jsonb(new) - v_moves) is distinct from (to_jsonb(old) - v_moves) then
    raise exception 'Letters are kept as they were: nothing here is edited or deleted.' using errcode = 'MLLT1';
  end if;
  -- The scan of a paper was corrected in Documents.
  v_paper_gone := old.status = 'paper' and exists (
    select 1 from public.worker_documents d where d.id = old.document_id and d.status = 'withdrawn');
  if old.document_id is not null and new.document_id is distinct from old.document_id and not v_paper_gone then
    raise exception 'Letters are kept as they were: nothing here is edited or deleted.' using errcode = 'MLLT1';
  end if;
  if new.status = old.status then
    if (new.answered_at, new.ended_by, new.reason, new.replaced_by, new.replaced_at)
      is distinct from (old.answered_at, old.ended_by, old.reason, old.replaced_by, old.replaced_at) then
      raise exception 'Letters are kept as they were: nothing here is edited or deleted.' using errcode = 'MLLT1';
    end if;
    return new;
  end if;
  if old.status = 'sent' and new.status in ('withdrawn', 'cancelled', 'paper')
    or old.status = 'sent' and new.status in ('signed', 'confirmed', 'declined') and exists (
      select 1 from public.letter_signatures s where s.letter_id = new.id and s.answer = new.status)
    or old.status in ('signed', 'paper') and new.status = 'replaced' and new.answered_at = old.answered_at and exists (
      select 1 from public.letters n where n.id = new.replaced_by and n.replaces = new.id and n.status in ('signed', 'paper'))
    or v_paper_gone and new.status in ('sent', 'cancelled')
    -- The one that took its place isn't signed any more.
    or old.status = 'replaced' and new.status in ('signed', 'paper') and new.replaced_by is null
      and new.answered_at = old.answered_at and exists (
        select 1 from public.letters n where n.id = old.replaced_by and n.status in ('sent', 'cancelled', 'withdrawn'))
      and (new.status = 'signed') = exists (select 1 from public.letter_signatures s where s.letter_id = new.id) then
    return new;
  end if;
  raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
end;
$$;

create function private.letter_contents_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sent constant text[] := array['sent_pdf_sha256', 'sent_pdf_bytes', 'sent_pdf_at', 'sent_pdf_object'];
  v_signed constant text[] := array['signed_pdf_sha256', 'signed_pdf_bytes', 'signed_pdf_at', 'signed_pdf_object'];
begin
  if tg_op = 'DELETE' or (to_jsonb(new) - v_sent - v_signed) is distinct from (to_jsonb(old) - v_sent - v_signed)
    or (old.sent_pdf_sha256 is not null and (new.sent_pdf_sha256, new.sent_pdf_bytes, new.sent_pdf_at, new.sent_pdf_object)
      is distinct from (old.sent_pdf_sha256, old.sent_pdf_bytes, old.sent_pdf_at, old.sent_pdf_object))
    or (old.signed_pdf_sha256 is not null and (new.signed_pdf_sha256, new.signed_pdf_bytes, new.signed_pdf_at, new.signed_pdf_object)
      is distinct from (old.signed_pdf_sha256, old.signed_pdf_bytes, old.signed_pdf_at, old.signed_pdf_object)) then
    raise exception 'Letters are kept as they were: nothing here is edited or deleted.' using errcode = 'MLLT1';
  end if;
  return new;
end;
$$;

-- A signature is of the letter as it was shown, by the person it was sent to, while it waited.
create function private.letter_signatures_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.letters l join public.letter_contents c on c.letter_id = l.id
    where l.id = new.letter_id and l.organisation_id = new.organisation_id and l.worker_id = new.worker_id
      and l.status = 'sent' and c.body_sha256 = new.body_sha256
      and c.sent_pdf_sha256 is not distinct from new.pdf_sha256
      and (l.kind = 'confirm') = (new.answer = 'confirmed')
  ) then
    raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
  end if;
  return new;
end;
$$;

-- The change log is read by admins, and goes in a person's copy of their data. It gets that something
-- happened, to whom and by which template. Never the text, an amount or a reason, and never a private
-- letter's name. Who reads a private one's rows: private.audit_rules, below.
create function private.letters_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    new.organisation_id, auth.uid(),
    'letter.' || case when tg_op = 'INSERT' then 'sent' when new.status = 'paper' then 'signed_on_paper'
      when old.status = 'paper' and new.status in ('sent', 'cancelled') then 'paper_withdrawn' else new.status end,
    'letters', new.id,
    case when tg_op = 'UPDATE' then jsonb_build_object('status', old.status, 'private', new.private) end,
    jsonb_strip_nulls(jsonb_build_object('worker_id', new.worker_id, 'template_id', new.template_id,
      'kind', new.kind, 'private', new.private, 'status', new.status, 'policy_send_id', new.policy_send_id,
      'name', case when not new.private then new.name end))
  );
  return null;
end;
$$;

create function private.letter_templates_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    new.organisation_id, auth.uid(),
    'letter_template.' || case when tg_op = 'INSERT' then 'added'
      when new.status <> old.status and new.status = 'archived' then 'archived'
      when new.status <> old.status then 'brought_back' else 'changed' end,
    'letter_templates', new.id, null,
    -- Private now or before: only those who may know of it.
    jsonb_strip_nulls(jsonb_build_object('kind', new.kind, 'status', new.status,
      'private', new.private or (tg_op = 'UPDATE' and old.private),
      'name', case when not (new.private or (tg_op = 'UPDATE' and old.private)) then new.name end))
  );
  return null;
end;
$$;

create function private.policy_sends_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (new.organisation_id, auth.uid(),
    'letter_policy.' || case when tg_op = 'INSERT' then 'sent' else 'stopped' end, 'policy_sends', new.id,
    jsonb_strip_nulls(jsonb_build_object('template_id', new.template_id, 'private', new.private,
      'audience', new.audience, 'people', new.people, 'new_joiners', new.new_joiners,
      'name', case when not new.private then (select t.name from public.letter_templates t where t.id = new.template_id) end)));
  return null;
end;
$$;

create trigger letter_templates_guard before update or delete on public.letter_templates
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.letter_templates_guard();
create trigger letter_templates_set_updated_at before update on public.letter_templates
  for each row execute function private.set_updated_at();
create trigger letter_templates_audit after insert or update on public.letter_templates
  for each row execute function private.letter_templates_audit();
create trigger letter_template_versions_guard before update or delete on public.letter_template_versions
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.letters_history();
create trigger policy_sends_guard before update or delete on public.policy_sends
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.policy_sends_guard();
create trigger policy_sends_audit after insert or update on public.policy_sends
  for each row execute function private.policy_sends_audit();
create trigger letters_guard before update or delete on public.letters
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.letters_guard();
create trigger letters_audit after insert on public.letters
  for each row execute function private.letters_audit();
create trigger letters_audit_status after update of status on public.letters
  for each row when (new.status is distinct from old.status) execute function private.letters_audit();
create trigger letter_contents_guard before update or delete on public.letter_contents
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.letter_contents_guard();
create trigger letter_signatures_check before insert on public.letter_signatures
  for each row execute function private.letter_signatures_check();
create trigger letter_signatures_guard before update or delete on public.letter_signatures
  for each row when (not private.deleting_company_row(old.organisation_id))
  execute function private.letters_history();

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write) values
  ('letter_templates', '{people}', '{people}', null, false),
  ('letter_template_versions', '{people}', '{people}', null, false),
  ('policy_sends', '{people}', '{people}', null, false),
  ('letters', '{people}', '{people}', 'worker_id', true),
  ('letter_contents', '{people}', '{people}', 'worker_id', true),
  ('letter_signatures', '{people}', '{people}', 'worker_id', true);
insert into private.section_tables (table_name, sections)
select t, array['letters'] from unnest(array['letter_templates', 'letter_template_versions', 'policy_sends',
  'letters', 'letter_contents', 'letter_signatures']) t;

do $guards$
declare
  t record;
  v_hidden text;
begin
  for t in
    select a.* from private.area_tables a
    join private.section_tables s on s.table_name = a.table_name and s.sections = array['letters']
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
    -- A new record, for every writer, the secret key included: refused while Letters is off.
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''letters'')',
      t.table_name || '_section_new', t.table_name);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()',
      t.table_name || '_no_truncate', t.table_name);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t.table_name, g), ' ')
      from unnest(array[t.table_name || '_area_ins', t.table_name || '_area_upd', t.table_name || '_area_del',
        t.table_name || '_section_new', t.table_name || '_no_truncate', t.table_name || '_guard']) g
    );
    v_hidden := 'organisation_id not in (select private.hidden_area_org_ids(array[''people'']))';
    if t.own_column is not null then
      v_hidden := format('%s or %I in (select private.my_worker_ids())', v_hidden, t.own_column);
    end if;
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (%s)',
      t.table_name || '_area', t.table_name, v_hidden);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''letters''])))',
      t.table_name || '_section', t.table_name);
  end loop;
end;
$guards$;
alter table public.letter_signatures enable always trigger letter_signatures_check;
-- Sending stops while the company is read-only or suspended, as its other writes do (9.4, AP.3). Reading and
-- signing what was sent stay open.
create trigger letters_subscription before insert on public.letters
  for each row execute function private.subscription_write_guard();
create trigger policy_sends_subscription before insert on public.policy_sends
  for each row execute function private.subscription_write_guard();

-- Who reads the log's rows. A private letter's: owners, super admins, and an admin who holds HR as well.
insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, staff_part)
values ('part', 'letters:open', '{people}', true, false, 'people', 'letters'),
  ('part', 'letters:private', '{people}', false, true, 'people', 'letters'),
  ('part', 'letter_templates:open', '{people}', true, false, 'people', 'letters'),
  ('part', 'letter_templates:private', '{people}', false, true, 'people', 'letters'),
  ('part', 'policy_sends:open', '{people}', true, false, 'people', 'letters'),
  ('part', 'policy_sends:private', '{people}', false, true, 'people', 'letters');
-- The email that somebody doesn't agree: only to a letter to sign, and admins don't know of those. Behind
-- the box, as every other email to managers.
insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, background, staff_part)
values ('part', 'manager_emails:letters', '{people}', false, true, 'company', true, 'letters');
insert into private.audit_database_events (name)
select n from regexp_split_to_table('letter.sent letter.signed letter.confirmed letter.declined letter.withdrawn
letter.replaced letter.cancelled letter.signed_on_paper letter.paper_withdrawn letter.opened letter.reminded
letter_template.added letter_template.changed letter_template.archived letter_template.brought_back
letter_policy.sent letter_policy.stopped', '\s+') n;

do $patch$
begin
  perform private.patch_once('private.audit_part(text, jsonb, jsonb)'::regprocedure,
    $l$    else p_entity
  end$l$,
    $l$    when p_entity in ('letters', 'letter_templates', 'policy_sends') then -- 2.2a
      p_entity || case when coalesce(p_after ->> 'private', p_before ->> 'private') = 'false' then ':open'
        else ':private' end
    when p_entity = 'manager_emails' and coalesce(p_after ->> 'kind', p_before ->> 'kind') = 'letter_declined' then 'manager_emails:letters' -- 2.2a
    else p_entity
  end$l$);
  perform private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    $l$  or p_action = 'company.staff_part_changed'$l$,
    $l$  or p_action = 'company.staff_part_changed'
  or p_action like 'letter%' -- 2.2a
  or p_entity in ('letters', 'letter_templates', 'letter_template_versions', 'policy_sends', 'letter_contents', 'letter_signatures')$l$);
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 4. Who reads the tables
-- ---------------------------------------------------------------------------------------------

-- Admins read the record of emails sent, but not that one said a letter was declined.
create policy manager_emails_letters on public.manager_emails as restrictive for select to authenticated
  using (kind <> 'letter_declined' or organisation_id in (select private.role_org_ids(array['owner', 'hr'])));

-- Not in the log either: a super admin's or an admin's own letters.
create function private.my_identity_worker_keys()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$ select i.id::text from private.my_identity_worker_ids() i(id) $$;

-- The letters the caller's company took back: closed to the person.
create function private.my_open_letter_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.id from public.letters l
  where l.organisation_id in (select private.user_org_ids())
    and l.worker_id in (select private.my_working_ids()) and l.status not in ('withdrawn', 'cancelled')
$$;

create function private.open_letter_template_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.letter_templates t
  where t.organisation_id in (select private.user_org_ids()) and not t.private
$$;
revoke all on function private.my_identity_worker_keys() from public, anon, authenticated, service_role;
revoke all on function private.my_open_letter_ids() from public, anon, authenticated, service_role;
revoke all on function private.open_letter_template_ids() from public, anon, authenticated, service_role;
grant execute on function private.my_identity_worker_keys() to authenticated;
grant execute on function private.my_open_letter_ids() to authenticated;
grant execute on function private.open_letter_template_ids() to authenticated;

-- Nor what a letter's notice in the app says of a private one, but to those who may know of it.
create policy audit_log_letters on public.audit_log as restrictive for select to authenticated using (
  (
    entity <> 'letters'
    or organisation_id in (select private.role_org_ids(array['owner']))
    or coalesce(after ->> 'worker_id', '') not in (select private.my_identity_worker_keys())
  )
  and (
    entity <> 'inbox_items'
    or coalesce(after ->> 'kind', before ->> 'kind', '') <> all (array['letter', 'letter_reminder'])
    or organisation_id in (select private.role_org_ids(array['owner', 'hr']))
  )
);

-- The notices themselves: the person's, and an owner's, a super admin's and HR's to see. An admin who sent
-- a policy follows it in People > Letters.
create policy inbox_items_letters on public.inbox_items as restrictive for select to authenticated using (
  kind <> all (array['letter', 'letter_reminder'])
  or worker_id in (select private.my_worker_ids())
  or organisation_id in (select private.role_org_ids(array['owner', 'hr']))
);

-- That a company keeps signed letters, and for whom, is likewise for those who may open them.
create policy document_types_letters on public.document_types as restrictive for select to authenticated using (
  not for_letters
  or organisation_id in (select private.role_org_ids(array['owner', 'hr', 'worker']))
);

create policy letter_templates_select on public.letter_templates for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr']))
  or (not private and organisation_id in (select private.role_org_ids(array['admin', 'ops_manager'])))
);
create policy letter_template_versions_select on public.letter_template_versions for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr']))
  or (
    not private
    and organisation_id in (select private.role_org_ids(array['admin', 'ops_manager']))
    and template_id in (select private.open_letter_template_ids())
  )
);
create policy policy_sends_select on public.policy_sends for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner', 'hr']))
  or (not private and organisation_id in (select private.role_org_ids(array['admin', 'ops_manager'])))
);
create policy letters_select on public.letters for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner']))
  or (
    worker_id not in (select private.my_identity_worker_ids())
    and (
      organisation_id in (select private.role_org_ids(array['hr']))
      or (not private and organisation_id in (select private.role_org_ids(array['admin', 'ops_manager'])))
    )
  )
  or worker_id in (select private.my_working_ids())
);
-- The text: the person's own only. A manager opens the PDF (open_letter_file), which is counted and logged,
-- and the exports have their own read.
create policy letter_contents_select on public.letter_contents for select to authenticated using (
  letter_id in (select private.my_open_letter_ids())
);
create policy letter_signatures_select on public.letter_signatures for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner']))
  or (
    organisation_id in (select private.role_org_ids(array['hr']))
    and worker_id not in (select private.my_identity_worker_ids())
  )
  or worker_id in (select private.my_working_ids())
);

-- ---------------------------------------------------------------------------------------------
-- 5. Checks the functions share
-- ---------------------------------------------------------------------------------------------

-- Letters is on, People shows, and the caller holds one of these packs. Returns the caller.
create function private.letters_caller(p_organisation_id uuid, p_packs text[])
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
begin
  if v_uid is null or p_organisation_id is null or not private.has_role(p_organisation_id, p_packs) then
    raise exception 'Your role can''t do this with letters.' using errcode = '42501';
  end if;
  perform private.assert_section_on(p_organisation_id, 'letters');
  perform private.assert_area_visible(p_organisation_id, 'people');
  return v_uid;
end;
$$;

-- Who may send, withdraw and follow a letter. One to sign speaks for the company, so an owner, a super
-- admin or HR sends it (owner's decision 3); so does a private one.
create function private.handles_letter(p_organisation_id uuid, p_kind text, p_private boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_role(p_organisation_id, case when p_private or p_kind = 'sign'
    then array['owner', 'hr'] else array['owner', 'hr', 'admin', 'ops_manager'] end)
$$;

create function private.letters_not_own(p_worker_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'Somebody else handles your own letters.' using errcode = 'MLLTA';
  end if;
end;
$$;

-- The current text of a template the caller may send, held so it can't change under the send.
create function private.letter_version_for_use(p_organisation_id uuid, p_template_id uuid, p_version_id uuid)
returns public.letter_template_versions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_template public.letter_templates;
  v_odd text;
  v_version public.letter_template_versions;
begin
  select t.* into v_template from public.letter_templates t
  where t.organisation_id = p_organisation_id and t.id = p_template_id
  for share;
  if v_template.id is null or v_template.status <> 'active'
    or not private.handles_letter(p_organisation_id, v_template.kind, v_template.private) then
    raise exception 'Choose one of the company''s letters.' using errcode = 'MLLT2';
  end if;
  select v.* into v_version from public.letter_template_versions v
  where v.template_id = v_template.id order by v.version desc limit 1;
  if p_version_id is not null and v_version.id <> p_version_id then
    raise exception 'The wording changed since you looked at it. Look at it again, then send.' using errcode = 'MLLT5';
  end if;
  if v_version.body ~* '\[write' then
    raise exception 'The wording still has a part to write, marked [Write …]. Finish it in Settings, Letter templates.'
      using errcode = 'MLLT3';
  end if;
  if 'company_address' = any (v_version.blanks) and not exists (
    select 1 from public.organisations o where o.id = p_organisation_id and private.letter_clean(o.address) is not null) then
    raise exception 'The letter gives your company''s address, and there is none. Add it in Settings, Company details.'
      using errcode = 'MLLT4';
  end if;
  select private.letter_unprintable(private.letter_clean(coalesce(nullif(btrim(o.legal_name), ''), o.name) || ' ' || coalesce(o.address, '')))
  into v_odd from public.organisations o where o.id = p_organisation_id;
  if v_odd is not null then
    raise exception 'Your company''s name or address has % in it, which a PDF can''t show. Change it in Settings, Company details.', v_odd
      using errcode = 'MLLT4';
  end if;
  return v_version;
end;
$$;

-- Who signs, or sends, for the company: the caller, by the name on their login.
create function private.letter_signer(
  p_organisation_id uuid, p_user_id uuid, out signer_name text, out signer_role text, out signer_email text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  select private.letter_clean(p.full_name) into signer_name from public.profiles p where p.user_id = p_user_id;
  select u.email into signer_email from auth.users u where u.id = p_user_id;
  if signer_name is null or signer_email is null then
    raise exception 'Add your name in Settings, Your account first. The letter names you.' using errcode = 'MLLT3';
  end if;
  if private.letter_unprintable(signer_name) is not null then
    raise exception 'Your name has % in it, which a PDF can''t show. Change it in Settings, Your account.', private.letter_unprintable(signer_name)
      using errcode = 'MLLT3';
  end if;
  select case when m.packs::text[] && array['owner'] then 'Owner' when m.packs::text[] && array['super_admin'] then 'Super admin'
    when m.packs::text[] && array['hr'] then 'HR' when m.packs::text[] && array['admin'] then 'Admin'
    else 'Operations manager' end
  into signer_role from public.memberships m
  where m.organisation_id = p_organisation_id and m.user_id = p_user_id;
end;
$$;

-- Each person's details, as a letter dated p_on would give them. Null: the record doesn't say.
create function private.letter_details(
  p_organisation_id uuid, p_worker_ids uuid[], p_on date, p_signer_name text, p_with_pay boolean
)
returns table (worker_id uuid, details jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, jsonb_build_object(
    'full_name', private.letter_clean(w.first_name || ' ' || w.last_name),
    'first_name', private.letter_clean(w.first_name),
    'staff_id', private.letter_clean(w.staff_id),
    'company_name', private.letter_clean(coalesce(nullif(btrim(o.legal_name), ''), o.name)),
    'company_address', private.letter_clean(o.address),
    'letter_date', to_char(p_on, 'FMDD FMMonth YYYY'),
    'signed_by', p_signer_name,
    'job_title', private.letter_clean(w.job_title),
    'department', private.letter_clean(d.name),
    'start_date', to_char(w.start_date, 'FMDD FMMonth YYYY'),
    'line_manager', private.letter_clean(coalesce(mw.first_name || ' ' || mw.last_name, mp.full_name)),
    'pay', case when p_with_pay then r.pay end
  )
  from public.workers w
  join public.organisations o on o.id = w.organisation_id
  left join public.departments d on d.organisation_id = w.organisation_id and d.id = w.department_id
  left join public.workers mw on mw.organisation_id = w.organisation_id and mw.id = w.line_manager_worker_id
  left join public.memberships mm on mm.organisation_id = w.organisation_id and mm.id = w.line_manager_membership_id
  left join public.profiles mp on mp.user_id = mm.user_id
  left join lateral (
    -- The rate in force on the letter's day, or on the first day of somebody who hasn't started.
    select case p.pay_type::text
      when 'monthly' then private.letter_naira(p.basic_kobo + p.housing_kobo + p.transport_kobo + p.other_allowances_kobo, p.currency) || ' a month'
      when 'daily' then private.letter_naira(p.daily_rate_kobo, p.currency) || ' a day'
      when 'hourly' then private.letter_naira(p.hourly_rate_kobo, p.currency) || ' an hour' end as pay
    from public.pay_rates p
    where p_with_pay and p.organisation_id = w.organisation_id and p.worker_id = w.id
      and p.effective_from <= greatest(p_on, w.start_date)
      and (p.effective_to is null or p.effective_to >= greatest(p_on, w.start_date))
    order by p.effective_from desc limit 1
  ) r on true
  where w.organisation_id = p_organisation_id and w.id = any (p_worker_ids)
$$;

-- The text with its blanks filled. The details hold no braces (letter_clean), so what one puts in can
-- never be read as another blank. Accents in one form (NFC), which is what the fingerprint is of.
create function private.letter_fill(p_body text, p_details jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select normalize(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(p_body,
    '{{full_name}}', coalesce(p_details ->> 'full_name', '')),
    '{{first_name}}', coalesce(p_details ->> 'first_name', '')),
    '{{staff_id}}', coalesce(p_details ->> 'staff_id', '')),
    '{{company_name}}', coalesce(p_details ->> 'company_name', '')),
    '{{company_address}}', coalesce(p_details ->> 'company_address', '')),
    '{{letter_date}}', coalesce(p_details ->> 'letter_date', '')),
    '{{signed_by}}', coalesce(p_details ->> 'signed_by', '')),
    '{{job_title}}', coalesce(p_details ->> 'job_title', '')),
    '{{department}}', coalesce(p_details ->> 'department', '')),
    '{{start_date}}', coalesce(p_details ->> 'start_date', '')),
    '{{line_manager}}', coalesce(p_details ->> 'line_manager', '')),
    '{{pay}}', coalesce(p_details ->> 'pay', '')), NFC)
$$;

-- Who can sign in to the app: a worker login, or a manager's login linked to the record.
create function private.letter_workers_with_login(p_organisation_id uuid, p_worker_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.worker_id from public.memberships m
  where m.organisation_id = p_organisation_id and m.worker_id = any (p_worker_ids)
    and private.membership_may_clock(m.id, m.role = 'worker')
$$;

-- The people a group is now.
create function private.letter_audience(
  p_organisation_id uuid, p_audience text, p_department_ids uuid[], p_categories public.worker_category[],
  p_office_ids uuid[]
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with d as materialized (
    select distinct s.id from unnest(p_department_ids) u(id)
    cross join lateral private.department_subtree(p_organisation_id, u.id) s(id)
    where p_audience = 'departments'
  ), at_office as materialized (
    select a.worker_id from public.worker_assignments a
    where p_audience = 'offices' and a.organisation_id = p_organisation_id and a.site_id = any (p_office_ids)
      and a.effective_from <= private.org_today(p_organisation_id)
      and (a.effective_to is null or a.effective_to >= private.org_today(p_organisation_id))
  )
  select w.id from public.workers w
  where w.organisation_id = p_organisation_id and w.status = 'active'
    and case p_audience when 'everyone' then true
      when 'departments' then w.department_id in (select d.id from d)
      when 'categories' then w.category = any (p_categories)
      when 'offices' then w.id in (select o.worker_id from at_office o)
      else false end
$$;

create function private.letter_audience_checked(
  p_organisation_id uuid, p_audience text, p_department_ids uuid[], p_categories public.worker_category[],
  p_office_ids uuid[]
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_audience is null or p_audience not in ('everyone', 'departments', 'categories', 'offices')
    or (p_audience = 'departments' and coalesce(cardinality(p_department_ids), 0) not between 1 and 100)
    or (p_audience = 'categories' and coalesce(cardinality(p_categories), 0) = 0)
    or (p_audience = 'offices' and coalesce(cardinality(p_office_ids), 0) not between 1 and 100) then
    raise exception 'Choose who gets it.' using errcode = 'MLLT3';
  end if;
  if (p_audience = 'departments' and exists (select 1 from unnest(p_department_ids) u where not exists (
      select 1 from public.departments d where d.organisation_id = p_organisation_id and d.id = u)))
    or (p_audience = 'offices' and exists (select 1 from unnest(p_office_ids) u where not exists (
      select 1 from public.sites s where s.organisation_id = p_organisation_id and s.id = u and s.kind = 'office'))) then
    raise exception 'Choose the company''s own departments and offices.' using errcode = 'MLLT3';
  end if;
end;
$$;

-- Of these people, who would get this text now and why the rest wouldn't: 'send', 'own' (the caller's own
-- record), 'left', 'waiting' (they have one of this template unanswered), 'has' (they read this very text
-- already), 'missing' (a blank their record can't fill, or fills with something the PDF can't print; every
-- letter prints their name and staff ID).
create function private.letter_sorting(
  p_version public.letter_template_versions, p_kind text, p_worker_ids uuid[], p_sender uuid, p_on date
)
returns table (worker_id uuid, outcome text, missing text[], details jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, case
      when w.id in (select private.identity_worker_ids_for(p_sender)) then 'own'
      when w.status <> 'active' then 'left'
      when l.sent then 'waiting'
      when l.has then 'has'
      when cardinality(x.missing) > 0 then 'missing'
      else 'send' end, x.missing, d.details
  from public.workers w
  join private.letter_details(p_version.organisation_id, p_worker_ids, p_on, 'x', 'pay' = any (p_version.blanks)) d
    on d.worker_id = w.id
  cross join lateral (
    select array(select b from unnest(p_version.blanks) b where d.details ->> b is null)
      || array(select b || '|' || u.odd from (
          select unnest(p_version.blanks) as b union select 'full_name' union select 'staff_id') y
        cross join lateral (select private.letter_unprintable(d.details ->> b) as odd) u
        where b not in ('company_name', 'company_address', 'signed_by') and not (b = 'first_name') and u.odd is not null
        order by b) as missing
  ) x
  left join (
    select e.worker_id, bool_or(e.status = 'sent') as sent,
      bool_or(p_kind = 'confirm' and e.template_version_id = p_version.id and e.status in ('confirmed', 'paper')) as has
    from public.letters e
    where e.organisation_id = p_version.organisation_id and e.template_id = p_version.template_id
    group by e.worker_id
  ) l on l.worker_id = w.id
  where w.organisation_id = p_version.organisation_id and w.id = any (p_worker_ids)
$$;

-- The stored object at a place: its id, version, ETag and size. Null when there is none.
create function private.letter_object(p_bucket text, p_name text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select concat_ws('|', o.id::text, coalesce(o.version, '-'), coalesce(o.metadata ->> 'eTag', '-'), o.metadata ->> 'size')
  from storage.objects o where o.bucket_id = p_bucket and o.name = p_name
$$;

create function private.letter_pdf_path(p_organisation_id uuid, p_letter_id uuid, p_which text)
returns text
language sql
immutable
set search_path = ''
as $$ select p_organisation_id::text || '/' || p_letter_id::text || '-' || p_which || '.pdf' $$;

-- Whether whoever sent a policy may still send it: people who join don't get letters in the name of
-- somebody who has left or lost the role.
create function private.policy_sender_ok(p_send public.policy_sends)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organisation_id = p_send.organisation_id and m.user_id = p_send.sent_by
      and m.packs::text[] && case when p_send.private then array['owner', 'hr'] else array['owner', 'hr', 'admin', 'ops_manager'] end
      and not private.member_area_hidden(p_send.organisation_id, p_send.sent_by, 'people'))
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Templates: owner, super admin and HR
-- ---------------------------------------------------------------------------------------------

create function private.save_letter_template(
  p_organisation_id uuid, p_template_id uuid, p_name text, p_kind text, p_private boolean, p_is_contract boolean, p_body text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_body text := normalize(btrim(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E' \n'), NFC);
  v_row public.letter_templates;
  v_last public.letter_template_versions;
  v_blanks text[];
  v_unknown text;
  v_pay boolean;
  v_opened boolean := false;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr']);
  if p_private is null or p_is_contract is null or p_kind is null or p_kind not in ('sign', 'confirm') then
    raise exception 'Choose whether people sign it or read it.' using errcode = '22023';
  end if;
  if char_length(v_body) not between 1 and 20000 then
    raise exception 'Write the letter, in up to 20,000 characters.' using errcode = 'MLLT3';
  end if;
  v_unknown := coalesce(private.letter_unprintable(v_body), private.letter_unprintable(p_name));
  if v_unknown is not null then
    raise exception 'A PDF can''t show %. Take it out, or write it another way.', v_unknown using errcode = 'MLLT3';
  end if;
  v_blanks := private.letter_blanks_in(v_body);
  select b into v_unknown from unnest(v_blanks) b where not (b = any (private.letter_blanks('sign'))) limit 1;
  if v_unknown is not null then
    raise exception 'There is no blank called %. Choose from the list.', '{{' || v_unknown || '}}' using errcode = 'MLLT3';
  end if;
  if regexp_replace(v_body, '\{\{[a-z_]+\}\}', '', 'g') ~ '[{}]' then
    raise exception 'A blank isn''t closed. It looks like {{full_name}}.' using errcode = 'MLLT3';
  end if;
  select b into v_unknown from unnest(v_blanks) b where not (b = any (private.letter_blanks(p_kind))) limit 1;
  if v_unknown is not null then
    raise exception 'A policy has the same words for everybody, so it can''t have the blank %.', '{{' || v_unknown || '}}'
      using errcode = 'MLLT3';
  end if;
  v_pay := 'pay' = any (v_blanks) or (p_kind = 'sign' and private.letter_has_figure(v_body));
  if v_pay and not p_private then
    raise exception 'It has pay or an amount in it, so only the owner, super admins and HR may see it. Mark it private.'
      using errcode = 'MLLT3';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('letter_templates:' || p_organisation_id::text, 0));
  if p_template_id is null then
    if (select count(*) from public.letter_templates t
        where t.organisation_id = p_organisation_id and t.status = 'active') >= 50 then
      raise exception 'A company keeps at most 50 letters. Archive one first.' using errcode = 'MLLT9';
    end if;
    insert into public.letter_templates (organisation_id, name, kind, private, is_contract, created_by)
    values (p_organisation_id, btrim(p_name), p_kind, p_private or p_is_contract, p_is_contract, v_uid)
    returning * into v_row;
  else
    select t.* into v_row from public.letter_templates t
    where t.organisation_id = p_organisation_id and t.id = p_template_id for update;
    if v_row.id is null or v_row.status <> 'active' then
      raise exception 'That letter isn''t in use.' using errcode = 'MLLT2';
    end if;
    if v_row.kind <> p_kind then
      raise exception 'Whether people sign or read a letter stays as it was made. Write a new one.' using errcode = 'MLLT3';
    end if;
    select v.* into v_last from public.letter_template_versions v where v.template_id = v_row.id order by v.version desc limit 1;
    if (v_row.name, v_row.private, v_row.is_contract) is distinct from (btrim(p_name), p_private or p_is_contract, p_is_contract)
      or v_last.body is distinct from v_body then
      v_opened := v_row.private and not (p_private or p_is_contract);
      update public.letter_templates t
      set name = btrim(p_name), private = p_private or p_is_contract, is_contract = p_is_contract
      where t.id = v_row.id;
    end if;
  end if;
  if v_last.body is distinct from v_body or v_opened then
    insert into public.letter_template_versions (organisation_id, template_id, version, body, blanks, contains_pay, private, created_by)
    values (p_organisation_id, v_row.id, coalesce(v_last.version, 0) + 1, v_body, v_blanks, v_pay, p_private or p_is_contract, v_uid)
    returning * into v_last;
  end if;
  return jsonb_build_object('id', v_row.id, 'version_id', v_last.id, 'version', v_last.version,
    -- A warning, not a refusal: a number in an open letter to sign may be pay written some other way.
    'number_in_open_letter', p_kind = 'sign' and not (p_private or p_is_contract) and v_body ~ '[0-9]');
end;
$$;

-- Archived: nothing new is sent, to somebody who joins later either. What was sent stays as it is.
create function private.archive_letter_template(p_organisation_id uuid, p_template_id uuid, p_archive boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr']);
  if p_archive is null then
    raise exception 'Choose archive or bring back.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('letter_templates:' || p_organisation_id::text, 0));
  if not p_archive and (select count(*) from public.letter_templates t
      where t.organisation_id = p_organisation_id and t.status = 'active' and t.id <> p_template_id) >= 50 then
    raise exception 'A company keeps at most 50 letters. Archive one first.' using errcode = 'MLLT9';
  end if;
  update public.letter_templates t set status = case when p_archive then 'archived' else 'active' end
  where t.organisation_id = p_organisation_id and t.id = p_template_id;
  if not found then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  if p_archive then
    update public.policy_sends s set stopped_at = now(), stopped_by = v_uid
    where s.organisation_id = p_organisation_id and s.template_id = p_template_id and s.new_joiners and s.stopped_at is null;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Sending
-- ---------------------------------------------------------------------------------------------

-- What a send would do: how many get it, who is left out and why, who can't sign in to the app, and one
-- real person's letter, filled in. Sends nothing.
create function private.letter_preview(
  p_organisation_id uuid, p_template_id uuid, p_audience text, p_worker_ids uuid[], p_department_ids uuid[],
  p_categories public.worker_category[], p_office_ids uuid[], p_show_worker_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_version public.letter_template_versions;
  v_template public.letter_templates;
  v_people uuid[];
  v_signer record;
  v_today date := private.org_today(p_organisation_id);
  v_out jsonb;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_version := private.letter_version_for_use(p_organisation_id, p_template_id, null);
  select t.* into v_template from public.letter_templates t where t.id = p_template_id;
  select * into v_signer from private.letter_signer(p_organisation_id, v_uid);
  if p_audience = 'people' then
    v_people := array(select distinct u from unnest(p_worker_ids) u where u is not null);
    if cardinality(v_people) not between 1 and 500 then
      raise exception 'Choose 1 to 500 people.' using errcode = 'MLLT9';
    end if;
  else
    perform private.letter_audience_checked(p_organisation_id, p_audience, p_department_ids, p_categories, p_office_ids);
    v_people := array(select private.letter_audience(p_organisation_id, p_audience, p_department_ids, p_categories, p_office_ids));
  end if;
  with s as materialized (
    select x.* from private.letter_sorting(v_version, v_template.kind, v_people, v_uid, v_today) x
  ), named as (
    select s.*, btrim(w.first_name || ' ' || w.last_name) as name, w.staff_id, w.last_name, w.first_name
    from s join public.workers w on w.id = s.worker_id
  ), no_login as materialized (
    select n.* from named n where n.outcome = 'send'
      and n.worker_id not in (select private.letter_workers_with_login(p_organisation_id, v_people))
  ), shown as (
    select n.* from named n where n.outcome in ('send', 'missing')
    order by (n.worker_id = p_show_worker_id) desc nulls last, (n.outcome = 'send') desc, lower(n.last_name), lower(n.first_name), n.worker_id
    limit 1
  )
  select jsonb_build_object(
    'version_id', v_version.id, 'version', v_version.version, 'name', v_template.name, 'kind', v_template.kind,
    'private', v_template.private, 'contains_pay', v_version.contains_pay,
    'signer_name', v_signer.signer_name, 'signer_role', v_signer.signer_role,
    'send', (select count(*) from s where s.outcome = 'send'),
    'own', (select count(*) from s where s.outcome = 'own'),
    'left', (select count(*) from s where s.outcome = 'left'),
    'waiting', (select count(*) from s where s.outcome = 'waiting'),
    'has', (select count(*) from s where s.outcome = 'has'),
    'missing', (select count(*) from s where s.outcome = 'missing'),
    'missing_people', coalesce((select jsonb_agg(jsonb_build_object('worker_id', x.worker_id, 'name', x.name,
        'staff_id', x.staff_id, 'missing', array(select private.letter_blank_name(b) from unnest(x.missing) b))
        order by lower(x.last_name), lower(x.first_name), x.worker_id)
      from (select * from named n where n.outcome = 'missing'
        order by lower(n.last_name), lower(n.first_name), n.worker_id limit 100) x), '[]'::jsonb),
    'no_login', (select count(*) from no_login),
    'no_login_people', coalesce((select jsonb_agg(jsonb_build_object('worker_id', x.worker_id, 'name', x.name, 'staff_id', x.staff_id)
        order by lower(x.last_name), lower(x.first_name), x.worker_id)
      from (select * from no_login n order by lower(n.last_name), lower(n.first_name), n.worker_id limit 100) x), '[]'::jsonb),
    'example', (select jsonb_build_object('worker_id', x.worker_id, 'name', x.name,
        'body', private.letter_fill(v_version.body, x.details || jsonb_build_object('signed_by', v_signer.signer_name)),
        'company_name', x.details ->> 'company_name', 'company_address', x.details ->> 'company_address',
        'missing', array(select private.letter_blank_name(b) from unnest(x.missing) b),
        -- For the warning when an amount typed into the wording isn't their pay rate.
        'pay', case when v_version.contains_pay then (
          select d.details ->> 'pay' from private.letter_details(p_organisation_id, array[x.worker_id], v_today, 'x', true) d) end)
      from shown x)
  ) into v_out;
  return v_out;
end;
$$;

-- Writes the letters. Everything about a letter is fixed here: the text with its blanks filled from the
-- record as it is now, the company's name and address, and who signs. Returns what each person's email
-- needs. The caller has checked who sends and holds the company's sending lock.
create function private.send_letters_now(
  p_version public.letter_template_versions, p_worker_ids uuid[], p_sender uuid, p_signer_name text,
  p_signer_role text, p_signer_email text, p_due_on date, p_policy_send_id uuid, p_replaces uuid, p_on date
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_template public.letter_templates;
  v_count integer;
begin
  select t.* into v_template from public.letter_templates t where t.id = p_version.template_id;
  with d as materialized (
    select x.worker_id, x.details || jsonb_build_object('signed_by', p_signer_name) as details,
      gen_random_uuid() as letter_id, gen_random_uuid() as item_id
    from private.letter_details(p_version.organisation_id, p_worker_ids, p_on, p_signer_name, 'pay' = any (p_version.blanks)) x
  ), item as (
    -- Neither the letter's name nor what it is about: a phone may show this on its lock screen.
    insert into public.inbox_items (id, organisation_id, worker_id, kind, title, body, link_path)
    select d.item_id, p_version.organisation_id, d.worker_id, 'letter',
      case v_template.kind when 'sign' then 'You have a letter to sign' else 'You have a letter to read' end,
      'Open it in the app.', '/m/letters/' || d.letter_id
    from d
  ), letter as (
    insert into public.letters (id, organisation_id, worker_id, template_id, template_version_id, policy_send_id, name,
      kind, private, contains_pay, is_contract, sent_by, signer_name, signer_role, signer_email, due_on, inbox_item_id, replaces)
    select d.letter_id, p_version.organisation_id, d.worker_id, v_template.id, p_version.id, p_policy_send_id, v_template.name,
      v_template.kind, v_template.private or p_version.private, p_version.contains_pay, v_template.is_contract,
      p_sender, p_signer_name, p_signer_role, case v_template.kind when 'sign' then p_signer_email end, p_due_on, d.item_id, p_replaces
    from d
  ), filled as (
    select d.*, private.letter_fill(p_version.body, d.details) as body from d
  ), content as (
    insert into public.letter_contents (letter_id, organisation_id, worker_id, body, body_sha256, company_name,
      company_address, logo_path, person_name, staff_id)
    select f.letter_id, p_version.organisation_id, f.worker_id, f.body,
      encode(extensions.digest(convert_to(f.body, 'UTF8'), 'sha256'), 'hex'),
      f.details ->> 'company_name', f.details ->> 'company_address', o.logo_path, f.details ->> 'full_name', f.details ->> 'staff_id'
    from filled f join public.organisations o on o.id = p_version.organisation_id
  )
  select count(*)::integer into v_count from d;
  return v_count;
end;
$$;

-- "Musa Ibrahim has no job title." Stops the send; or, when told to, only leaves them out.
create function private.letter_missing_stop(p_rows jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_count integer := jsonb_array_length(p_rows);
begin
  if v_count = 1 then
    raise exception '% has no %. Add it on their page, or send to the others.', p_rows -> 0 ->> 'name', p_rows -> 0 ->> 'missing'
      using errcode = 'MLLT4';
  elsif v_count > 1 then
    raise exception '% people have a detail missing: %. Add it on their pages, or send to the others.', v_count, (
      select string_agg((x ->> 'name') || ' (' || (x ->> 'missing') || ')', ', ') from (
        select x from jsonb_array_elements(p_rows) with ordinality e(x, n) order by n limit 5) y
    ) || case when v_count > 5 then ' and ' || (v_count - 5) || ' more' else '' end using errcode = 'MLLT4';
  end if;
end;
$$;

-- Sends one letter to people, or to a group. p_version_id is the text the sender looked at.
-- p_leave_out_missing: "send to the others". p_replaces: one person's signed letter this takes the place of.
create function private.send_letter(
  p_organisation_id uuid, p_template_id uuid, p_version_id uuid, p_audience text, p_worker_ids uuid[],
  p_department_ids uuid[], p_categories public.worker_category[], p_office_ids uuid[], p_due_days integer,
  p_new_joiners boolean, p_leave_out_missing boolean, p_replaces uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_version public.letter_template_versions;
  v_template public.letter_templates;
  v_people uuid[];
  v_signer record;
  v_today date := private.org_today(p_organisation_id);
  v_send uuid[];
  v_missing jsonb;
  v_counts jsonb;
  v_policy uuid;
  v_due date;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  if p_version_id is null then
    raise exception 'Look at the letter first.' using errcode = 'MLLT5';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('letters_send:' || p_organisation_id::text, 0));
  v_version := private.letter_version_for_use(p_organisation_id, p_template_id, p_version_id);
  select t.* into v_template from public.letter_templates t where t.id = p_template_id;
  select * into v_signer from private.letter_signer(p_organisation_id, v_uid);
  if p_due_days is not null then
    if p_due_days not between 1 and 365 then
      raise exception 'Give them 1 to 365 days.' using errcode = 'MLLT3';
    end if;
    v_due := v_today + p_due_days;
  end if;
  if p_audience = 'people' then
    v_people := array(select distinct u from unnest(p_worker_ids) u where u is not null);
    if cardinality(v_people) not between 1 and 500 then
      raise exception 'Choose 1 to 500 people.' using errcode = 'MLLT9';
    end if;
    if exists (select 1 from unnest(v_people) u where not exists (
        select 1 from public.workers w where w.organisation_id = p_organisation_id and w.id = u)) then
      raise exception 'That person wasn''t found.' using errcode = 'MLLT2';
    end if;
  else
    if v_template.kind <> 'confirm' then
      raise exception 'A letter to sign goes to people you choose, not to a group.' using errcode = 'MLLT3';
    end if;
    perform private.letter_audience_checked(p_organisation_id, p_audience, p_department_ids, p_categories, p_office_ids);
    v_people := array(select private.letter_audience(p_organisation_id, p_audience, p_department_ids, p_categories, p_office_ids));
    if cardinality(v_people) > 5000 then
      raise exception 'That is more than 5,000 people. Send it to a part of them at a time.' using errcode = 'MLLT9';
    end if;
  end if;
  if (select count(*) from public.letters l where l.organisation_id = p_organisation_id
      and l.sent_at > now() - interval '24 hours') + cardinality(v_people) > 20000 then
    raise exception 'That''s 20,000 letters today, the most a company sends in a day.' using errcode = 'MLLT9';
  end if;

  with s as materialized (
    select x.worker_id, x.outcome, x.missing from private.letter_sorting(v_version, v_template.kind, v_people, v_uid, v_today) x
  )
  select coalesce(array_agg(s.worker_id) filter (where s.outcome = 'send'), '{}'),
    jsonb_build_object('own', count(*) filter (where s.outcome = 'own'), 'left', count(*) filter (where s.outcome = 'left'),
      'waiting', count(*) filter (where s.outcome = 'waiting'), 'has', count(*) filter (where s.outcome = 'has'),
      'missing', count(*) filter (where s.outcome = 'missing')),
    coalesce(jsonb_agg(jsonb_build_object('name', btrim(w.first_name || ' ' || w.last_name),
      'missing', (select string_agg(private.letter_blank_name(b), ' or ') from unnest(s.missing) b))
      order by lower(w.last_name), lower(w.first_name), w.id) filter (where s.outcome = 'missing'), '[]'::jsonb)
  into v_send, v_counts, v_missing
  from s join public.workers w on w.id = s.worker_id;
  if not coalesce(p_leave_out_missing, false) then
    perform private.letter_missing_stop(v_missing);
  end if;
  if p_audience = 'people' and cardinality(v_people) = 1 and (v_counts ->> 'own')::integer = 1 then
    raise exception 'Somebody else handles your own letters.' using errcode = 'MLLTA';
  end if;
  if cardinality(v_send) = 0 then
    raise exception 'Nobody is left to send it to: they have it already, have left, or a detail is missing.' using errcode = 'MLLT3';
  end if;

  if p_replaces is not null and (cardinality(v_send) <> 1 or v_template.kind <> 'sign' or not exists (
    select 1 from public.letters l
    where l.organisation_id = p_organisation_id and l.id = p_replaces and l.worker_id = v_send[1]
      and l.kind = 'sign' and l.status in ('signed', 'paper')
      and not exists (select 1 from public.letters n where n.replaces = l.id and n.status = 'sent')
  )) then
    raise exception 'Choose a signed letter of this person, with no other waiting to take its place.' using errcode = 'MLLT2';
  end if;

  if p_audience <> 'people' then
    -- A new send of the same policy takes over from the one before for whoever joins later.
    if coalesce(p_new_joiners, false) then
      update public.policy_sends s set stopped_at = now(), stopped_by = v_uid
      where s.organisation_id = p_organisation_id and s.template_id = v_template.id and s.new_joiners and s.stopped_at is null
        and s.audience = p_audience and s.department_ids = coalesce(p_department_ids, '{}')
        and s.categories = coalesce(p_categories, '{}') and s.office_ids = coalesce(p_office_ids, '{}');
    end if;
    insert into public.policy_sends (organisation_id, template_id, template_version_id, private, audience, department_ids,
      categories, office_ids, due_days, new_joiners, sent_by, signer_name, signer_role, people)
    values (p_organisation_id, v_template.id, v_version.id, v_template.private, p_audience,
      case when p_audience = 'departments' then p_department_ids else '{}' end,
      case when p_audience = 'categories' then p_categories else '{}' end,
      case when p_audience = 'offices' then p_office_ids else '{}' end,
      p_due_days, coalesce(p_new_joiners, false), v_uid, v_signer.signer_name, v_signer.signer_role, cardinality(v_send))
    returning id into v_policy;
  end if;
  perform private.send_letters_now(v_version, v_send, v_uid, v_signer.signer_name, v_signer.signer_role, v_signer.signer_email, v_due, v_policy, p_replaces, v_today);
  return v_counts || jsonb_build_object('sent', cardinality(v_send), 'policy_send_id', v_policy);
end;
$$;

-- No more of a policy to people who join later; and, when told to, back from everybody who hasn't answered.
create function private.stop_policy_send(p_organisation_id uuid, p_policy_send_id uuid, p_withdraw boolean, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.policy_sends;
  v_count integer := 0;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  perform pg_advisory_xact_lock(hashtextextended('letters_send:' || p_organisation_id::text, 0));
  select s.* into v_row from public.policy_sends s
  where s.organisation_id = p_organisation_id and s.id = p_policy_send_id for update;
  if v_row.id is null or not private.handles_letter(p_organisation_id, 'confirm', v_row.private) then
    raise exception 'That wasn''t found.' using errcode = 'MLLT2';
  end if;
  if v_row.stopped_at is null then
    update public.policy_sends s set stopped_at = now(), stopped_by = v_uid where s.id = v_row.id;
  end if;
  if coalesce(p_withdraw, false) then
    if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 300 or private.has_personal_number(p_reason) then
      raise exception 'Say why, in up to 300 characters and with no personal numbers. They read this.' using errcode = '22023';
    end if;
    update public.letters l set status = 'withdrawn', withdrawn_kind = 'mistake', answered_at = now(), ended_by = v_uid, reason = btrim(p_reason)
    where l.organisation_id = p_organisation_id and l.policy_send_id = v_row.id and l.status = 'sent'
      and l.worker_id not in (select private.my_identity_worker_ids());
    get diagnostics v_count = row_count;
  end if;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. After sending: withdraw, on paper, remind
-- ---------------------------------------------------------------------------------------------

-- p_wrong_person: it was about somebody else, so a copy of this person's data says only that one was sent and taken back.
create function private.withdraw_letter(p_organisation_id uuid, p_letter_id uuid, p_reason text, p_wrong_person boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.letters;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 300 or private.has_personal_number(p_reason) then
    raise exception 'Say why, in up to 300 characters and with no personal numbers. They read this.' using errcode = '22023';
  end if;
  select l.* into v_row from public.letters l where l.organisation_id = p_organisation_id and l.id = p_letter_id for update;
  if v_row.id is null or not private.handles_letter(p_organisation_id, v_row.kind, v_row.private) then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  perform private.letters_not_own(v_row.worker_id);
  if v_row.status in ('signed', 'paper', 'replaced') then
    raise exception 'A signed letter stays. Send a new one that takes its place.' using errcode = 'MLLT2';
  end if;
  if v_row.status <> 'sent' then
    raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
  end if;
  update public.letters l set status = 'withdrawn', withdrawn_kind = case when coalesce(p_wrong_person, false) then 'wrong_person' else 'mistake' end, answered_at = now(), ended_by = v_uid, reason = btrim(p_reason)
  where l.id = v_row.id;
end;
$$;

-- What a newly signed letter (or paper) was to take the place of steps back.
create function private.letter_takes_place(p_letter_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.letters o set status = 'replaced', replaced_by = n.id, replaced_at = now()
  from public.letters n
  where n.id = p_letter_id and o.id = n.replaces and o.status in ('signed', 'paper')
$$;

-- "They signed on paper": the letter points at the scan, which HR put in the person's Documents.
create function private.letter_signed_on_paper(p_organisation_id uuid, p_letter_id uuid, p_document_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.letters;
begin
  perform private.letters_not_lira();
  v_uid := private.letters_caller(p_organisation_id, array['owner', 'hr']);
  perform private.assert_section_on(p_organisation_id, 'documents');
  select l.* into v_row from public.letters l where l.organisation_id = p_organisation_id and l.id = p_letter_id for update;
  if v_row.id is null then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  perform private.letters_not_own(v_row.worker_id);
  if v_row.status <> 'sent' then
    raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
  end if;
  -- One that is current, restricted, theirs, put there by a manager since the letter was sent, and not of another letter.
  if not exists (
    select 1 from public.worker_documents d join public.document_types t on t.id = d.document_type_id
    where d.organisation_id = p_organisation_id and d.id = p_document_id and d.worker_id = v_row.worker_id
      and d.status = 'active' and d.source in ('manager', 'moved') and t.restricted and d.created_at >= v_row.sent_at
      and not exists (select 1 from public.letters x where x.document_id = d.id)
  ) then
    raise exception 'Add the scan to their Documents first, under a restricted type, then choose it.' using errcode = 'MLLT3';
  end if;
  update public.letters l set status = 'paper', answered_at = now(), ended_by = v_uid, document_id = p_document_id
  where l.id = v_row.id;
  perform private.letter_takes_place(v_row.id);
end;
$$;

-- A scan corrected in Documents: put under the right type, the letter follows it; taken away, the letter
-- waits again. While Letters is off, or anything else stands in the way, the daily job does it later.
create function private.letter_papers_follow(p_document_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select l.id, l.organisation_id, d.moved_to, d.withdrawn_kind, w.status = 'active' as working
    from public.letters l
    join public.worker_documents d on d.id = l.document_id and d.status = 'withdrawn'
    join public.workers w on w.id = l.worker_id
    where l.status = 'paper' and (p_document_id is null or d.id = p_document_id)
    limit 500
  loop
    if private.section_off(r.organisation_id, 'letters') and auth.uid() is not null then
      continue;
    end if;
    if r.withdrawn_kind = 'wrong_details' and exists (
      select 1 from public.worker_documents n where n.id = r.moved_to and n.status = 'active') then
      update public.letters l set document_id = r.moved_to where l.id = r.id;
    else
      update public.letters l
      set status = case when r.working and not exists (
            select 1 from public.letters o where o.worker_id = l.worker_id and o.template_id = l.template_id and o.status = 'sent')
          then 'sent' else 'cancelled' end,
        answered_at = case when r.working and not exists (
            select 1 from public.letters o where o.worker_id = l.worker_id and o.template_id = l.template_id and o.status = 'sent')
          then null else now() end,
        ended_by = null, document_id = null
      where l.id = r.id;
      -- What it had taken the place of is in force again.
      update public.letters o
      set status = case when exists (select 1 from public.letter_signatures s where s.letter_id = o.id) then 'signed' else 'paper' end,
        replaced_by = null, replaced_at = null
      where o.replaced_by = r.id and o.status = 'replaced';
    end if;
  end loop;
end;
$$;

-- One more notice about a waiting letter. At most one in 3 days a letter; the inbox item says no more than
-- the first one did.
create function private.remind_of_letters(p_organisation_id uuid, p_letter_ids uuid[], p_due boolean)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  with pick as materialized (
    select l.id, l.worker_id, l.kind, gen_random_uuid() as item_id
    from public.letters l
    join public.workers w on w.id = l.worker_id and w.status = 'active'
    where l.organisation_id = p_organisation_id and l.id = any (p_letter_ids) and l.status = 'sent'
      and (p_due or coalesce(l.reminded_at, l.sent_at) <= now() - interval '3 days')
    for update of l
  ), item as (
    insert into public.inbox_items (id, organisation_id, worker_id, kind, title, body, link_path)
    select p.item_id, p_organisation_id, p.worker_id, 'letter_reminder', 'A letter is waiting for you',
      case p.kind when 'sign' then 'Open it in the app to read and answer it.' else 'Open it in the app and say you have read it.' end,
      '/m/letters/' || p.id
    from pick p
  ), mark as (
    update public.letters l set reminded_at = now(), due_reminded_at = case when p_due then now() else l.due_reminded_at end
    from pick p where l.id = p.id
  )
  select coalesce(jsonb_agg(jsonb_build_object('worker_id', p.worker_id, 'item_id', p.item_id, 'letter_id', p.id)), '[]'::jsonb)
  from pick p
$$;

-- "Remind them", on screen or by a Lira card a person confirmed.
create function private.remind_letters(p_organisation_id uuid, p_letter_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_hr boolean := private.has_role(p_organisation_id, array['owner', 'hr']);
  v_ids uuid[];
  v_out jsonb;
begin
  if coalesce(cardinality(p_letter_ids), 0) not between 1 and 500 then
    raise exception 'Choose 1 to 500 letters.' using errcode = 'MLLT9';
  end if;
  v_ids := array(
    select l.id from public.letters l
    where l.organisation_id = p_organisation_id and l.id = any (p_letter_ids) and (v_hr or not l.private)
      and l.worker_id not in (select private.my_identity_worker_ids()));
  v_out := private.remind_of_letters(p_organisation_id, v_ids, false);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  select p_organisation_id, v_uid, 'letter.reminded', 'letters', l.id,
    jsonb_strip_nulls(jsonb_build_object('worker_id', l.worker_id, 'template_id', l.template_id, 'private', l.private,
      'name', case when not l.private then l.name end))
  from public.letters l where l.id in (select (x ->> 'letter_id')::uuid from jsonb_array_elements(v_out) x);
  return v_out;
end;
$$;

-- A leaver can't sign in, so what they haven't answered is cancelled with their last day. Never in the way
-- of ending somebody's employment: while Letters is off the daily job does it.
create function private.workers_cancel_letters()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.section_off(new.organisation_id, 'letters') then
    update public.letters l set status = 'cancelled', answered_at = now()
    where l.organisation_id = new.organisation_id and l.worker_id = new.id and l.status = 'sent';
  end if;
  return null;
end;
$$;
create trigger workers_cancel_letters after update of status on public.workers
  for each row when (new.status = 'ended' and old.status is distinct from new.status)
  execute function private.workers_cancel_letters();

-- ---------------------------------------------------------------------------------------------
-- 9. The person's side
-- ---------------------------------------------------------------------------------------------

-- One's own letter, held for the answer.
create function private.my_letter_row(p_organisation_id uuid, p_letter_id uuid)
returns public.letters
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.letters;
begin
  perform private.letters_not_lira();
  perform private.assert_section_on(p_organisation_id, 'letters');
  -- MLCN1 or MLCN2 when the login isn't the employee's own, or they have left.
  select l.* into v_row from public.letters l
  where l.organisation_id = p_organisation_id and l.id = p_letter_id
    and l.worker_id = private.my_worker_in(p_organisation_id)
  for update;
  if v_row.id is null then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  return v_row;
end;
$$;

-- Whoever sent it doesn't answer it too: not by the login that sent it, nor through a record that login
-- speaks for, now or once.
create function private.letter_not_senders_own(p_letter public.letters)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_letter.sent_by = private.session_uid()
    or p_letter.worker_id in (select private.identity_worker_ids_for(p_letter.sent_by)) then
    raise exception 'You sent this letter, so you can''t answer it yourself. Ask another owner or HR to send it to you again.'
      using errcode = 'MLLTA';
  end if;
end;
$$;

create function private.my_letters(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
begin
  perform private.letters_not_lira();
  perform private.assert_section_on(p_organisation_id, 'letters');
  v_worker := private.my_worker_in(p_organisation_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'kind', x.kind, 'status', x.status,
      'sent_at', x.sent_at, 'due_on', x.due_on, 'answered_at', x.answered_at, 'reason', x.reason,
      'taken_back_by', case when x.status = 'withdrawn' then (select private.letter_clean(p.full_name) from public.profiles p where p.user_id = x.ended_by) end)
      order by (x.status = 'sent') desc, x.sent_at desc, x.id)
    from (
      select l.* from public.letters l
      where l.organisation_id = p_organisation_id and l.worker_id = v_worker and l.status <> 'cancelled'
      order by (l.status = 'sent') desc, l.sent_at desc, l.id limit 200
    ) x
  ), '[]'::jsonb);
end;
$$;

-- One of them, with its text, unless the company took it back.
create function private.my_letter(p_organisation_id uuid, p_letter_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_worker uuid;
  v_out jsonb;
begin
  perform private.letters_not_lira();
  perform private.assert_section_on(p_organisation_id, 'letters');
  v_worker := private.my_worker_in(p_organisation_id);
  select jsonb_build_object('id', l.id, 'name', l.name, 'kind', l.kind, 'status', l.status, 'sent_at', l.sent_at,
    'due_on', l.due_on, 'answered_at', l.answered_at, 'reason', l.reason,
    'taken_back_by', case when l.status = 'withdrawn' then (select private.letter_clean(p.full_name) from public.profiles p where p.user_id = l.ended_by) end,
    'signer_name', l.signer_name,
    'signer_role', l.signer_role, 'company_name', c.company_name, 'person_name', c.person_name,
    'body', case when l.status <> 'withdrawn' then c.body end, 'body_sha256', c.body_sha256,
    'pdf_sha256', c.sent_pdf_sha256, 'signed_copy', c.signed_pdf_sha256 is not null,
    'typed_name', s.typed_name, 'decline_reason', s.reason)
  into v_out
  from public.letters l
  join public.letter_contents c on c.letter_id = l.id
  left join public.letter_signatures s on s.letter_id = l.id
  where l.organisation_id = p_organisation_id and l.id = p_letter_id and l.worker_id = v_worker and l.status <> 'cancelled';
  if v_out is null then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  return v_out;
end;
$$;

-- The server's word that the PIN or password was typed again and right (the secret key only).
create function private.record_letter_check(
  p_organisation_id uuid, p_letter_id uuid, p_user_id uuid, p_session_id uuid, p_checked_with text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server checks a PIN or password.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.letters l
    join public.memberships m on m.organisation_id = l.organisation_id and m.worker_id = l.worker_id and m.user_id = p_user_id
    join auth.sessions s on s.id = p_session_id and s.user_id = p_user_id
    where l.organisation_id = p_organisation_id and l.id = p_letter_id and l.status = 'sent'
      and (m.role = 'worker') = (p_checked_with = 'pin')
  ) then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  delete from private.letter_checks c where c.at < now() - interval '1 day';
  insert into private.letter_checks (letter_id, user_id, session_id, checked_with)
  values (p_letter_id, p_user_id, p_session_id, p_checked_with);
end;
$$;

-- Letters and digits only, without accents' marks, in lower case: "Adébáyọ̀" and "adebayo" are the same.
create function private.letter_name_words(p_name text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array(select w from regexp_split_to_table(
    regexp_replace(lower(regexp_replace(normalize(coalesce(p_name, ''), NFD), '[\u0300-\u036f]', '', 'g')), '[^[:alnum:]]+', ' ', 'g'),
    '\s+') w where w <> '')
$$;

create function private.answer_letter(
  p_letter public.letters, p_answer text, p_statement text, p_typed_name text, p_reason text, p_checked_with text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_content public.letter_contents;
  v_pin timestamptz;
  v_invited timestamptz;
  v_invited_by text;
  v_by_sender boolean;
begin
  select c.* into v_content from public.letter_contents c where c.letter_id = p_letter.id;
  if p_checked_with = 'pin' then
    select k.pin_set_at into v_pin from public.worker_credentials k where k.worker_id = p_letter.worker_id;
    select i.created_at, coalesce(private.letter_clean(p.full_name), 'Metalira support'),
      coalesce(i.created_by = p_letter.sent_by, false)
    into v_invited, v_invited_by, v_by_sender
    from public.worker_invites i left join public.profiles p on p.user_id = i.created_by
    -- The one the PIN was set from, not a newer one nobody has used.
    where i.worker_id = p_letter.worker_id and i.used_at = v_pin order by i.created_at desc, i.id limit 1;
  end if;
  insert into public.letter_signatures (organisation_id, letter_id, worker_id, answer, statement, typed_name, reason,
    user_id, session_id, signed_in_with, checked_with, body_sha256, pdf_sha256, pin_set_at, invite_sent_at, invite_sent_by, invite_by_sender)
  values (p_letter.organisation_id, p_letter.id, p_letter.worker_id, p_answer, p_statement, p_typed_name, p_reason,
    private.session_uid(), (auth.jwt() ->> 'session_id')::uuid,
    (select string_agg(distinct e ->> 'method', ', ') from jsonb_array_elements(
      case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) e
      where jsonb_typeof(e) = 'object'),
    p_checked_with, v_content.body_sha256, v_content.sent_pdf_sha256, v_pin,
    v_invited, v_invited_by, v_by_sender);
  update public.letters l set status = p_answer, answered_at = now(), ended_by = private.session_uid() where l.id = p_letter.id;
end;
$$;

-- Signs. p_pdf_sha256 is the fingerprint of the PDF the person was shown. Pressed twice, it answers the
-- same and signs once.
create function private.sign_letter(
  p_organisation_id uuid, p_letter_id uuid, p_pdf_sha256 text, p_typed_name text, p_agreed boolean
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.letters := private.my_letter_row(p_organisation_id, p_letter_id);
  v_content public.letter_contents;
  v_name text := normalize(btrim(regexp_replace(coalesce(p_typed_name, ''), '\s+', ' ', 'g')), NFC);
  v_check private.letter_checks;
begin
  if v_row.status in ('signed', 'replaced') then
    return 'already';
  end if;
  if v_row.kind <> 'sign' or v_row.status <> 'sent' then
    raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
  end if;
  if not coalesce(p_agreed, false) then
    raise exception 'Tick "I agree to this letter" first.' using errcode = 'MLLT7';
  end if;
  select c.* into v_content from public.letter_contents c where c.letter_id = v_row.id;
  perform private.letter_not_senders_own(v_row);
  if v_content.sent_pdf_sha256 is null or v_content.sent_pdf_sha256 is distinct from p_pdf_sha256
    -- And still the stored file the fingerprint is of.
    or v_content.sent_pdf_object is distinct from private.letter_object(
      'staff-letters', private.letter_pdf_path(p_organisation_id, v_row.id, 'sent')) then
    raise exception 'Open the letter again before you sign.' using errcode = 'MLLT6';
  end if;
  if not (private.letter_name_words(v_content.person_name) <@ private.letter_name_words(v_name)) then
    raise exception 'Type your full name as the company has it: %.', v_content.person_name using errcode = 'MLLT7';
  end if;
  if private.letter_unprintable(v_name) is not null then
    raise exception 'A PDF can''t show %. Type your name without it.', private.letter_unprintable(v_name) using errcode = 'MLLT7';
  end if;
  select k.* into v_check from private.letter_checks k
  where k.letter_id = v_row.id and k.user_id = private.session_uid()
    and k.session_id = (auth.jwt() ->> 'session_id')::uuid and k.used_at is null and k.at > now() - interval '3 minutes'
  order by k.id desc limit 1 for update;
  if v_check.id is null then
    raise exception 'Type your PIN or password again to sign.' using errcode = 'MLLT7';
  end if;
  -- Whoever sent the letter could have given the person a new PIN and signed as them.
  if v_check.checked_with = 'pin' and exists (
    select 1 from public.worker_credentials k
    join public.worker_invites i on i.worker_id = k.worker_id and i.used_at = k.pin_set_at
    where k.worker_id = v_row.worker_id and k.pin_set_at > now() - interval '24 hours'
      and k.created_at < k.pin_set_at and i.created_by = v_row.sent_by
  ) then
    raise exception 'Your new PIN came from the person who sent this letter. Sign it 24 hours after you set the PIN, or ask somebody else to send the letter.'
      using errcode = 'MLLT7';
  end if;
  update private.letter_checks k set used_at = now() where k.id = v_check.id;
  perform private.answer_letter(v_row, 'signed', 'I agree to this letter', v_name, null, v_check.checked_with);
  perform private.letter_takes_place(v_row.id);
  return 'signed';
end;
$$;

-- "I have read this". p_body_sha256 is the fingerprint of the text the person was shown.
create function private.confirm_letter(p_organisation_id uuid, p_letter_id uuid, p_body_sha256 text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.letters := private.my_letter_row(p_organisation_id, p_letter_id);
begin
  if v_row.status = 'confirmed' then
    return 'already';
  end if;
  if v_row.kind <> 'confirm' or v_row.status <> 'sent' then
    raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
  end if;
  perform private.letter_not_senders_own(v_row);
  if not exists (select 1 from public.letter_contents c where c.letter_id = v_row.id and c.body_sha256 = p_body_sha256) then
    raise exception 'Open the letter again first.' using errcode = 'MLLT6';
  end if;
  perform private.answer_letter(v_row, 'confirmed', 'I have read this', null, null, null);
  return 'confirmed';
end;
$$;

-- "I don't agree", with why. Returns who sent it, for the email that says somebody declined.
create function private.decline_letter(p_organisation_id uuid, p_letter_id uuid, p_reason text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.letters := private.my_letter_row(p_organisation_id, p_letter_id);
begin
  if v_row.status = 'declined' then
    return 'already';
  end if;
  if v_row.kind <> 'sign' or v_row.status <> 'sent' then
    raise exception 'That letter was answered or closed already.' using errcode = 'MLLT2';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Say why, in up to 500 characters.' using errcode = 'MLLT7';
  end if;
  perform private.answer_letter(v_row, 'declined', 'I don''t agree', null, btrim(p_reason), null);
  return 'declined';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 10. The manager's lists, and the files
-- ---------------------------------------------------------------------------------------------

-- What this manager may know of: an owner all; HR and super admins all but their own; admins and ops
-- managers those that aren't private, but their own.
create function private.letters_known(p_organisation_id uuid)
returns setof public.letters
language sql
stable
security definer
set search_path = ''
as $$
  select l.* from public.letters l
  where l.organisation_id = p_organisation_id
    and ((select private.has_role(p_organisation_id, array['owner', 'hr'])) or not l.private)
    and ((select private.has_role(p_organisation_id, array['owner']))
      or l.worker_id not in (select private.my_identity_worker_ids()))
$$;

-- People > Letters. p_list: waiting, late (waiting past the date), answered, declined, all.
create function private.letters_list(
  p_organisation_id uuid, p_list text, p_template_id uuid, p_worker_id uuid, p_policy_send_id uuid,
  p_limit integer, p_offset integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := private.org_today(p_organisation_id);
begin
  perform private.letters_not_lira();
  perform private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  if p_list is null or p_list not in ('waiting', 'late', 'answered', 'declined', 'all') then
    raise exception 'Choose a list.' using errcode = '22023';
  end if;
  return (
    with known as materialized (
      select l.* from private.letters_known(p_organisation_id) l
      where (p_template_id is null or l.template_id = p_template_id)
        and (p_worker_id is null or l.worker_id = p_worker_id)
        and (p_policy_send_id is null or l.policy_send_id = p_policy_send_id)
    ), picked as materialized (
      select k.* from known k
      where case p_list when 'waiting' then k.status = 'sent' when 'late' then k.status = 'sent' and k.due_on < v_today
        when 'answered' then k.status in ('signed', 'confirmed', 'paper', 'replaced')
        when 'declined' then k.status = 'declined' else true end
    ), page as (
      select p.*, btrim(w.first_name || ' ' || w.last_name) as person, w.staff_id,
        row_number() over (order by case when p_list in ('waiting', 'late') then p.due_on end nulls last,
          coalesce(p.answered_at, p.sent_at) desc, lower(w.last_name), lower(w.first_name), p.id) as n
      from picked p join public.workers w on w.id = p.worker_id
      order by n limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
    ), logins as materialized (
      select x from private.letter_workers_with_login(p_organisation_id, array(select worker_id from page)) x
    )
    select jsonb_build_object(
      'counts', (select jsonb_build_object('waiting', count(*) filter (where k.status = 'sent'),
        'late', count(*) filter (where k.status = 'sent' and k.due_on < v_today),
        'answered', count(*) filter (where k.status in ('signed', 'confirmed', 'paper', 'replaced')),
        'declined', count(*) filter (where k.status = 'declined'), 'all', count(*),
        -- Signed copies that wait for Documents to be switched on.
        'unfiled', count(*) filter (where k.kind = 'sign' and k.status in ('signed', 'replaced') and k.document_id is null)) from known k),
      'total', (select count(*) from picked),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'worker_id', x.worker_id, 'person', x.person,
        'staff_id', x.staff_id, 'name', x.name, 'template_id', x.template_id, 'kind', x.kind, 'private', x.private,
        'is_contract', x.is_contract, 'status', x.status, 'sent_at', x.sent_at, 'due_on', x.due_on,
        'late', coalesce(x.status = 'sent' and x.due_on < v_today, false), 'answered_at', x.answered_at,
        'reminded_at', x.reminded_at, 'document_id', x.document_id,
        'can_sign_in', x.worker_id in (select l.x from logins l)) order by x.n) from page x), '[]'::jsonb))
  );
end;
$$;

-- How far each letter has got, newest first.
create function private.letters_by_template(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.letters_not_lira();
  perform private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  return coalesce((
    select jsonb_agg(jsonb_build_object('template_id', x.template_id, 'name', t.name, 'kind', t.kind, 'private', t.private,
      'sent', x.sent, 'waiting', x.waiting, 'answered', x.answered, 'declined', x.declined, 'last_sent', x.last_sent)
      order by x.last_sent desc, t.id)
    from (
      select k.template_id, count(*) as sent, count(*) filter (where k.status = 'sent') as waiting,
        count(*) filter (where k.status in ('signed', 'confirmed', 'paper', 'replaced')) as answered,
        count(*) filter (where k.status = 'declined') as declined, max(k.sent_at) as last_sent
      from private.letters_known(p_organisation_id) k where k.status not in ('withdrawn', 'cancelled')
      group by k.template_id
    ) x
    join public.letter_templates t on t.id = x.template_id
  ), '[]'::jsonb);
end;
$$;

-- What was sent to a group, newest first. paused: people who join get no more of it, because whoever sent it
-- has left or lost the role; HR sends it again, or stops it.
create function private.letter_sends(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_hr boolean := private.has_role(p_organisation_id, array['owner', 'hr']);
begin
  perform private.letters_not_lira();
  perform private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'template_id', x.template_id, 'name', t.name, 'people', x.people,
      'sent_at', x.sent_at, 'new_joiners', x.new_joiners, 'stopped', x.stopped_at is not null, 'signer_name', x.signer_name,
      'paused', x.new_joiners and x.stopped_at is null and not private.policy_sender_ok(x)) order by x.sent_at desc, x.id)
    from (select s.* from public.policy_sends s where s.organisation_id = p_organisation_id and (v_hr or not s.private)
      order by (s.new_joiners and s.stopped_at is null) desc, s.sent_at desc, s.id limit 50) x
    join public.letter_templates t on t.id = x.template_id
  ), '[]'::jsonb);
end;
$$;

-- One letter's page: the facts, never the text.
create function private.letter_facts(p_organisation_id uuid, p_letter_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.letters;
  v_hr boolean;
begin
  perform private.letters_not_lira();
  perform private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  select l.* into v_row from private.letters_known(p_organisation_id) l where l.id = p_letter_id;
  if v_row.id is null then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  v_hr := private.has_role(p_organisation_id, array['owner', 'hr']);
  return (
    select jsonb_build_object('id', v_row.id, 'worker_id', v_row.worker_id,
      'person', btrim(w.first_name || ' ' || w.last_name), 'staff_id', w.staff_id, 'working', w.status = 'active',
      'can_sign_in', exists (select 1 from private.letter_workers_with_login(p_organisation_id, array[v_row.worker_id])),
      'name', v_row.name, 'kind', v_row.kind, 'private', v_row.private, 'is_contract', v_row.is_contract,
      'contains_pay', v_row.contains_pay,
      'version', (select v.version from public.letter_template_versions v where v.id = v_row.template_version_id),
      'template_id', v_row.template_id, 'status', v_row.status, 'sent_at', v_row.sent_at, 'due_on', v_row.due_on,
      'signer_name', v_row.signer_name, 'signer_role', v_row.signer_role, 'signer_email', v_row.signer_email, 'answered_at', v_row.answered_at,
      'ended_by', case when v_row.status in ('withdrawn', 'paper') then (select p.full_name from public.profiles p where p.user_id = v_row.ended_by) end,
      'reason', v_row.reason, 'withdrawn_kind', v_row.withdrawn_kind, 'reminded_at', v_row.reminded_at, 'document_id', v_row.document_id,
      'replaces', v_row.replaces, 'replaced_by', v_row.replaced_by,
      'opens', v_hr and v_row.worker_id not in (select private.my_identity_worker_ids()) or private.has_role(p_organisation_id, array['owner']),
      'handles', private.handles_letter(p_organisation_id, v_row.kind, v_row.private)
        and v_row.worker_id not in (select private.my_identity_worker_ids()),
      'signature', case when v_hr then (select jsonb_build_object('answer', s.answer, 'typed_name', s.typed_name, 'reason', s.reason,
          'at', s.at, 'checked_with', s.checked_with, 'signed_in_with', s.signed_in_with, 'pdf_sha256', s.pdf_sha256,
          'body_sha256', s.body_sha256, 'pin_set_at', s.pin_set_at, 'invite_sent_at', s.invite_sent_at,
          'invite_sent_by', s.invite_sent_by, 'invite_by_sender', s.invite_by_sender) from public.letter_signatures s where s.letter_id = v_row.id) end,
      'signed_copy', case when v_hr then (select c.signed_pdf_sha256 from public.letter_contents c where c.letter_id = v_row.id) end,
      -- Scans that could be the paper they signed.
      'scans', case when v_hr and v_row.status = 'sent' then coalesce((
        select jsonb_agg(jsonb_build_object('id', d.id, 'type', t.name, 'added_at', d.created_at) order by d.created_at desc)
        from public.worker_documents d join public.document_types t on t.id = d.document_type_id
        where d.organisation_id = p_organisation_id and d.worker_id = v_row.worker_id and d.status = 'active'
          and d.source in ('manager', 'moved') and t.restricted and d.created_at >= v_row.sent_at
          and not exists (select 1 from public.letters x where x.document_id = d.id)), '[]'::jsonb) else '[]'::jsonb end)
    from public.workers w where w.id = v_row.worker_id
  );
end;
$$;

-- Opens the PDF: 'sent' (what they were shown) or 'signed' (the copy with the page of facts). The database
-- checks, counts it with the files opened from Documents (60 an hour) and logs a manager's opening; the
-- server sends the file. has: false while the server hasn't made it yet.
create function private.open_letter_file(p_organisation_id uuid, p_letter_id uuid, p_which text, p_own boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_row public.letters;
  v_content public.letter_contents;
begin
  perform private.letters_not_lira();
  if p_which is null or p_which not in ('sent', 'signed') then
    raise exception 'Choose which copy.' using errcode = '22023';
  end if;
  if coalesce(p_own, false) then
    perform private.assert_section_on(p_organisation_id, 'letters');
    select l.* into v_row from public.letters l
    where l.organisation_id = p_organisation_id and l.id = p_letter_id and l.worker_id = private.my_worker_in(p_organisation_id)
      and l.status not in ('withdrawn', 'cancelled');
  else
    perform private.letters_caller(p_organisation_id, array['owner', 'hr']);
    select l.* into v_row from private.letters_known(p_organisation_id) l where l.id = p_letter_id;
  end if;
  if v_row.id is null or v_uid is null then
    raise exception 'You can''t open that letter.' using errcode = 'MLLT2';
  end if;
  if p_which = 'signed' and (v_row.kind <> 'sign' or v_row.status not in ('signed', 'replaced')
    or not exists (select 1 from public.letter_signatures s where s.letter_id = v_row.id)) then
    raise exception 'It isn''t signed in the app.' using errcode = 'MLLT2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('staff_document_opens:' || v_uid::text, 0));
  delete from private.staff_document_opens o where o.user_id = v_uid and o.at < now() - interval '1 day';
  if (select count(*) from private.staff_document_opens o
      where o.user_id = v_uid and o.at > now() - interval '1 hour') >= 60 then
    raise exception 'You opened 60 files in the last hour. Try again later.' using errcode = 'MLLT9';
  end if;
  insert into private.staff_document_opens (user_id, document_id, own) values (v_uid, v_row.id, coalesce(p_own, false));
  if not coalesce(p_own, false) then
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
    values (p_organisation_id, v_uid, 'letter.opened', 'letters', v_row.id,
      jsonb_strip_nulls(jsonb_build_object('worker_id', v_row.worker_id, 'template_id', v_row.template_id,
        'private', v_row.private, 'copy', p_which, 'name', case when not v_row.private then v_row.name end)));
  end if;
  select c.* into v_content from public.letter_contents c where c.letter_id = v_row.id;
  return jsonb_build_object('has', case p_which when 'sent' then v_content.sent_pdf_sha256 else v_content.signed_pdf_sha256 end is not null,
    'sha256', case p_which when 'sent' then v_content.sent_pdf_sha256 else v_content.signed_pdf_sha256 end);
end;
$$;

create function private.letters_server_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this with letters.' using errcode = '42501';
  end if;
end;
$$;

-- Records a PDF the server made and stored, once. The first one recorded stands: the answer is its
-- fingerprint, whoever asks. The server stores without overwriting and works the fingerprint out from what
-- is stored; which object that was is kept with it.
create function private.record_letter_pdf(
  p_organisation_id uuid, p_letter_id uuid, p_which text, p_sha256 text, p_size_bytes integer
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.letters;
  v_content public.letter_contents;
begin
  perform private.letters_server_only();
  select l.* into v_row from public.letters l where l.organisation_id = p_organisation_id and l.id = p_letter_id for update;
  select c.* into v_content from public.letter_contents c where c.letter_id = v_row.id for update;
  if v_content.letter_id is null or p_which is null or p_which not in ('sent', 'signed') then
    raise exception 'That letter wasn''t found.' using errcode = 'MLLT2';
  end if;
  if p_which = 'sent' and v_content.sent_pdf_sha256 is not null then
    return v_content.sent_pdf_sha256;
  elsif p_which = 'signed' and v_content.signed_pdf_sha256 is not null then
    return v_content.signed_pdf_sha256;
  end if;
  -- Signed from here on, so what they were shown can only have been the text itself.
  if p_which = 'signed' and not exists (
    select 1 from public.letter_signatures s where s.letter_id = v_row.id and s.answer = 'signed') then
    raise exception 'It isn''t signed in the app.' using errcode = 'MLLT2';
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'staff-letters' and o.name = private.letter_pdf_path(p_organisation_id, p_letter_id, p_which)
      and (o.metadata ->> 'size')::bigint = p_size_bytes and o.metadata ->> 'mimetype' = 'application/pdf'
  ) then
    raise exception 'The PDF isn''t stored.' using errcode = 'MLLT6';
  end if;
  if p_which = 'sent' then
    update public.letter_contents c set sent_pdf_sha256 = p_sha256, sent_pdf_bytes = p_size_bytes, sent_pdf_at = now(),
      sent_pdf_object = private.letter_object('staff-letters', private.letter_pdf_path(p_organisation_id, p_letter_id, 'sent'))
    where c.letter_id = v_row.id;
  else
    update public.letter_contents c set signed_pdf_sha256 = p_sha256, signed_pdf_bytes = p_size_bytes, signed_pdf_at = now(),
      signed_pdf_object = private.letter_object('staff-letters', private.letter_pdf_path(p_organisation_id, p_letter_id, 'signed'))
    where c.letter_id = v_row.id;
  end if;
  return p_sha256;
end;
$$;

-- The "Signed letters" type of a company, made the first time one is filed.
create function private.letters_document_type(p_organisation_id uuid, p_actor uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('document_types:' || p_organisation_id::text, 0));
  select t.id into v_id from public.document_types t where t.organisation_id = p_organisation_id and t.for_letters;
  if v_id is null then
    insert into public.document_types (organisation_id, name, restricted, for_letters, created_by)
    select p_organisation_id, case when exists (
        select 1 from public.document_types t where t.organisation_id = p_organisation_id and t.status = 'active'
          and lower(t.name) = 'signed letters')
      then 'Signed letters (from Letters)' else 'Signed letters' end, true, true, p_actor
    returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- Puts the signed copy on the person's file (2.1), under the letter's own number. The server has put the
-- same bytes in the Documents store a moment ago. Refused while Documents is off: the daily job tries again.
create function private.file_signed_letter(p_organisation_id uuid, p_letter_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.letters;
  v_content public.letter_contents;
  v_type uuid;
  v_id uuid := gen_random_uuid();
  v_by uuid;
  v_before uuid;
begin
  perform private.letters_server_only();
  perform private.assert_section_on(p_organisation_id, 'documents');
  select l.worker_id into v_by from public.letters l where l.organisation_id = p_organisation_id and l.id = p_letter_id;
  perform private.lock_staff_documents(array[v_by]);
  v_by := null;
  select l.* into v_row from public.letters l where l.organisation_id = p_organisation_id and l.id = p_letter_id for update;
  if v_row.document_id is not null then
    return v_row.document_id;
  end if;
  select c.* into v_content from public.letter_contents c where c.letter_id = v_row.id;
  if v_row.id is null or v_row.kind <> 'sign' or v_row.status not in ('signed', 'replaced') or v_content.signed_pdf_sha256 is null then
    raise exception 'There is no signed copy to file.' using errcode = 'MLLT2';
  end if;
  -- Too new for the daily sweep of unused uploads (2 hours) to be taking it now.
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'staff-documents' and o.name = p_organisation_id::text || '/' || p_letter_id::text || '.pdf'
      and (o.metadata ->> 'size')::bigint = v_content.signed_pdf_bytes and o.created_at > now() - interval '90 minutes'
      -- The same bytes as the signed copy's: the store's own checksum of both.
      and split_part(v_content.signed_pdf_object, '|', 3) not in ('', '-')
      and o.metadata ->> 'eTag' = split_part(v_content.signed_pdf_object, '|', 3)
  ) or v_content.signed_pdf_object is distinct from private.letter_object(
      'staff-letters', private.letter_pdf_path(p_organisation_id, p_letter_id, 'signed')) then
    raise exception 'The PDF isn''t stored.' using errcode = 'MLLT6';
  end if;
  v_type := private.letters_document_type(p_organisation_id, v_row.sent_by);
  insert into public.worker_document_files (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
  values (v_row.id, p_organisation_id, 'pdf', 'application/pdf', p_organisation_id::text || '/' || v_row.id::text || '.pdf',
    v_content.signed_pdf_bytes, v_content.signed_pdf_sha256, v_row.sent_by);
  insert into public.worker_documents (id, organisation_id, worker_id, document_type_id, file_id, issued_on, source, status, created_by)
  values (v_id, p_organisation_id, v_row.worker_id, v_type, v_row.id,
    (v_row.answered_at at time zone coalesce((select o.timezone from public.organisations o where o.id = p_organisation_id), 'Africa/Lagos'))::date,
    'letter', 'active', v_row.sent_by);
  update public.letters l set document_id = v_id where l.id = v_row.id;
  -- The one it took the place of, and the one that took its place, whichever was filed first.
  select o.document_id into v_before from public.letters o
  where o.id = v_row.replaces and o.replaced_by = v_row.id
    and exists (select 1 from public.worker_documents d where d.id = o.document_id and d.source = 'letter');
  select n.document_id into v_by from public.letters n
  where n.id = v_row.replaced_by and exists (select 1 from public.worker_documents d where d.id = n.document_id and d.source = 'letter');
  update public.worker_documents d
  set status = 'replaced', replaced_from = 'active', replaced_by = case when d.id = v_before then v_id else v_by end,
    ended_at = now(), ended_by = v_row.sent_by
  where d.status = 'active' and (d.id = v_before or (d.id = v_id and v_by is not null));
  return v_id;
end;
$$;

-- Signed letters still without their signed copy or their place in Documents, for the daily job.
create function private.letters_to_finish(p_limit integer)
returns table (organisation_id uuid, letter_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.letters_server_only();
  return query
  select l.organisation_id, l.id
  from public.letters l
  join public.letter_contents c on c.letter_id = l.id
  where l.kind = 'sign' and l.document_id is null and l.status in ('signed', 'replaced')
    and exists (select 1 from public.letter_signatures s where s.letter_id = l.id)
    and (c.signed_pdf_sha256 is null or not private.section_off(l.organisation_id, 'documents'))
  order by l.answered_at
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 11. Counts for Home and the morning email, and what Lira may read
-- ---------------------------------------------------------------------------------------------

-- Late now; answered or declined in the last day; and declined in the last 14 days with nothing sent since.
create function private.letter_counts_for(p_organisation_id uuid, p_user_id uuid, p_hr boolean)
returns table (late integer, answered integer, declined integer, declined_open integer, paused integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (count(*) filter (where l.status = 'sent' and l.due_on < private.org_today(p_organisation_id)))::integer,
    (count(*) filter (where l.status in ('signed', 'confirmed') and l.answered_at > now() - interval '24 hours'))::integer,
    (count(*) filter (where l.status = 'declined' and l.answered_at > now() - interval '24 hours'))::integer,
    (count(*) filter (where l.status = 'declined' and l.answered_at > now() - interval '14 days' and not exists (
      select 1 from public.letters n where n.worker_id = l.worker_id and n.template_id = l.template_id and n.sent_at > l.answered_at)))::integer,
    -- For HR and owners: policies that stopped going to people who join, because their sender can't send now.
    case when p_hr then (select count(*)::integer from public.policy_sends s
      where s.organisation_id = p_organisation_id and s.new_joiners and s.stopped_at is null
        and not private.policy_sender_ok(s)) else 0 end
  from public.letters l
  where l.organisation_id = p_organisation_id and (p_hr or not l.private)
    and (l.status = 'sent' or l.answered_at > now() - interval '14 days')
    and l.worker_id not in (select private.identity_worker_ids_for(p_user_id))
$$;

create function private.letter_counts(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
begin
  return (select to_jsonb(c) from private.letter_counts_for(
    p_organisation_id, v_uid, private.has_role(p_organisation_id, array['owner', 'hr'])) c);
end;
$$;

-- "Who hasn't signed": the one list Lira may read, and what its reminder card picks from. Names, the
-- letter's name and the date. A private letter only for those who may know of it. No text, no pay.
create function private.unanswered_letters(p_organisation_id uuid, p_name text, p_late boolean, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.letters_caller(p_organisation_id, array['owner', 'hr', 'admin', 'ops_manager']);
  v_today date := private.org_today(p_organisation_id);
begin
  return (
    with x as materialized (
      select l.id, l.worker_id, l.name, l.kind, l.due_on, l.sent_at, l.reminded_at,
        btrim(w.first_name || ' ' || w.last_name) as person, w.staff_id, w.last_name, w.first_name
      from private.letters_known(p_organisation_id) l
      join public.workers w on w.id = l.worker_id and w.status = 'active'
      where l.status = 'sent' and l.worker_id not in (select private.my_identity_worker_ids())
        and (not coalesce(p_late, false) or l.due_on < v_today)
        and (nullif(btrim(coalesce(p_name, '')), '') is null or position(lower(btrim(p_name)) in lower(l.name)) > 0)
    )
    select jsonb_build_object('total', (select count(*) from x), 'people', (select count(distinct worker_id) from x),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'worker_id', p.worker_id, 'person', p.person,
        'staff_id', p.staff_id, 'letter', p.name, 'kind', p.kind, 'due_on', p.due_on, 'sent_at', p.sent_at,
        'late', coalesce(p.due_on < v_today, false),
        'can_remind', coalesce(p.reminded_at, p.sent_at) <= now() - interval '3 days')
        order by p.due_on nulls last, lower(p.last_name), lower(p.first_name), p.id)
        from (select * from x order by x.due_on nulls last, lower(x.last_name), lower(x.first_name), x.id
          limit least(greatest(coalesce(p_limit, 30), 1), 500)) p), '[]'::jsonb))
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 12. The daily job (the secret key only)
-- ---------------------------------------------------------------------------------------------

-- For each company with Letters on: policies to people who joined since they were sent, on their first day;
-- one reminder after 3 days and one on the date. Also what waited while Letters was off. Returns the inbox
-- items, for the emails.
create function private.letters_daily()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_org uuid;
  v_today date;
  s public.policy_sends;
  v_version public.letter_template_versions;
  v_people uuid[];
  v_failed integer := 0;
  v_joined integer := 0;
  v_items jsonb;
begin
  perform private.letters_server_only();
  update public.letters l set status = 'cancelled', answered_at = now()
  from public.workers w where l.status = 'sent' and w.id = l.worker_id and w.status = 'ended';
  perform private.letter_papers_follow(null);

  for v_org in
    select o.id from public.organisations o
    where o.letters_enabled and o.people_enabled and private.company_hold(o.id) is null order by o.id
  loop
    begin
      v_today := private.org_today(v_org);
      perform pg_advisory_xact_lock(hashtextextended('letters_send:' || v_org::text, 0));
      -- A read-only company (9.4) sends nothing new; what was sent is still reminded of.
      for s in
        select p.* from public.policy_sends p join public.letter_templates t on t.id = p.template_id and t.status = 'active'
        where p.organisation_id = v_org and p.new_joiners and p.stopped_at is null and private.policy_sender_ok(p)
          and not exists (select 1 from public.company_subscriptions c where c.organisation_id = v_org and c.status = 'read_only')
        order by p.sent_at, p.id
      loop
        select v.* into v_version from public.letter_template_versions v where v.id = s.template_version_id;
        v_people := array(
          select a.id from private.letter_audience(v_org, s.audience, s.department_ids, s.categories, s.office_ids) a(id)
          join public.workers w on w.id = a.id
          where w.start_date <= v_today and (w.created_at > s.sent_at or w.start_date > (s.sent_at at time zone 'UTC')::date)
            and not exists (select 1 from public.letters l where l.policy_send_id = s.id and l.worker_id = w.id and l.status <> 'cancelled'));
        if cardinality(v_people) > 0 then
          v_people := array(select x.worker_id from private.letter_sorting(v_version, 'confirm', v_people, s.sent_by, v_today) x
            where x.outcome = 'send');
        end if;
        if cardinality(v_people) > 0 then
          v_joined := v_joined + private.send_letters_now(v_version, v_people, s.sent_by, s.signer_name, s.signer_role,
            (select u.email from auth.users u where u.id = s.sent_by), case when s.due_days is not null then v_today + s.due_days end, s.id, null, v_today);
          select coalesce(jsonb_agg(jsonb_build_object('organisation_id', v_org, 'worker_id', l.worker_id, 'item_id', l.inbox_item_id,
            'reminder', false)), '[]'::jsonb) into v_items
          from public.letters l where l.policy_send_id = s.id and l.worker_id = any (v_people) and l.sent_at = now();
          v_out := v_out || v_items;
        end if;
      end loop;

      v_items := private.remind_of_letters(v_org, array(
        select l.id from public.letters l where l.organisation_id = v_org and l.status = 'sent'
          and l.due_on <= v_today and l.due_reminded_at is null and l.sent_at < now() - interval '12 hours'), true)
        || private.remind_of_letters(v_org, array(
        select l.id from public.letters l where l.organisation_id = v_org and l.status = 'sent'
          and l.reminded_at is null and l.sent_at <= now() - interval '3 days'), false);
      select v_out || coalesce(jsonb_agg(jsonb_build_object('organisation_id', v_org, 'worker_id', x ->> 'worker_id',
        'item_id', x ->> 'item_id', 'reminder', true)), '[]'::jsonb) into v_out
      from jsonb_array_elements(v_items) x;
    exception when others then
      -- One company's trouble never stops the next one's.
      raise warning 'letters_daily: % %', v_org, sqlstate;
      v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('notices', v_out, 'joiners', v_joined, 'failed', v_failed);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 13. Public wrappers and grants
-- ---------------------------------------------------------------------------------------------

create function public.save_letter_template(
  p_organisation_id uuid, p_name text, p_kind text, p_private boolean, p_is_contract boolean, p_body text,
  p_template_id uuid default null
)
returns jsonb language sql set search_path = '' as $$
  select private.save_letter_template(p_organisation_id, p_template_id, p_name, p_kind, p_private, p_is_contract, p_body)
$$;
create function public.archive_letter_template(p_organisation_id uuid, p_template_id uuid, p_archive boolean)
returns void language sql set search_path = '' as $$
  select private.archive_letter_template(p_organisation_id, p_template_id, p_archive)
$$;
create function public.letter_preview(
  p_organisation_id uuid, p_template_id uuid, p_audience text, p_worker_ids uuid[] default null,
  p_department_ids uuid[] default null, p_categories public.worker_category[] default null,
  p_office_ids uuid[] default null, p_show_worker_id uuid default null
)
returns jsonb language sql set search_path = '' as $$
  select private.letter_preview(p_organisation_id, p_template_id, p_audience, p_worker_ids, p_department_ids,
    p_categories, p_office_ids, p_show_worker_id)
$$;
create function public.send_letter(
  p_organisation_id uuid, p_template_id uuid, p_version_id uuid, p_audience text, p_worker_ids uuid[] default null,
  p_department_ids uuid[] default null, p_categories public.worker_category[] default null,
  p_office_ids uuid[] default null, p_due_days integer default null, p_new_joiners boolean default false,
  p_leave_out_missing boolean default false, p_replaces uuid default null
)
returns jsonb language sql set search_path = '' as $$
  select private.send_letter(p_organisation_id, p_template_id, p_version_id, p_audience, p_worker_ids, p_department_ids,
    p_categories, p_office_ids, p_due_days, p_new_joiners, p_leave_out_missing, p_replaces)
$$;
create function public.stop_policy_send(
  p_organisation_id uuid, p_policy_send_id uuid, p_withdraw boolean default false, p_reason text default null
)
returns integer language sql set search_path = '' as $$
  select private.stop_policy_send(p_organisation_id, p_policy_send_id, p_withdraw, p_reason)
$$;
create function public.withdraw_letter(
  p_organisation_id uuid, p_letter_id uuid, p_reason text, p_wrong_person boolean default false
)
returns void language sql set search_path = '' as $$
  select private.withdraw_letter(p_organisation_id, p_letter_id, p_reason, p_wrong_person)
$$;
create function public.letter_signed_on_paper(p_organisation_id uuid, p_letter_id uuid, p_document_id uuid)
returns void language sql set search_path = '' as $$
  select private.letter_signed_on_paper(p_organisation_id, p_letter_id, p_document_id)
$$;
create function public.remind_letters(p_organisation_id uuid, p_letter_ids uuid[])
returns jsonb language sql set search_path = '' as $$
  select private.remind_letters(p_organisation_id, p_letter_ids)
$$;
create function public.my_letters(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.my_letters(p_organisation_id) $$;
create function public.my_letter(p_organisation_id uuid, p_letter_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.my_letter(p_organisation_id, p_letter_id) $$;
create function public.sign_letter(
  p_organisation_id uuid, p_letter_id uuid, p_pdf_sha256 text, p_typed_name text, p_agreed boolean
)
returns text language sql set search_path = '' as $$
  select private.sign_letter(p_organisation_id, p_letter_id, p_pdf_sha256, p_typed_name, p_agreed)
$$;
create function public.confirm_letter(p_organisation_id uuid, p_letter_id uuid, p_body_sha256 text)
returns text language sql set search_path = '' as $$
  select private.confirm_letter(p_organisation_id, p_letter_id, p_body_sha256)
$$;
create function public.decline_letter(p_organisation_id uuid, p_letter_id uuid, p_reason text)
returns text language sql set search_path = '' as $$
  select private.decline_letter(p_organisation_id, p_letter_id, p_reason)
$$;
create function public.letters_list(
  p_organisation_id uuid, p_list text, p_template_id uuid default null, p_worker_id uuid default null,
  p_policy_send_id uuid default null, p_limit integer default 50, p_offset integer default 0
)
returns jsonb language sql stable set search_path = '' as $$
  select private.letters_list(p_organisation_id, p_list, p_template_id, p_worker_id, p_policy_send_id, p_limit, p_offset)
$$;
create function public.letters_by_template(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.letters_by_template(p_organisation_id) $$;
create function public.letter_sends(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.letter_sends(p_organisation_id) $$;
create function public.letter_facts(p_organisation_id uuid, p_letter_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.letter_facts(p_organisation_id, p_letter_id) $$;
create function public.open_letter_file(p_organisation_id uuid, p_letter_id uuid, p_which text, p_own boolean default false)
returns jsonb language sql set search_path = '' as $$
  select private.open_letter_file(p_organisation_id, p_letter_id, p_which, p_own)
$$;
create function public.letter_counts(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.letter_counts(p_organisation_id) $$;
create function public.unanswered_letters(
  p_organisation_id uuid, p_name text default null, p_late boolean default false, p_limit integer default 30
)
returns jsonb language sql stable set search_path = '' as $$
  select private.unanswered_letters(p_organisation_id, p_name, p_late, p_limit)
$$;
create function public.record_letter_check(
  p_organisation_id uuid, p_letter_id uuid, p_user_id uuid, p_session_id uuid, p_checked_with text
)
returns void language sql set search_path = '' as $$
  select private.record_letter_check(p_organisation_id, p_letter_id, p_user_id, p_session_id, p_checked_with)
$$;
create function public.record_letter_pdf(
  p_organisation_id uuid, p_letter_id uuid, p_which text, p_sha256 text, p_size_bytes integer
)
returns text language sql set search_path = '' as $$
  select private.record_letter_pdf(p_organisation_id, p_letter_id, p_which, p_sha256, p_size_bytes)
$$;
create function public.file_signed_letter(p_organisation_id uuid, p_letter_id uuid)
returns uuid language sql set search_path = '' as $$ select private.file_signed_letter(p_organisation_id, p_letter_id) $$;
create function public.letters_to_finish(p_limit integer default 100)
returns table (organisation_id uuid, letter_id uuid) language sql stable set search_path = '' as $$
  select * from private.letters_to_finish(p_limit)
$$;
create function public.letters_daily()
returns jsonb language sql set search_path = '' as $$ select private.letters_daily() $$;

do $grants$
declare
  v_fn regprocedure;
  v_open constant text[] := array['save_letter_template', 'archive_letter_template', 'letter_preview', 'send_letter',
    'stop_policy_send', 'withdraw_letter', 'letter_signed_on_paper', 'remind_letters', 'my_letters', 'my_letter', 'sign_letter',
    'confirm_letter', 'decline_letter', 'letters_list', 'letters_by_template', 'letter_sends', 'letter_facts', 'open_letter_file',
    'letter_counts', 'unanswered_letters'];
  v_server constant text[] := array['record_letter_check', 'record_letter_pdf', 'file_signed_letter', 'letters_to_finish', 'letters_daily'];
  v_inner constant text[] := array['letters_not_lira', 'letters_history', 'letter_templates_guard', 'policy_sends_guard',
    'letters_guard', 'letter_contents_guard', 'letter_signatures_check', 'letters_audit', 'letter_templates_audit',
    'policy_sends_audit', 'letters_caller', 'handles_letter', 'letters_not_own', 'letter_version_for_use', 'letter_signer',
    'letter_details', 'letter_fill', 'letter_workers_with_login', 'letter_audience', 'letter_audience_checked',
    'letter_sorting', 'send_letters_now', 'letter_missing_stop', 'letter_takes_place', 'letter_papers_follow',
    'remind_of_letters', 'workers_cancel_letters', 'my_letter_row', 'answer_letter', 'letters_known', 'letters_server_only',
    'letters_document_type', 'letter_counts_for', 'letter_clean', 'letter_naira', 'letter_blanks', 'letter_blanks_in',
    'letter_blank_name', 'letter_unprintable', 'letter_pdf_path', 'letter_name_words', 'letter_has_figure', 'letter_object', 'policy_sender_ok', 'letter_not_senders_own'];
begin
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open || v_server || v_inner)
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open)
  loop
    execute format('grant execute on function %s to authenticated', v_fn);
  end loop;
  for v_fn in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_server)
  loop
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end;
$grants$;

-- ---------------------------------------------------------------------------------------------
-- 14. Documents (2.1), the morning email and the exports
-- ---------------------------------------------------------------------------------------------

do $patch$
begin
  -- The "Signed letters" type is the app's own: not renamed, opened to more, archived or asked for.
  perform private.patch_once('private.document_types_guard()'::regprocedure,
    $l$  return new;$l$,
    $l$  if old.for_letters or new.for_letters then -- 2.2a
    raise exception 'The app keeps signed letters under this type, so it can''t be changed.' using errcode = 'MLLT8';
  end if;
  return new;$l$);
  perform private.patch_once(
    'private.save_document_type(uuid, uuid, text, boolean, boolean, boolean, boolean, text, public.worker_category[], uuid[], integer, integer)'::regprocedure,
    $l$  v_opens := private.document_type_opening($l$,
    $l$  if v_type.for_letters then -- 2.2a
    raise exception 'The app keeps signed letters under this type, so it can''t be changed.' using errcode = 'MLLT8';
  end if;
  v_opens := private.document_type_opening($l$);
  perform private.patch_once('private.staff_document_type_for_use(uuid, uuid)'::regprocedure,
    $l$  return v_type;$l$,
    $l$  if v_type.for_letters then -- 2.2a
    raise exception 'Only letters signed in the app go under this type. Choose another.' using errcode = 'MLLT8';
  end if;
  return v_type;$l$);
  perform private.patch_once('private.request_worker_documents(uuid, uuid[], uuid[])'::regprocedure,
    $l$      and not t.hr_only and private.opens_staff_documents(p_organisation_id, t.restricted)$l$,
    $l$      and not t.hr_only and not t.for_letters -- 2.2a
      and private.opens_staff_documents(p_organisation_id, t.restricted)$l$);
  perform private.patch_once('private.person_documents(uuid, uuid)'::regprocedure,
    $l$      where t.organisation_id = p_organisation_id and t.status = 'active' and (v_hr or not t.restricted)$l$,
    $l$      where t.organisation_id = p_organisation_id and t.status = 'active' and (v_hr or not t.restricted)
        and not t.for_letters -- 2.2a$l$);
  -- An admin isn't told that somebody has signed letters: unlike a restricted paper, not even that one is on file.
  perform private.patch_once('private.person_documents(uuid, uuid)'::regprocedure,
    $l$        select d.*, t.name as type_name, t.restricted, t.warn_days,$l$,
    $l$        select d.*, t.name as type_name, t.restricted, t.warn_days, t.for_letters, -- 2.2a$l$);
  perform private.patch_once('private.person_documents(uuid, uuid)'::regprocedure,
    $l$else v_admin and x.status = 'active' end$l$,
    $l$else v_admin and x.status = 'active' and not x.for_letters end$l$);
  -- A signed letter's copy stays with the person who signed it, until another signed letter takes its place.
  perform private.patch_once('private.worker_documents_guard()'::regprocedure,
    $l$  if old.status in ('waiting', 'active') and new.status in ('replaced', 'withdrawn')$l$,
    $l$  if old.source = 'letter' and not (old.status = 'active' and new.status = 'replaced' and exists ( -- 2.2a
    select 1 from public.letters o join public.letters n on n.id = o.replaced_by
    where o.document_id = old.id and n.document_id = new.replaced_by
  )) then
    raise exception 'A signed letter stays as it was signed. Send a new letter that takes its place.' using errcode = 'MLLT8';
  end if;
  if old.status in ('waiting', 'active') and new.status in ('replaced', 'withdrawn')$l$);
  perform private.patch_once(
    'private.correct_worker_document(uuid, uuid, text, text, uuid, uuid, date, date, uuid)'::regprocedure,
    $l$  -- The log keeps the reason's words only when neither the old type nor the right one is restricted.$l$,
    $l$  if v_row.source = 'letter' then -- 2.2a
    raise exception 'A signed letter stays as it was signed. Send a new letter that takes its place.' using errcode = 'MLLT8';
  end if;
  -- The log keeps the reason's words only when neither the old type nor the right one is restricted.$l$);
  perform private.patch_once(
    'private.correct_worker_document(uuid, uuid, text, text, uuid, uuid, date, date, uuid)'::regprocedure,
    $l$  if v_id is null then
    return null;
  end if;$l$,
    $l$  if v_id is null then
    perform private.letter_papers_follow(v_row.id); -- 2.2a
    return null;
  end if;$l$);
  perform private.patch_once(
    'private.correct_worker_document(uuid, uuid, text, text, uuid, uuid, date, date, uuid)'::regprocedure,
    $l$  perform private.staff_document_answers(v_new, v_uid);
  return v_id;$l$,
    $l$  perform private.staff_document_answers(v_new, v_uid);
  perform private.letter_papers_follow(v_row.id); -- 2.2a
  return v_id;$l$);

  perform private.patch_once(
    'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure,
    $l$  if 'worker_invites' = any (v_keys) then$l$,
    $l$  -- 2.2a. Counts only, and only of letters this manager may know of.
  if 'letters' = any (v_keys) and not private.section_off(p_organisation_id, 'letters')
    and v_m.packs::text[] && array['owner', 'hr', 'admin', 'ops_manager']
    and not private.member_area_hidden(p_organisation_id, p_user_id, 'people') then
    select v_out || jsonb_build_object('letters_late', c.late, 'letters_answered', c.answered, 'letters_declined', c.declined, 'letters_paused', c.paused)
    into v_out
    from private.letter_counts_for(p_organisation_id, p_user_id, v_m.packs::text[] && array['owner', 'hr']) c;
  end if;

  if 'worker_invites' = any (v_keys) then$l$);

  perform private.patch_once('private.data_export_buckets()'::regprocedure,
    $l$    'payroll-relief-proofs', 'staff-documents'$l$, $l$    'payroll-relief-proofs', 'staff-documents', 'staff-letters'$l$);
  perform private.patch_once('private.data_export_bucket_area(text)'::regprocedure,
    $l$    when 'staff-documents' then 'people'$l$,
    $l$    when 'staff-documents' then 'people'
    when 'staff-letters' then 'people'$l$);
end;
$patch$;

-- Letters taken back as sent to the wrong person: a copy of the person's data doesn't hold them, only that
-- each was sent and taken back, when and by whom. Otherwise the choice could hide a letter.
create function private.data_export_worker_letters_back(p_export_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('sent_at', l.sent_at, 'taken_back_at', l.answered_at,
      'taken_back_by', coalesce((select private.letter_clean(p.full_name) from public.profiles p where p.user_id = l.ended_by), ''))
      order by l.sent_at, l.id)
    from public.letters l
    where l.organisation_id = v_export.organisation_id and l.worker_id = v_export.worker_id and l.withdrawn_kind = 'wrong_person'
  ), '[]'::jsonb);
end;
$$;
create function public.data_export_worker_letters_back(p_export_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.data_export_worker_letters_back(p_export_id) $$;
revoke all on function private.data_export_worker_letters_back(uuid), public.data_export_worker_letters_back(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.data_export_worker_letters_back(uuid), public.data_export_worker_letters_back(uuid) to authenticated;

-- A company's copy: every letter for an owner; a super admin's leaves out their own, as 2.1's does.
create function private.staff_letter_paths(p_organisation_id uuid)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select private.letter_pdf_path(l.organisation_id, l.id, x.which)
  from public.letters l cross join (values ('sent'), ('signed')) x(which)
  where l.organisation_id = p_organisation_id
    and ((select private.has_role(p_organisation_id, array['owner']))
      or l.worker_id not in (select private.my_identity_worker_ids()))
$$;
revoke all on function private.staff_letter_paths(uuid) from public, anon, authenticated, service_role;

do $patch$
begin
  perform private.patch_once('private.data_export_object_shown(uuid, text, text)'::regprocedure,
    $l$    and (
      p_bucket <> 'incident-photos'$l$,
    $l$    and (p_bucket <> 'staff-letters' or p_name in (select private.staff_letter_paths(p_organisation_id))) -- 2.2a
    and (
      p_bucket <> 'incident-photos'$l$);
  perform private.patch_once('private.data_export_shown_objects(uuid)'::regprocedure,
    $l$      when 'staff-documents' then o.name in (select f.storage_path from staff_files f)$l$,
    $l$      when 'staff-documents' then o.name in (select f.storage_path from staff_files f)
      when 'staff-letters' then o.name in (select private.staff_letter_paths(p_organisation_id)) -- 2.2a$l$);
  perform private.patch_once('private.data_export_worker_files(uuid)'::regprocedure,
    $l$    union all
    select 'set-off-agreements',$l$,
    $l$    union all
    select 'staff-letters', private.letter_pdf_path(v_org, c.letter_id, x.which), x.size_bytes, 'letter', null -- 2.2a
    from public.letter_contents c
    cross join lateral (values ('sent', c.sent_pdf_bytes::bigint), ('signed', c.signed_pdf_bytes::bigint)) x(which, size_bytes)
    join public.letters l on l.id = c.letter_id and l.withdrawn_kind is distinct from 'wrong_person'
    where c.organisation_id = v_org and c.worker_id = v_worker and x.size_bytes is not null
    union all
    select 'set-off-agreements',$l$);
  perform private.patch_once(
    'private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role$l$,
    $l$      -- 2.2a: in a person's copy, never a letter that was about somebody else; in a super admin's company
      -- copy, never their own.
      when p_table in ('letters', 'letter_contents', 'letter_signatures') then
        case when p_kind = 'worker' then format('and t.%I not in (select l.id from public.letters l
            where l.organisation_id = $1 and l.withdrawn_kind = ''wrong_person'')',
            case p_table when 'letters' then 'id' else 'letter_id' end) else '' end
        || case when private.has_role(v_export.organisation_id, array['owner']) then ''
          else ' and t.worker_id not in (select private.my_identity_worker_ids())' end
      when p_table in ('worker_documents', 'worker_document_files')
        and not private.has_role$l$);
  -- The letters come through the export's own read whether Letters is on or off: a manager's session doesn't
  -- read their text (section 4), and a person's copy leaves some out.
  perform private.patch_once('private.data_export_off_tables(uuid, text)'::regprocedure,
    $l$        when t.sections && private.staff_parts() then -- 2.1$l$,
    $l$        when t.table_name in ('letters', 'letter_contents', 'letter_signatures') then -- 2.2a
          case when 'letters' = any (v_sections) then 'letters'
            when exists (select 1 from public.organisations o where o.id = v_org and 'letters' = any (o.staff_parts_used)) then 'own_read' end
        when t.sections && private.staff_parts() then -- 2.1$l$);
  perform private.patch_once('private.data_export_off_tables(uuid, text)'::regprocedure,
    $l$x.part = any (private.staff_parts())))) -- 2.1$l$,
    $l$x.part = any (private.staff_parts() || array['own_read'])))) -- 2.1$l$);
  perform private.patch_once(
    'private.data_export_worker_audit(uuid, timestamptz, uuid, integer)'::regprocedure,
    $l$    -- 2.1: what happened to a paper that was never theirs.$l$,
    $l$    -- 2.2a: nor to a letter that was about somebody else.
    and not (a.entity in ('letters', 'inbox_items') and exists (
      select 1 from public.letters l where l.organisation_id = v_export.organisation_id
        and l.worker_id = v_export.worker_id and l.withdrawn_kind = 'wrong_person' and a.entity_id in (l.id, l.inbox_item_id)))
    -- 2.1: what happened to a paper that was never theirs.$l$);
end;
$patch$;

drop function private.patch_once(regprocedure, text, text);
