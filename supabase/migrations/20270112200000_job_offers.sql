-- Slice 2.2b (docs/PHASE_12_WAVE_2.md "2.2b"): job offers to people not in the app yet, read and answered from
-- a link sent to their email address. Part of Letters: off until a company turns Letters on.
--
-- Offers have tables of their own. Everything 2.2a decides about a letter reads letters.worker_id, and an
-- offer has no employee; one row without it is one place where an offer's pay could show to somebody.
--   job_offers          who, which wording, who sent it for the company. Only the status moves on.
--   job_offer_contents  the text and its fingerprint, and the two PDFs' fingerprints. No session reads it.
--   letter_links        the links sent for an offer. Only the SHA-256 of a link's secret is kept.
--   job_offer_answers   one row an offer: accepted or declined, from which link.
--
-- Nobody in the company ever holds a link. A signed-in owner or HR asks for one; the server makes the secret,
-- the secret key alone records its fingerprint (arm_offer_link), and it leaves by email. HR knows the address, so
-- with the link they could accept as the person, and "accepted from a link sent to this address" would be
-- untrue.
--
-- That check is weaker than signing in: whoever reads the mailbox could answer. So nothing here says "signed", and
-- when the person joins they get the very same text as a letter to sign in the app (letters.offer_id). The
-- accepted offer goes on their file only once they have signed that.
--
-- The public side (open_offer, answer_offer) answers null for every reason it can't be opened, and never says
-- which. A wrong address counts against the link; five end it, and HR sends another.
--
-- Lira does nothing with offers (MLJF0).
--
-- Error codes: MLJF0 never through Lira; MLJF1 history is never edited or deleted; MLJF2 not found or not open
-- for that any more; MLJF3 the wording or what was typed; MLJF4 a detail missing, or one a PDF can't show; MLJF5
-- the record isn't proven to be this person's; MLJF6 the PDF; MLJF7 the address belongs to somebody here; MLJF9 a
-- limit.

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
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

create table public.job_offers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  template_id uuid not null,
  template_version_id uuid not null,
  -- The letter's name, as it was when it was sent.
  name text not null,
  is_contract boolean not null,
  contains_pay boolean not null,
  first_name text not null constraint job_offers_first_name_text check (private.onboarding_text_ok(first_name, 100)),
  last_name text not null constraint job_offers_last_name_text check (private.onboarding_text_ok(last_name, 100)),
  -- In plain letters only: an address with a look-alike letter in it is somebody else's.
  email text not null constraint job_offers_email_format check (
    email = lower(email) and char_length(email) between 6 and 254
    and email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  -- For the invite that may follow. The pay typed is in the text alone.
  job_title text constraint job_offers_job_title_text check (private.onboarding_text_ok(job_title, 100)),
  start_date date constraint job_offers_start_date_range check (start_date between '2000-01-01' and '2100-12-31'),
  sent_by uuid not null,
  signer_name text not null,
  signer_role text not null,
  signer_email text not null,
  sent_at timestamptz not null default now(),
  status text not null default 'sent'
    constraint job_offers_status_value check (status in ('sent', 'accepted', 'declined', 'withdrawn')),
  answered_at timestamptz,
  withdrawn_by uuid,
  reason text constraint job_offers_reason_text check (
    reason = btrim(reason) and char_length(reason) between 1 and 300 and reason !~ '[\x01-\x1f\x7f-\x9f<>]'),
  -- wrong_address: whoever has the link learns nothing more, not even that it was taken back.
  withdrawn_kind text constraint job_offers_withdrawn_kind_value check (withdrawn_kind in ('taken_back', 'wrong_address')),
  -- Accepted, but they aren't joining.
  closed_at timestamptz,
  closed_by uuid,
  closed_note text constraint job_offers_closed_note_text check (
    closed_note = btrim(closed_note) and char_length(closed_note) between 1 and 300 and closed_note !~ '[\x01-\x1f\x7f-\x9f<>]'
    and not private.has_personal_number(closed_note)),
  -- Answered, and then found to have gone to somebody else: every link ended, and the answer kept.
  misdirected_at timestamptz,
  misdirected_by uuid,
  misdirected_note text constraint job_offers_misdirected_note_text check (
    misdirected_note = btrim(misdirected_note) and char_length(misdirected_note) between 1 and 300
    and misdirected_note !~ '[\x01-\x1f\x7f-\x9f<>]' and not private.has_personal_number(misdirected_note)),
  -- The accepted offer in Documents (2.1), once they signed the same text in the app.
  document_id uuid,
  constraint job_offers_organisation_id_id_key unique (organisation_id, id),
  constraint job_offers_template_fkey foreign key (organisation_id, template_id)
    references public.letter_templates (organisation_id, id),
  constraint job_offers_version_fkey foreign key (organisation_id, template_version_id)
    references public.letter_template_versions (organisation_id, id),
  constraint job_offers_document_fkey foreign key (organisation_id, document_id)
    references public.worker_documents (organisation_id, id),
  constraint job_offers_state check (
    (status = 'sent') = (answered_at is null)
    and (status = 'withdrawn') = (reason is not null)
    and (status = 'withdrawn') = (withdrawn_by is not null)
    and (status = 'withdrawn') = (withdrawn_kind is not null)
    and num_nonnulls(closed_at, closed_by, closed_note) in (0, 3)
    and (closed_at is null or status = 'accepted' and document_id is null)
    and (document_id is null or status = 'accepted')
    and num_nonnulls(misdirected_at, misdirected_by, misdirected_note) in (0, 3)
    and (misdirected_at is null or status in ('accepted', 'declined') and document_id is null)
  )
);
create unique index job_offers_one_waiting on public.job_offers (organisation_id, email) where status = 'sent';
create index job_offers_org_idx on public.job_offers (organisation_id, sent_at desc);
create index job_offers_email_idx on public.job_offers (organisation_id, email);
create index job_offers_template_idx on public.job_offers (organisation_id, template_id);
create index job_offers_document_idx on public.job_offers (document_id) where document_id is not null;
comment on table public.job_offers is
  'A job offer sent to somebody who isn''t an employee yet (slice 2.2b). Added to, never rewritten: only the status moves on. Holds no text and no pay. Read by an owner, a super admin and HR.';

create table public.job_offer_contents (
  offer_id uuid primary key,
  organisation_id uuid not null references public.organisations (id),
  body text not null constraint job_offer_contents_body_length check (char_length(body) between 1 and 40000),
  body_sha256 text not null,
  company_name text not null,
  company_address text,
  logo_path text,
  person_name text not null,
  sent_pdf_sha256 text constraint job_offer_contents_sent_sha check (sent_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  sent_pdf_bytes integer,
  sent_pdf_at timestamptz,
  sent_pdf_object text,
  signed_pdf_sha256 text constraint job_offer_contents_signed_sha check (signed_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  signed_pdf_bytes integer,
  signed_pdf_at timestamptz,
  signed_pdf_object text,
  constraint job_offer_contents_offer_fkey foreign key (organisation_id, offer_id)
    references public.job_offers (organisation_id, id),
  constraint job_offer_contents_body_sha check (
    body_sha256 = encode(extensions.digest(convert_to(body, 'UTF8'), 'sha256'), 'hex')),
  constraint job_offer_contents_pdfs check (
    num_nulls(sent_pdf_sha256, sent_pdf_bytes, sent_pdf_at, sent_pdf_object) in (0, 4)
    and num_nulls(signed_pdf_sha256, signed_pdf_bytes, signed_pdf_at, signed_pdf_object) in (0, 4)
    and (signed_pdf_sha256 is null or sent_pdf_sha256 is not null)
  )
);
create index job_offer_contents_org_idx on public.job_offer_contents (organisation_id);
comment on table public.job_offer_contents is
  'What a job offer says (slice 2.2b), kept apart because it may show pay. No session reads it: managers open the PDF, which is logged. Never in the change log.';

create table public.letter_links (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  offer_id uuid not null,
  -- Of the link's secret, set once by the server. A link without it opens nothing.
  token_hash text constraint letter_links_token_hash_format check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  -- What became of the email that carried it.
  delivery text constraint letter_links_delivery_value check (delivery in ('sent', 'failed', 'limit', 'off')),
  opened_at timestamptz,
  failed_checks integer not null default 0 constraint letter_links_failed_checks_range check (failed_checks between 0 and 5),
  -- Replaced by a newer one that was sent, five wrong addresses, or it went to the wrong address.
  ended_at timestamptz,
  constraint letter_links_organisation_id_id_key unique (organisation_id, id),
  constraint letter_links_token_hash_key unique (token_hash),
  constraint letter_links_offer_fkey foreign key (organisation_id, offer_id)
    references public.job_offers (organisation_id, id),
  constraint letter_links_state check (
    -- 'limit': the day's emails were used up, so it was never given a secret and the one before goes on.
    (delivery is null or (delivery = 'limit') = (token_hash is null)) and (opened_at is null or token_hash is not null)
    and (failed_checks < 5 or ended_at is not null) and expires_at > created_at)
);
create index letter_links_offer_idx on public.letter_links (offer_id, created_at desc);
create index letter_links_org_idx on public.letter_links (organisation_id, offer_id);
comment on table public.letter_links is
  'The emailed links of a job offer (slice 2.2b). token_hash is the SHA-256 of a secret nobody in the company is ever shown. 14 days, five wrong addresses, five links an offer.';

create table public.job_offer_answers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  offer_id uuid not null constraint job_offer_answers_one_an_offer unique,
  answer text not null constraint job_offer_answers_answer_value check (answer in ('accepted', 'declined')),
  statement text not null,
  typed_name text constraint job_offer_answers_name_text check (
    typed_name = btrim(typed_name) and char_length(typed_name) between 2 and 160 and typed_name !~ '[\x01-\x1f\x7f-\x9f<>]'),
  reason text constraint job_offer_answers_reason_text check (
    reason = btrim(reason) and char_length(reason) between 1 and 500 and reason !~ '[\x01-\x1f\x7f-\x9f<>]'),
  -- The link it came from, when that was sent, and the address it was sent to and they typed.
  link_id uuid not null,
  link_sent_at timestamptz not null,
  email text not null,
  body_sha256 text not null,
  pdf_sha256 text,
  at timestamptz not null default now(),
  constraint job_offer_answers_organisation_id_id_key unique (organisation_id, id),
  constraint job_offer_answers_offer_fkey foreign key (organisation_id, offer_id)
    references public.job_offers (organisation_id, id),
  constraint job_offer_answers_link_fkey foreign key (organisation_id, link_id)
    references public.letter_links (organisation_id, id),
  constraint job_offer_answers_state check (
    (answer = 'accepted') = (typed_name is not null)
    and (answer = 'accepted') = (reason is null)
    and (answer = 'declined' or pdf_sha256 is not null))
);
create index job_offer_answers_org_idx on public.job_offer_answers (organisation_id);
create index job_offer_answers_link_idx on public.job_offer_answers (organisation_id, link_id);
comment on table public.job_offer_answers is
  'What somebody answered to a job offer from a link sent to their address (slice 2.2b). Nobody signed in: never called a signature. Insert-only, one an offer.';

-- The same text again, to sign in the app once they work here. One in force an offer.
alter table public.letters add column offer_id uuid,
  add constraint letters_offer_fkey foreign key (organisation_id, offer_id) references public.job_offers (organisation_id, id),
  add constraint letters_offer_sign check (offer_id is null or kind = 'sign' and private);
create unique index letters_one_an_offer on public.letters (offer_id)
  where offer_id is not null and status in ('sent', 'signed', 'paper', 'replaced');

-- Tries on the public page, by a key: each on a link that is there, and the failed ones of a hashed network
-- address. Kept a day.
create table private.offer_attempts (
  id bigint generated always as identity primary key,
  key text not null constraint offer_attempts_key_length check (char_length(key) between 8 and 200),
  at timestamptz not null default now()
);
create index offer_attempts_key_idx on private.offer_attempts (key, at);
-- Emails about offers, counted apart from every other kind, so that offers never use up what security and
-- approval emails need: links to people ('link', by the link), and word to a sender that somebody answered ('answer', by
-- the offer), each with its own count. One that didn't go is taken off again. No address and no text.
create table private.offer_emails (
  id bigint generated always as identity primary key,
  organisation_id uuid not null,
  kind text not null constraint offer_emails_kind check (kind in ('link', 'answer')),
  ref uuid not null,
  at timestamptz not null default now(),
  constraint offer_emails_once unique (kind, ref)
);
create index offer_emails_org_idx on private.offer_emails (organisation_id, kind, at);
create index offer_emails_at_idx on private.offer_emails (at);
alter table private.offer_attempts enable row level security;
alter table private.offer_emails enable row level security;
revoke all on table private.offer_attempts, private.offer_emails from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Kept as it was, for every writer
-- ---------------------------------------------------------------------------------------------

create function private.offers_not_lira()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if private.from_lira_card() or coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Job offers are written, sent and closed on screen, not through Lira.' using errcode = 'MLJF0';
  end if;
end;
$$;

create function private.job_offers_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_answer constant text[] := array['status', 'answered_at', 'withdrawn_by', 'reason', 'withdrawn_kind'];
  v_after constant text[] := array['closed_at', 'closed_by', 'closed_note', 'misdirected_at', 'misdirected_by', 'misdirected_note',
    'document_id'];
begin
  if tg_op = 'UPDATE' and (to_jsonb(new) - v_answer - v_after) is not distinct from (to_jsonb(old) - v_answer - v_after) then
    if old.status = 'sent' and (
      new.status = 'withdrawn'
      or new.status in ('accepted', 'declined') and exists (
        select 1 from public.job_offer_answers a where a.offer_id = new.id and a.answer = new.status and a.at = new.answered_at)
    ) then
      return new;
    end if;
    -- Closed once, or filed once; the answer stays as it was given.
    if (new.status, new.answered_at, new.withdrawn_by, new.reason, new.withdrawn_kind)
        is not distinct from (old.status, old.answered_at, old.withdrawn_by, old.reason, old.withdrawn_kind)
      and (old.closed_at is null or (new.closed_at, new.closed_by, new.closed_note)
        is not distinct from (old.closed_at, old.closed_by, old.closed_note))
      and (old.misdirected_at is null or (new.misdirected_at, new.misdirected_by, new.misdirected_note)
        is not distinct from (old.misdirected_at, old.misdirected_by, old.misdirected_note))
      and (old.document_id is null or new.document_id is not distinct from old.document_id) then
      return new;
    end if;
  end if;
  raise exception 'Job offers are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJF1';
end;
$$;

create function private.job_offer_contents_guard()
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
    raise exception 'Job offers are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJF1';
  end if;
  return new;
end;
$$;

-- A link's facts are set once, its wrong tries only go up, and an ended one stays ended.
create function private.letter_links_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_once constant text[] := array['token_hash', 'delivery', 'opened_at', 'ended_at', 'failed_checks'];
begin
  if tg_op = 'DELETE' or (to_jsonb(new) - v_once) is distinct from (to_jsonb(old) - v_once)
    or old.token_hash is not null and new.token_hash is distinct from old.token_hash
    or old.delivery is not null and new.delivery is distinct from old.delivery
    or old.opened_at is not null and new.opened_at is distinct from old.opened_at
    or old.ended_at is not null and new.ended_at is distinct from old.ended_at
    or new.failed_checks < old.failed_checks then
    raise exception 'Job offers are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJF1';
  end if;
  return new;
end;
$$;

create function private.job_offer_answers_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Job offers are kept as they were: nothing here is edited or deleted.' using errcode = 'MLJF1';
end;
$$;

-- An answer is to the text and the PDF that were sent, from a link of that offer, while it waits.
create function private.job_offer_answers_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.job_offers o
    join public.job_offer_contents c on c.offer_id = o.id
    join public.letter_links k on k.offer_id = o.id and k.id = new.link_id
    where o.id = new.offer_id and o.organisation_id = new.organisation_id and o.status = 'sent' and o.email = new.email
      and c.body_sha256 = new.body_sha256 and c.sent_pdf_sha256 is not distinct from new.pdf_sha256
      and k.token_hash is not null and k.ended_at is null and k.expires_at > now() and k.created_at = new.link_sent_at
  ) then
    raise exception 'That offer was answered or closed already.' using errcode = 'MLJF2';
  end if;
  return new;
end;
$$;

-- The letter that repeats an offer says exactly what the offer said.
create function private.letter_contents_offer_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.letters l join public.job_offer_contents c on c.offer_id = l.offer_id
    where l.id = new.letter_id and c.body_sha256 is distinct from new.body_sha256) then
    raise exception 'It has to be the text they accepted.' using errcode = 'MLJF1';
  end if;
  return new;
end;
$$;
create trigger letter_contents_offer_check before insert on public.letter_contents
  for each row execute function private.letter_contents_offer_check();
alter table public.letter_contents enable always trigger letter_contents_offer_check;

-- The log says that something happened to an offer, and nothing of whom, the job or the pay.
create function private.job_offers_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (new.organisation_id, auth.uid(),
    'offer.' || case when tg_op = 'INSERT' then 'sent' when old.closed_at is null and new.closed_at is not null then 'closed'
      when old.misdirected_at is null and new.misdirected_at is not null then 'wrong_address'
      when old.document_id is null and new.document_id is not null then 'filed' else new.status end,
    'job_offers', new.id,
    case when tg_op = 'UPDATE' then jsonb_build_object('status', old.status) end,
    jsonb_strip_nulls(jsonb_build_object('template_id', new.template_id, 'status', new.status)));
  return null;
end;
$$;

create trigger job_offers_guard before update or delete on public.job_offers
  for each row when (not private.deleting_company_row(old.organisation_id)) execute function private.job_offers_guard();
create trigger job_offers_audit after insert or update on public.job_offers
  for each row execute function private.job_offers_audit();
create trigger job_offer_contents_guard before update or delete on public.job_offer_contents
  for each row when (not private.deleting_company_row(old.organisation_id)) execute function private.job_offer_contents_guard();
create trigger letter_links_guard before update or delete on public.letter_links
  for each row when (not private.deleting_company_row(old.organisation_id)) execute function private.letter_links_guard();
create trigger job_offer_answers_check before insert on public.job_offer_answers
  for each row execute function private.job_offer_answers_check();
create trigger job_offer_answers_guard before update or delete on public.job_offer_answers
  for each row when (not private.deleting_company_row(old.organisation_id)) execute function private.job_offer_answers_guard();

insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write)
select t, '{people}', '{people}', null, false
from unnest(array['job_offers', 'job_offer_contents', 'letter_links', 'job_offer_answers']) t;
insert into private.section_tables (table_name, sections)
select t, array['letters'] from unnest(array['job_offers', 'job_offer_contents', 'letter_links', 'job_offer_answers']) t;

do $guards$
declare
  t text;
begin
  foreach t in array array['job_offers', 'job_offer_contents', 'letter_links', 'job_offer_answers'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
    execute format('create trigger %I after insert on public.%I referencing new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_ins', t);
    execute format('create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows
      for each statement execute function private.area_write_guard()', t || '_area_upd', t);
    execute format('create trigger %I after delete on public.%I referencing old table as old_rows
      for each statement when (not private.deleting_company()) execute function private.area_write_guard()', t || '_area_del', t);
    execute format('create trigger %I before insert on public.%I
      for each row execute function private.section_new_row_guard(''letters'')', t || '_section_new', t);
    execute format('create trigger %I before truncate on public.%I
      for each statement execute function private.append_only_no_truncate()', t || '_no_truncate', t);
    execute (
      select string_agg(format('alter table public.%I enable always trigger %I;', t, t || g), ' ')
      from unnest(array['_area_ins', '_area_upd', '_area_del', '_section_new', '_no_truncate', '_guard']) g);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.hidden_area_org_ids(array[''people''])))', t || '_area', t);
    execute format('create policy %I on public.%I as restrictive for select to authenticated using (
      organisation_id not in (select private.section_off_org_ids(array[''letters''])))', t || '_section', t);
    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_select', t,
      case when t = 'job_offer_contents' then 'false'
        else 'organisation_id in (select private.role_org_ids(array[''owner'', ''hr'']))' end);
  end loop;
end;
$guards$;
alter table public.job_offer_answers enable always trigger job_offer_answers_check;
grant select on table public.job_offers, public.job_offer_contents, public.job_offer_answers to authenticated;
grant select (id, organisation_id, offer_id, created_by, created_at, expires_at, delivery, opened_at, failed_checks, ended_at)
  on table public.letter_links to authenticated;

-- Read-only, suspended or closed by an unpaid plan (9.4, AP.3), or job offers paused by Metalira support (AP.4,
-- a switch of their own, below): no new offer, link or answer, as with the app's other emailed links.
create trigger job_offers_subscription before insert on public.job_offers
  for each row execute function private.subscription_write_guard();
create trigger letter_links_subscription before insert on public.letter_links
  for each row execute function private.subscription_write_guard();
create trigger job_offers_feature_kill before insert on public.job_offers
  for each row execute function private.feature_kill_guard('job_offers');
create trigger letter_links_feature_kill before insert on public.letter_links
  for each row execute function private.feature_kill_guard('job_offers');

insert into private.audit_rules (scope, name, areas, admin_reads, with_hr, kind, staff_part)
values ('part', 'job_offers', '{people}', false, true, 'people', 'letters');
insert into private.audit_database_events (name)
select 'offer.' || n from unnest(array['sent', 'accepted', 'declined', 'withdrawn', 'closed', 'wrong_address', 'filed', 'link_sent', 'link_locked',
  'joined', 'opened', 'copied']) n;
alter table private.platform_feature_kills drop constraint platform_feature_kills_feature;
do $patch$
begin
  perform private.patch_once('private.platform_feature_names()'::regprocedure, $l$    'chat'] -- 14.0$l$, $l$    'chat', -- 14.0
    'job_offers'] -- 2.2b$l$);
  perform private.patch_once('private.feature_kill_refuse(uuid, text)'::regprocedure,
    $l$        when 'chat' then 'Team chat is' -- 14.0$l$,
    $l$        when 'chat' then 'Team chat is' -- 14.0
        when 'job_offers' then 'Job offers are' -- 2.2b$l$);
  -- Metalira support sees how many a company sends, never to whom or what they say.
  perform private.patch_once('private.platform_admin_customer(uuid)'::regprocedure,
    $l$    'last_clock_in_at', (select max(p.recorded_at)$l$,
    $l$    'job_offers_7', (select count(*) from public.job_offers o where o.organisation_id = p_organisation_id
      and o.sent_at > now() - interval '7 days'), -- 2.2b
    'job_offers_30', (select count(*) from public.job_offers o where o.organisation_id = p_organisation_id
      and o.sent_at > now() - interval '30 days'), -- 2.2b
    'last_clock_in_at', (select max(p.recorded_at)$l$);
  perform private.patch_once('public.log_audit(uuid, text, text, uuid, jsonb, jsonb, text)'::regprocedure,
    $l$  or p_action like 'letter%' -- 2.2a$l$,
    $l$  or p_action like 'letter%' -- 2.2a
  or p_action like 'offer.%' or p_entity in ('job_offers', 'job_offer_contents', 'letter_links', 'job_offer_answers') -- 2.2b$l$);
end;
$patch$;
alter table private.platform_feature_kills add constraint platform_feature_kills_feature
  check (feature = any (private.platform_feature_names()));

-- ---------------------------------------------------------------------------------------------
-- 3. Sending
-- ---------------------------------------------------------------------------------------------

create function private.offers_caller(p_organisation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.offers_not_lira();
  return private.letters_caller(p_organisation_id, array['owner', 'hr']);
end;
$$;

-- Whose address is this? 'here' (somebody working for the company, or a manager's login), 'waiting' (an offer
-- they haven't answered), 'left' (they used to work here), or null.
create function private.offer_address(p_organisation_id uuid, p_email text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (select 1 from public.workers w where w.organisation_id = p_organisation_id and w.status = 'active'
        and lower(btrim(w.email)) = p_email)
      or exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
        where m.organisation_id = p_organisation_id and lower(u.email) = p_email) then 'here'
    when exists (select 1 from public.job_offers o where o.organisation_id = p_organisation_id and o.email = p_email
        and o.status = 'sent') then 'waiting'
    when exists (select 1 from public.workers w where w.organisation_id = p_organisation_id
        and lower(btrim(w.email)) = p_email) then 'left'
  end
$$;

-- What was typed, checked and tidied, with the letter's blanks filled in: {first_name, last_name, email, job_title,
-- start_date, details, missing}. The pay typed is in `details` alone.
create function private.offer_details(p_version public.letter_template_versions, p_person jsonb, p_on date, p_signer_name text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_first text := private.letter_clean(p_person ->> 'first_name');
  v_last text := private.letter_clean(p_person ->> 'last_name');
  v_email text := lower(btrim(coalesce(p_person ->> 'email', '')));
  v_job text := private.letter_clean(p_person ->> 'job_title');
  v_department text := private.letter_clean(p_person ->> 'department');
  v_manager text := private.letter_clean(p_person ->> 'line_manager');
  v_start date;
  v_pay bigint;
  v_details jsonb;
  v_odd text;
  r record;
begin
  if v_first is null or v_last is null or not private.onboarding_text_ok(v_first, 100) or not private.onboarding_text_ok(v_last, 100) then
    raise exception 'Type their first and last name.' using errcode = 'MLJF3';
  end if;
  if char_length(v_email) not between 6 and 254 or v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$' then
    raise exception 'Enter a valid email address, in plain letters with no accents.' using errcode = 'MLJF3';
  end if;
  if not private.onboarding_text_ok(v_job, 100) or not private.onboarding_text_ok(v_department, 100)
    or not private.onboarding_text_ok(v_manager, 200) then
    raise exception 'Keep the job title, department and line manager short, with no web addresses or long numbers.' using errcode = 'MLJF3';
  end if;
  begin
    v_start := nullif(btrim(p_person ->> 'start_date'), '')::date;
    v_pay := nullif(btrim(p_person ->> 'pay_kobo'), '')::bigint;
  exception when others then
    raise exception 'Check the start date and the pay.' using errcode = 'MLJF3';
  end;
  if v_start not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'Check the start date.' using errcode = 'MLJF3';
  end if;
  if v_pay is not null and (v_pay not between 1 and 100000000000000
    or coalesce(p_person ->> 'pay_per', '') not in ('month', 'day', 'hour')) then
    raise exception 'Enter the pay, and whether it is a month, a day or an hour.' using errcode = 'MLJF3';
  end if;
  select jsonb_build_object(
    'full_name', v_first || ' ' || v_last, 'first_name', v_first,
    'company_name', private.letter_clean(coalesce(nullif(btrim(o.legal_name), ''), o.name)),
    'company_address', private.letter_clean(o.address),
    'letter_date', to_char(p_on, 'FMDD FMMonth YYYY'), 'signed_by', p_signer_name,
    'job_title', v_job, 'department', v_department, 'line_manager', v_manager,
    'start_date', to_char(v_start, 'FMDD FMMonth YYYY'),
    'pay', case when v_pay is not null then private.letter_naira(v_pay, 'NGN') || case p_person ->> 'pay_per'
      when 'month' then ' a month' when 'day' then ' a day' else ' an hour' end end)
  into v_details from public.organisations o where o.id = p_version.organisation_id;
  -- 2.2a's one list of what a PDF can show.
  for r in select x.k, private.letter_unprintable(v_details ->> x.k) as odd
    from unnest(array['full_name', 'job_title', 'department', 'line_manager']) with ordinality x(k, n) order by x.n
  loop
    if r.odd is not null then
      raise exception 'A PDF can''t show % in the %. Write it another way.', r.odd, case r.k when 'full_name' then 'name' else replace(r.k, '_', ' ') end
        using errcode = 'MLJF4';
    end if;
  end loop;
  return jsonb_build_object('first_name', v_first, 'last_name', v_last, 'email', v_email, 'job_title', v_job, 'start_date', v_start,
    'details', v_details,
    'missing', (select coalesce(jsonb_agg(b order by b), '[]'::jsonb) from unnest(p_version.blanks) b where v_details ->> b is null));
end;
$$;

-- The wording: one to sign, with nothing in it that only an employee has.
create function private.offer_version(p_organisation_id uuid, p_template_id uuid, p_version_id uuid)
returns public.letter_template_versions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_version public.letter_template_versions := private.letter_version_for_use(p_organisation_id, p_template_id, p_version_id);
begin
  if not exists (select 1 from public.letter_templates t where t.id = p_template_id and t.kind = 'sign' and t.private) then
    raise exception 'An offer is a private letter to sign. Choose another wording.' using errcode = 'MLJF3';
  end if;
  if 'staff_id' = any (v_version.blanks) then
    raise exception 'That wording gives a staff ID, and they have none yet. Choose another, or take the blank out.' using errcode = 'MLJF3';
  end if;
  return v_version;
end;
$$;

-- 20 a day; 5 while the company is on trial, when nobody has paid and anybody can be behind it.
create function private.offers_a_day(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (select 1 from public.company_subscriptions s
    where s.organisation_id = p_organisation_id and s.status <> 'trialing') then 20 else 5 end
$$;

-- Emails with a link a company has left today, of 20, or of 8 on trial. The platform's own count is the server's to say.
create function private.offer_emails_left(p_organisation_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0, case when private.offers_a_day(p_organisation_id) = 5 then 8 else 20 end
    - (select count(*)::integer from private.offer_emails e
    where e.organisation_id = p_organisation_id and e.kind = 'link' and e.at > now() - interval '24 hours'))
$$;

-- The offer as it would go, filled in, and what to know before sending it. Sends nothing.
create function private.offer_preview(p_organisation_id uuid, p_template_id uuid, p_person jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_version public.letter_template_versions := private.offer_version(p_organisation_id, p_template_id, null);
  v_today date := private.org_today(p_organisation_id);
  v_signer record;
  v_p jsonb;
begin
  select * into v_signer from private.letter_signer(p_organisation_id, v_uid);
  v_p := private.offer_details(v_version, p_person, v_today, v_signer.signer_name);
  return jsonb_build_object(
    'version_id', v_version.id, 'version', v_version.version,
    'name', (select t.name from public.letter_templates t where t.id = p_template_id),
    'email', v_p ->> 'email', 'person', v_p -> 'details' ->> 'full_name',
    'body', private.letter_fill(v_version.body, v_p -> 'details'),
    'company_name', v_p -> 'details' ->> 'company_name', 'company_address', v_p -> 'details' ->> 'company_address',
    'signer_name', v_signer.signer_name, 'signer_role', v_signer.signer_role,
    'missing', (select coalesce(jsonb_agg(private.letter_blank_name(m) order by m), '[]'::jsonb)
      from jsonb_array_elements_text(v_p -> 'missing') m),
    'address', private.offer_address(p_organisation_id, v_p ->> 'email'),
    -- The same name is often two people. It is said, and stops nothing.
    'same_name', exists (select 1 from public.workers w where w.organisation_id = p_organisation_id and w.status = 'active'
        and private.letter_name_words(w.first_name || ' ' || w.last_name) @> private.letter_name_words(v_p -> 'details' ->> 'full_name')
        and private.letter_name_words(w.first_name || ' ' || w.last_name) <@ private.letter_name_words(v_p -> 'details' ->> 'full_name'))
      or exists (select 1 from public.job_offers o where o.organisation_id = p_organisation_id and o.status in ('sent', 'accepted')
        and o.closed_at is null and o.email <> v_p ->> 'email'
        and lower(o.first_name || ' ' || o.last_name) = lower(v_p -> 'details' ->> 'full_name')),
    'left_today', greatest(0, private.offers_a_day(p_organisation_id) - (select count(*)::integer from public.job_offers o
      where o.organisation_id = p_organisation_id and o.sent_at > now() - interval '24 hours')),
    'emails_left', private.offer_emails_left(p_organisation_id));
end;
$$;

-- Sends one. The answer names the offer and a link still without its secret, which only the server can give it.
create function private.send_offer(p_organisation_id uuid, p_template_id uuid, p_version_id uuid, p_person jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_version public.letter_template_versions;
  v_template public.letter_templates;
  v_today date := private.org_today(p_organisation_id);
  v_signer record;
  v_p jsonb;
  v_body text;
  v_id uuid := gen_random_uuid();
  v_link uuid := gen_random_uuid();
  v_address text;
begin
  if p_version_id is null then
    raise exception 'Look at the offer first.' using errcode = 'MLJF3';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('job_offers:' || p_organisation_id::text, 0));
  v_version := private.offer_version(p_organisation_id, p_template_id, p_version_id);
  select t.* into v_template from public.letter_templates t where t.id = p_template_id;
  select * into v_signer from private.letter_signer(p_organisation_id, v_uid);
  v_p := private.offer_details(v_version, p_person, v_today, v_signer.signer_name);
  if jsonb_array_length(v_p -> 'missing') > 0 then
    raise exception 'The letter gives a %. Fill it in.', private.letter_blank_name(v_p -> 'missing' ->> 0) using errcode = 'MLJF4';
  end if;
  v_address := private.offer_address(p_organisation_id, v_p ->> 'email');
  if v_address = 'here' then
    raise exception 'That address belongs to somebody in your company. Send them a letter to sign instead.' using errcode = 'MLJF7';
  elsif v_address = 'waiting' then
    raise exception 'An offer to that address is still waiting. Withdraw it first, or send it a new link.' using errcode = 'MLJF7';
  end if;
  if (select count(*) from public.job_offers o
      where o.organisation_id = p_organisation_id and o.sent_at > now() - interval '24 hours') >= private.offers_a_day(p_organisation_id) then
    raise exception 'That''s % offers in 24 hours, the most your company sends. Send the others tomorrow.', private.offers_a_day(p_organisation_id)
      using errcode = 'MLJF9';
  end if;
  if private.offer_emails_left(p_organisation_id) = 0 then
    raise exception 'Today''s emails about offers are used up. Send it tomorrow.' using errcode = 'MLJF9';
  end if;
  insert into public.job_offers (id, organisation_id, template_id, template_version_id, name, is_contract, contains_pay, first_name,
    last_name, email, job_title, start_date, sent_by, signer_name, signer_role, signer_email)
  values (v_id, p_organisation_id, p_template_id, v_version.id, v_template.name, v_template.is_contract, v_version.contains_pay,
    v_p ->> 'first_name', v_p ->> 'last_name', v_p ->> 'email', v_p ->> 'job_title', (v_p ->> 'start_date')::date, v_uid,
    v_signer.signer_name, v_signer.signer_role, v_signer.signer_email);
  v_body := private.letter_fill(v_version.body, v_p -> 'details');
  insert into public.job_offer_contents (offer_id, organisation_id, body, body_sha256, company_name, company_address, logo_path, person_name)
  select v_id, p_organisation_id, v_body, encode(extensions.digest(convert_to(v_body, 'UTF8'), 'sha256'), 'hex'),
    v_p -> 'details' ->> 'company_name', v_p -> 'details' ->> 'company_address', o.logo_path, v_p -> 'details' ->> 'full_name'
  from public.organisations o where o.id = p_organisation_id;
  insert into public.letter_links (id, organisation_id, offer_id, created_by) values (v_link, p_organisation_id, v_id, v_uid);
  return jsonb_build_object('id', v_id, 'link_id', v_link);
end;
$$;

-- Another link for an offer that waits. The ones before go on until this one's email has gone.
create function private.ask_offer_link(p_organisation_id uuid, p_offer_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_status text;
  v_link uuid;
begin
  perform private.offer_not_own(p_offer_id);
  select o.status into v_status from public.job_offers o
  where o.organisation_id = p_organisation_id and o.id = p_offer_id for update;
  if v_status is distinct from 'sent' then
    raise exception 'That offer was answered or closed already.' using errcode = 'MLJF2';
  end if;
  -- Only one whose email went counts. The other cap is on pressing the button.
  if (select count(*) from public.letter_links k where k.offer_id = p_offer_id and k.delivery = 'sent') >= 5 then
    raise exception 'This offer has had its 5 links. Withdraw it and send a new one.' using errcode = 'MLJF9';
  end if;
  if (select count(*) from public.letter_links k where k.offer_id = p_offer_id) >= 40 then
    raise exception 'A new link was asked for 40 times and most didn''t go. Withdraw this offer and send a new one.' using errcode = 'MLJF9';
  end if;
  insert into public.letter_links (organisation_id, offer_id, created_by) values (p_organisation_id, p_offer_id, v_uid)
  returning id into v_link;
  return v_link;
end;
$$;

create function private.offers_server_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server does this with job offers.' using errcode = '42501';
  end if;
end;
$$;

-- One email about offers, against the daily counts of its kind: the company's (20 answers told a day), and the platform's.
create function private.claim_offer_email(p_organisation_id uuid, p_kind text, p_ref uuid, p_platform_cap integer)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.offers_server_only();
  perform pg_advisory_xact_lock(hashtextextended('offer_emails', 0));
  delete from private.offer_emails e where e.at < now() - interval '2 days';
  if (case when p_kind = 'link' then private.offer_emails_left(p_organisation_id) = 0
      else (select count(*) from private.offer_emails e where e.organisation_id = p_organisation_id and e.kind = p_kind
        and e.at > now() - interval '24 hours') >= 20 end)
    or (select count(*) from private.offer_emails e where e.kind = p_kind and e.at > now() - interval '24 hours')
      >= least(greatest(coalesce(p_platform_cap, 40), 1), 5000) then
    return false;
  end if;
  insert into private.offer_emails (organisation_id, kind, ref) values (p_organisation_id, p_kind, p_ref) on conflict do nothing;
  return found;
end;
$$;

-- The email didn't go: it uses nothing up.
create function private.release_offer_email(p_kind text, p_ref uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.offers_server_only();
  delete from private.offer_emails e where e.kind = p_kind and e.ref = p_ref;
end;
$$;

-- Takes one of the day's emails, gives the link its secret's fingerprint, and says what the email needs. Null when the
-- day's emails are used up: the link is marked so, nothing else changes, and the link before goes on. Asked for within
-- the last 10 minutes, and once.
create function private.arm_offer_link(p_link_id uuid, p_token_hash text, p_platform_cap integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.letter_links;
  v_offer public.job_offers;
begin
  perform private.offers_server_only();
  select o.* into v_offer from public.job_offers o join public.letter_links k on k.offer_id = o.id where k.id = p_link_id for update of o;
  select k.* into v_link from public.letter_links k where k.id = p_link_id for update;
  if v_link.id is null or p_token_hash is null or v_link.token_hash is not null or v_link.delivery is not null
    or v_link.created_at < now() - interval '10 minutes' or v_offer.status <> 'sent' then
    raise exception 'That offer was answered or closed already.' using errcode = 'MLJF2';
  end if;
  if not private.claim_offer_email(v_offer.organisation_id, 'link', p_link_id, p_platform_cap) then
    update public.letter_links k set delivery = 'limit' where k.id = p_link_id;
    return null;
  end if;
  update public.letter_links k set token_hash = p_token_hash where k.id = p_link_id;
  return jsonb_build_object('organisation_id', v_offer.organisation_id, 'offer_id', v_offer.id, 'email', v_offer.email,
    'signer_name', v_offer.signer_name, 'expires_at', v_link.expires_at,
    'company_name', (select c.company_name from public.job_offer_contents c where c.offer_id = v_offer.id));
end;
$$;

-- What became of the email. Only once it went do the links before it end.
create function private.record_offer_delivery(p_link_id uuid, p_delivery text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.letter_links;
begin
  perform private.offers_server_only();
  perform 1 from public.job_offers o join public.letter_links k on k.offer_id = o.id where k.id = p_link_id for update of o;
  select k.* into v_link from public.letter_links k where k.id = p_link_id for update;
  if v_link.token_hash is null or v_link.delivery is not null then
    return;
  end if;
  update public.letter_links k set delivery = p_delivery where k.id = p_link_id;
  if p_delivery <> 'sent' then
    perform private.release_offer_email('link', p_link_id);
  else
    update public.letter_links k set ended_at = now()
    where k.offer_id = v_link.offer_id and k.id <> p_link_id and k.ended_at is null and k.created_at <= v_link.created_at;
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
    values (v_link.organisation_id, v_link.created_by, 'offer.link_sent', 'job_offers', v_link.offer_id, '{}'::jsonb);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. The public page (the secret key only)
-- ---------------------------------------------------------------------------------------------

-- The offer a link opens for this address, or null. Null says nothing of why: no such link, an old or ended one, a
-- wrong address, too many tries, Letters off, a company that is paused, suspended, closed or read-only.
--
-- Limits: 20 tries an hour on a link. A network address (its hash) is counted only when it fails, and past 300 an hour its
-- failures are no longer written down. A wrong address on a link that is there always counts against that link. Many phones share one address, so whoever has the link and the right address is never
-- refused because of the others.
create function private.offer_by_link(p_link_id uuid, p_token_hash text, p_email text, p_address text, out link public.letter_links, out offer public.job_offers)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.letter_links;
  v_offer public.job_offers;
  v_from constant text := 'ip:' || coalesce(p_address, '');
  v_at constant text := 'link:' || coalesce(p_link_id::text, '');
begin
  perform private.offers_server_only();
  -- The server couldn't tell where the try came from: nothing opens.
  if p_address is null or char_length(p_address) not between 16 and 128 then
    return;
  end if;
  delete from private.offer_attempts a where a.at < now() - interval '1 day';
  -- The offer first, then its link, as every writer here locks them.
  select o.* into v_offer from public.job_offers o join public.letter_links k on k.offer_id = o.id
  where k.id = p_link_id and k.token_hash = p_token_hash for update of o;
  select k.* into v_link from public.letter_links k where k.id = p_link_id and k.offer_id = v_offer.id for update;
  if v_link.id is not null then
    if (select count(*) from private.offer_attempts a where a.key = v_at and a.at > now() - interval '1 hour') >= 20 then
      return;
    end if;
    insert into private.offer_attempts (key) values (v_at);
    if v_link.ended_at is null and v_link.expires_at > now()
      and v_offer.withdrawn_kind is distinct from 'wrong_address' and v_offer.misdirected_at is null
      and not private.section_off(v_offer.organisation_id, 'letters')
      and private.company_hold(v_offer.organisation_id) is null
      and not private.feature_killed(v_offer.organisation_id, 'job_offers')
      and not exists (select 1 from public.company_subscriptions s where s.organisation_id = v_offer.organisation_id and s.status = 'read_only')
      and not exists (select 1 from public.company_closures c where c.organisation_id = v_offer.organisation_id and c.cancelled_at is null) then
      if lower(btrim(coalesce(p_email, ''))) = v_offer.email then
        if v_link.opened_at is null then
          update public.letter_links k set opened_at = now() where k.id = v_link.id;
        end if;
        link := v_link;
        offer := v_offer;
        return;
      end if;
    else
      v_link.id := null;
    end if;
  end if;
  -- A failure.
  if (select count(*) from private.offer_attempts a where a.key = v_from and a.at > now() - interval '1 hour') < 300 then
    insert into private.offer_attempts (key) values (v_from);
  end if;
  if v_link.id is not null then
    update public.letter_links k set failed_checks = k.failed_checks + 1, ended_at = case when k.failed_checks >= 4 then now() end
    where k.id = v_link.id;
    if v_link.failed_checks >= 4 then
      insert into public.audit_log (organisation_id, action, entity, entity_id, after)
      values (v_offer.organisation_id, 'offer.link_locked', 'job_offers', v_offer.id, '{}'::jsonb);
    end if;
  end if;
end;
$$;

-- What the page shows once the address is right.
create function private.open_offer(p_link_id uuid, p_token_hash text, p_email text, p_address text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r record;
begin
  select * into r from private.offer_by_link(p_link_id, p_token_hash, p_email, p_address);
  if (r.offer).id is null then
    return null;
  end if;
  if (r.offer).status = 'withdrawn' then
    return jsonb_build_object('status', 'withdrawn');
  end if;
  return (
    select jsonb_build_object('organisation_id', c.organisation_id, 'offer_id', c.offer_id, 'status', (r.offer).status, 'name', (r.offer).name,
      'company_name', c.company_name, 'person_name', c.person_name, 'body', c.body, 'body_sha256', c.body_sha256,
      'signer_name', (r.offer).signer_name, 'signer_role', (r.offer).signer_role, 'sent_at', (r.offer).sent_at,
      'pdf_sha256', c.sent_pdf_sha256, 'typed_name', a.typed_name, 'decline_reason', a.reason, 'answered_at', a.at)
    from public.job_offer_contents c left join public.job_offer_answers a on a.offer_id = c.offer_id
    where c.offer_id = (r.offer).id
  );
end;
$$;

-- Their answer. A word says what happened: accepted, declined, already (answered before: nothing changes), withdrawn
-- (taken back while they read), name, reason, unprintable, changed. Null as in open_offer.
create function private.answer_offer(
  p_link_id uuid, p_token_hash text, p_email text, p_address text, p_answer text, p_typed_name text, p_agreed boolean,
  p_reason text, p_body_sha256 text, p_pdf_sha256 text
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r record;
  v_content public.job_offer_contents;
  v_name text := normalize(btrim(regexp_replace(coalesce(p_typed_name, ''), '\s+', ' ', 'g')), NFC);
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '[\s\x01-\x1f\x7f-\x9f<>]+', ' ', 'g'));
begin
  select * into r from private.offer_by_link(p_link_id, p_token_hash, p_email, p_address);
  if (r.offer).id is null then
    return null;
  end if;
  if (r.offer).status = 'withdrawn' then
    return 'withdrawn';
  elsif (r.offer).status <> 'sent' then
    return 'already';
  end if;
  select c.* into v_content from public.job_offer_contents c where c.offer_id = (r.offer).id;
  if p_answer = 'accepted' then
    if not coalesce(p_agreed, false) or char_length(v_name) not between 2 and 160 or v_name ~ '[\x01-\x1f\x7f-\x9f<>]'
      or not (private.letter_name_words(v_content.person_name) <@ private.letter_name_words(v_name)) then
      return 'name';
    end if;
    if private.letter_unprintable(v_name) is not null then
      return 'unprintable';
    end if;
    if v_content.body_sha256 is distinct from p_body_sha256 or v_content.sent_pdf_sha256 is null
      or v_content.sent_pdf_sha256 is distinct from p_pdf_sha256
      or v_content.sent_pdf_object is distinct from private.letter_object('staff-letters',
        private.letter_pdf_path((r.offer).organisation_id, (r.offer).id, 'sent')) then
      return 'changed';
    end if;
  elsif p_answer = 'declined' then
    if char_length(v_reason) not between 1 and 500 then
      return 'reason';
    end if;
  else
    return null;
  end if;
  insert into public.job_offer_answers (organisation_id, offer_id, answer, statement, typed_name, reason, link_id, link_sent_at,
    email, body_sha256, pdf_sha256)
  values ((r.offer).organisation_id, (r.offer).id, p_answer,
    case p_answer when 'accepted' then 'I accept this offer' else 'I don''t accept this offer' end,
    case p_answer when 'accepted' then v_name end, case p_answer when 'declined' then v_reason end,
    (r.link).id, (r.link).created_at, (r.offer).email, v_content.body_sha256, v_content.sent_pdf_sha256);
  update public.job_offers o set status = p_answer, answered_at = now() where o.id = (r.offer).id;
  return p_answer;
end;
$$;

-- As record_letter_pdf (2.2a): the first copy recorded stands, and which stored object it was is kept with it.
create function private.record_offer_pdf(p_offer_id uuid, p_which text, p_sha256 text, p_size_bytes integer)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_content public.job_offer_contents;
  v_path text;
begin
  perform private.offers_server_only();
  select c.* into v_content from public.job_offer_contents c where c.offer_id = p_offer_id for update;
  if v_content.offer_id is null or p_which is null or p_which not in ('sent', 'signed') then
    raise exception 'That offer wasn''t found.' using errcode = 'MLJF2';
  end if;
  if p_which = 'sent' and v_content.sent_pdf_sha256 is not null then
    return v_content.sent_pdf_sha256;
  elsif p_which = 'signed' and v_content.signed_pdf_sha256 is not null then
    return v_content.signed_pdf_sha256;
  end if;
  if p_which = 'signed' and not exists (
    select 1 from public.job_offer_answers a where a.offer_id = p_offer_id and a.answer = 'accepted') then
    raise exception 'It wasn''t accepted.' using errcode = 'MLJF2';
  end if;
  v_path := private.letter_pdf_path(v_content.organisation_id, p_offer_id, p_which);
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'staff-letters' and o.name = v_path
      and (o.metadata ->> 'size')::bigint = p_size_bytes and o.metadata ->> 'mimetype' = 'application/pdf') then
    raise exception 'The PDF isn''t stored.' using errcode = 'MLJF6';
  end if;
  if p_which = 'sent' then
    update public.job_offer_contents c set sent_pdf_sha256 = p_sha256, sent_pdf_bytes = p_size_bytes, sent_pdf_at = now(),
      sent_pdf_object = private.letter_object('staff-letters', v_path) where c.offer_id = p_offer_id;
  else
    update public.job_offer_contents c set signed_pdf_sha256 = p_sha256, signed_pdf_bytes = p_size_bytes, signed_pdf_at = now(),
      signed_pdf_object = private.letter_object('staff-letters', v_path) where c.offer_id = p_offer_id;
  end if;
  return p_sha256;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. After sending
-- ---------------------------------------------------------------------------------------------

-- What ties a record to an address, beyond somebody having typed it there: they joined through an invite sent to it; or set
-- their PIN from an invite marked as emailed, and the record's address hasn't changed since; or it is their own
-- confirmed login. It is not proof against HR itself, who can hold an invite's token (2.2a has the same limit).
create function private.offer_worker_proven(p_organisation_id uuid, p_worker_id uuid, p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1 from public.onboarding_invites i
      where i.organisation_id = p_organisation_id and i.worker_id = p_worker_id and i.email = p_email and i.status = 'approved')
    or exists (
      select 1 from public.memberships m join auth.users u on u.id = m.user_id
      where m.organisation_id = p_organisation_id and m.worker_id = p_worker_id and m.role <> 'worker'
        and lower(u.email) = p_email and u.email_confirmed_at is not null)
    or exists (
      select 1 from public.workers w
      join public.worker_credentials k on k.worker_id = w.id
      join public.worker_invites i on i.worker_id = w.id and i.used_at = k.pin_set_at and i.sent_via = 'email'
      where w.organisation_id = p_organisation_id and w.id = p_worker_id and lower(btrim(w.email)) = p_email
        and not exists (
          select 1 from public.audit_log a
          where a.organisation_id = p_organisation_id and a.entity = 'workers' and a.entity_id = w.id and a.at >= i.created_at
            and a.action = 'workers.update'
            and lower(btrim(coalesce(a.before ->> 'email', ''))) is distinct from lower(btrim(coalesce(a.after ->> 'email', '')))))
$$;

-- An offer that is somebody's own: the one they joined on, or any to an address of theirs, of their sign-in or of a record
-- they are linked to. For an owner alone, as people's own letters are.
create function private.own_offer_ids_for(p_user_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.offer_id from public.letters l
  where l.offer_id is not null and l.worker_id in (select private.identity_worker_ids_for(p_user_id))
  union
  select o.id from public.job_offers o join auth.users u on lower(u.email) = o.email
  where u.id = p_user_id and u.email_confirmed_at is not null
    and o.organisation_id in (select m.organisation_id from public.memberships m where m.user_id = p_user_id)
  union
  select o.id from public.job_offers o
  join public.workers w on w.organisation_id = o.organisation_id and lower(btrim(w.email)) = o.email
  where w.id in (select private.identity_worker_ids_for(p_user_id))
    -- Typed by somebody else on their record, it would only hide the candidate's offer from them.
    and private.offer_worker_proven(o.organisation_id, w.id, o.email)
$$;
create function private.my_own_offer_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$ select private.own_offer_ids_for(coalesce((select private.session_uid()), auth.uid())) $$;

create function private.offer_not_own(p_offer_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_offer_id in (select private.my_own_offer_ids())
    and not exists (select 1 from public.job_offers o where o.id = p_offer_id and private.has_role(o.organisation_id, array['owner'])) then
    raise exception 'That offer wasn''t found.' using errcode = 'MLJF2';
  end if;
end;
$$;

-- Takes back an offer that waits. "Wrong address" ends its links at once, and the page tells whoever has one nothing. Said of
-- an offer already answered, it ends the links and keeps the answer: somebody else gave it.
create function private.withdraw_offer(p_organisation_id uuid, p_offer_id uuid, p_reason text, p_wrong_address boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_row public.job_offers;
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
begin
  perform private.offer_not_own(p_offer_id);
  if char_length(v_reason) not between 1 and 300 or private.has_personal_number(v_reason) then
    raise exception 'Say why, in up to 300 characters and with no personal numbers.' using errcode = 'MLJF3';
  end if;
  select o.* into v_row from public.job_offers o where o.organisation_id = p_organisation_id and o.id = p_offer_id for update;
  if v_row.id is null then
    raise exception 'That offer wasn''t found.' using errcode = 'MLJF2';
  end if;
  if v_row.status = 'sent' then
    update public.job_offers o set status = 'withdrawn', answered_at = now(), withdrawn_by = v_uid, reason = v_reason,
      withdrawn_kind = case when coalesce(p_wrong_address, false) then 'wrong_address' else 'taken_back' end
    where o.id = v_row.id;
  elsif coalesce(p_wrong_address, false) and v_row.status in ('accepted', 'declined') and v_row.misdirected_at is null
    and not exists (select 1 from public.letters l where l.offer_id = v_row.id and l.status in ('sent', 'signed', 'paper', 'replaced')) then
    update public.job_offers o set misdirected_at = now(), misdirected_by = v_uid, misdirected_note = v_reason where o.id = v_row.id;
  else
    raise exception 'That offer was answered or closed already.' using errcode = 'MLJF2';
  end if;
  if coalesce(p_wrong_address, false) then
    update public.letter_links k set ended_at = now() where k.offer_id = v_row.id and k.ended_at is null;
  end if;
end;
$$;

-- They accepted, and aren't joining after all.
create function private.close_offer(p_organisation_id uuid, p_offer_id uuid, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_row public.job_offers;
  v_note text := btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g'));
begin
  if char_length(v_note) not between 1 and 300 or private.has_personal_number(v_note) then
    raise exception 'Say why, in up to 300 characters and with no personal numbers.' using errcode = 'MLJF3';
  end if;
  perform private.offer_not_own(p_offer_id);
  select o.* into v_row from public.job_offers o where o.organisation_id = p_organisation_id and o.id = p_offer_id for update;
  if v_row.status is distinct from 'accepted' or v_row.closed_at is not null or v_row.misdirected_at is not null or exists (
    select 1 from public.letters l where l.offer_id = p_offer_id and l.status in ('sent', 'signed', 'paper', 'replaced')) then
    raise exception 'Only an accepted offer that nobody has joined on can be closed.' using errcode = 'MLJF2';
  end if;
  update public.job_offers o set closed_at = now(), closed_by = v_uid, closed_note = v_note where o.id = v_row.id;
end;
$$;

-- The working records an accepted offer may belong to: those with its address, and whether that is proven.
create function private.offer_people(p_organisation_id uuid, p_email text, p_name text)
returns table (worker_id uuid, name text, staff_id text, proven boolean, signs_in boolean, same_name boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, btrim(w.first_name || ' ' || w.last_name), w.staff_id,
    private.offer_worker_proven(p_organisation_id, w.id, p_email),
    exists (select 1 from private.letter_workers_with_login(p_organisation_id, array[w.id])),
    -- A shared mailbox: husband and wife both prove one address.
    private.letter_name_words(w.first_name || ' ' || w.last_name) @> private.letter_name_words(p_name)
      or private.letter_name_words(w.first_name || ' ' || w.last_name) <@ private.letter_name_words(p_name)
  from public.workers w
  where w.organisation_id = p_organisation_id and w.status = 'active'
    and (lower(btrim(w.email)) = p_email or w.id in (
      select m.worker_id from public.memberships m join auth.users u on u.id = m.user_id
      where m.organisation_id = p_organisation_id and m.worker_id is not null and lower(u.email) = p_email))
    and w.id not in (select private.my_identity_worker_ids())
  order by w.created_at desc, w.id
  limit 10
$$;

-- "This is them": the very same text goes to the employee as a letter to sign in the app. Chosen by a person, never by
-- itself, and only a record whose address is proven to be the one the offer went to.
create function private.join_offer(p_organisation_id uuid, p_offer_id uuid, p_worker_id uuid, p_other_name boolean)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_offer public.job_offers;
  v_content public.job_offer_contents;
  v_worker public.workers;
  v_id uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_same boolean;
begin
  perform private.letters_not_own(p_worker_id);
  perform private.offer_not_own(p_offer_id);
  select o.* into v_offer from public.job_offers o where o.organisation_id = p_organisation_id and o.id = p_offer_id for update;
  if v_offer.status is distinct from 'accepted' or v_offer.closed_at is not null or v_offer.misdirected_at is not null then
    raise exception 'Only an accepted offer can be joined to an employee.' using errcode = 'MLJF2';
  end if;
  if exists (select 1 from public.letters l where l.offer_id = p_offer_id and l.status in ('sent', 'signed', 'paper', 'replaced')) then
    raise exception 'This offer was sent to an employee already.' using errcode = 'MLJF2';
  end if;
  select w.* into v_worker from public.workers w
  where w.organisation_id = p_organisation_id and w.id = p_worker_id and w.status = 'active' for share;
  select p.same_name into v_same from private.offer_people(p_organisation_id, v_offer.email, v_offer.first_name || ' ' || v_offer.last_name) p
  where p.worker_id = p_worker_id and p.proven;
  if v_worker.id is null or v_same is null then
    raise exception 'That record isn''t shown to belong to the address the offer went to. Email them their app invite, and try again once they have used it.'
      using errcode = 'MLJF5';
  end if;
  if not v_same and not coalesce(p_other_name, false) then
    raise exception 'The offer names %, and this record is %. Tick that they are the same person.', v_offer.first_name || ' ' || v_offer.last_name,
      btrim(v_worker.first_name || ' ' || v_worker.last_name) using errcode = 'MLJF3';
  end if;
  if exists (select 1 from public.letters l where l.worker_id = p_worker_id and l.template_id = v_offer.template_id and l.status = 'sent') then
    raise exception 'They have a letter of this wording still to sign. Withdraw that one first.' using errcode = 'MLJF2';
  end if;
  select c.* into v_content from public.job_offer_contents c where c.offer_id = p_offer_id;
  insert into public.inbox_items (id, organisation_id, worker_id, kind, title, body, link_path)
  values (v_item, p_organisation_id, p_worker_id, 'letter', 'You have a letter to sign', 'Open it in the app.', '/m/letters/' || v_id);
  insert into public.letters (id, organisation_id, worker_id, template_id, template_version_id, name, kind, private, contains_pay,
    is_contract, sent_by, signer_name, signer_role, signer_email, inbox_item_id, offer_id)
  values (v_id, p_organisation_id, p_worker_id, v_offer.template_id, v_offer.template_version_id, v_offer.name, 'sign', true,
    v_offer.contains_pay, v_offer.is_contract, v_uid, v_offer.signer_name, v_offer.signer_role, v_offer.signer_email, v_item, p_offer_id);
  insert into public.letter_contents (letter_id, organisation_id, worker_id, body, body_sha256, company_name, company_address, logo_path,
    person_name, staff_id)
  values (v_id, p_organisation_id, p_worker_id, v_content.body, v_content.body_sha256, v_content.company_name, v_content.company_address,
    v_content.logo_path, v_content.person_name, v_worker.staff_id);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (p_organisation_id, v_uid, 'offer.joined', 'job_offers', p_offer_id,
    case when v_same then '{}'::jsonb else jsonb_build_object('names_differ', true) end);
  return v_id;
end;
$$;

-- Where an offer stands, for a list: the answer, or what its last link is doing.
create function private.offer_state(p_offer public.job_offers)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_offer.misdirected_at is not null then 'wrong_address'
    when p_offer.status <> 'sent' then
      case when p_offer.status = 'accepted' and p_offer.closed_at is not null then 'closed'
        when p_offer.status = 'accepted' and exists (select 1 from public.letters l
          where l.offer_id = p_offer.id and l.status in ('signed', 'paper', 'replaced')) then 'joined'
        when p_offer.status = 'accepted' and exists (select 1 from public.letters l
          where l.offer_id = p_offer.id and l.status = 'sent') then 'joining'
        else p_offer.status end
    -- The last link whose email went is the one they have.
    else coalesce((
      select case when k.failed_checks >= 5 then 'locked' when k.ended_at is not null or k.expires_at <= now() then 'no_answer'
        when k.opened_at is not null then 'opened' else 'sent' end
      from public.letter_links k where k.offer_id = p_offer.id and k.delivery = 'sent' order by k.created_at desc, k.id limit 1), 'not_sent')
  end
$$;

-- People > Letters > Offers. p_list: waiting, todo (accepted, and nobody has joined on it), answered, all. No pay, no text.
create function private.offers_list(p_organisation_id uuid, p_list text, p_limit integer, p_offset integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.offers_caller(p_organisation_id);
  return (
    with x as materialized (
      select o as row, case when o.status = 'sent' then 'waiting' when o.status = 'accepted' and o.closed_at is null and o.misdirected_at is null
        and not exists (select 1 from public.letters l where l.offer_id = o.id and l.status in ('sent', 'signed', 'paper', 'replaced')) then 'todo'
        else 'answered' end as list
      from public.job_offers o where o.organisation_id = p_organisation_id
        and ((select private.has_role(p_organisation_id, array['owner'])) or o.id not in (select private.my_own_offer_ids()))
    ), shown as (
      select x.row, x.list from x where p_list = 'all' or x.list = p_list
      order by (x.row).sent_at desc, (x.row).id limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
    )
    select jsonb_build_object(
      'counts', (select jsonb_build_object('waiting', count(*) filter (where x.list = 'waiting'), 'todo', count(*) filter (where x.list = 'todo'),
        'answered', count(*) filter (where x.list = 'answered'), 'all', count(*)) from x),
      'total', (select count(*) from x where p_list = 'all' or x.list = p_list),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('id', (s.row).id, 'person', (s.row).first_name || ' ' || (s.row).last_name,
        'email', (s.row).email, 'name', (s.row).name, 'sent_at', (s.row).sent_at, 'answered_at', (s.row).answered_at,
        'state', private.offer_state(s.row)) order by (s.row).sent_at desc, (s.row).id) from shown s), '[]'::jsonb))
  );
end;
$$;

-- One offer's page: the facts, never the text.
create function private.offer_facts(p_organisation_id uuid, p_offer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.job_offers;
begin
  perform private.offers_caller(p_organisation_id);
  perform private.offer_not_own(p_offer_id);
  select o.* into v_row from public.job_offers o where o.organisation_id = p_organisation_id and o.id = p_offer_id;
  if v_row.id is null then
    raise exception 'That offer wasn''t found.' using errcode = 'MLJF2';
  end if;
  return jsonb_build_object('id', v_row.id, 'person', v_row.first_name || ' ' || v_row.last_name, 'email', v_row.email,
    'name', v_row.name, 'template_id', v_row.template_id,
    'version', (select v.version from public.letter_template_versions v where v.id = v_row.template_version_id),
    'job_title', v_row.job_title, 'start_date', v_row.start_date, 'status', v_row.status, 'state', private.offer_state(v_row),
    'sent_at', v_row.sent_at, 'signer_name', v_row.signer_name, 'signer_role', v_row.signer_role, 'signer_email', v_row.signer_email,
    'answered_at', v_row.answered_at, 'reason', v_row.reason, 'withdrawn_kind', v_row.withdrawn_kind,
    'withdrawn_by', (select p.full_name from public.profiles p where p.user_id = v_row.withdrawn_by),
    'closed_at', v_row.closed_at, 'closed_note', v_row.closed_note,
    'closed_by', (select p.full_name from public.profiles p where p.user_id = v_row.closed_by),
    'links', coalesce((select jsonb_agg(jsonb_build_object('sent_at', k.created_at, 'expires_at', k.expires_at,
        'delivery', coalesce(k.delivery, 'failed'), 'opened_at', k.opened_at,
        'failed_checks', k.failed_checks, 'ended', k.ended_at is not null or k.expires_at <= now())
        order by k.created_at desc, k.id) from public.letter_links k where k.offer_id = v_row.id), '[]'::jsonb),
    'links_left', greatest(0, 5 - (select count(*) from public.letter_links k where k.offer_id = v_row.id and k.delivery = 'sent')),
    'emails_left', private.offer_emails_left(p_organisation_id),
    'misdirected_at', v_row.misdirected_at, 'misdirected_note', v_row.misdirected_note,
    'misdirected_by', (select p.full_name from public.profiles p where p.user_id = v_row.misdirected_by),
    'answer', (select jsonb_build_object('answer', a.answer, 'typed_name', a.typed_name, 'reason', a.reason, 'at', a.at, 'email', a.email,
        'link_sent_at', a.link_sent_at, 'pdf_sha256', a.pdf_sha256) from public.job_offer_answers a where a.offer_id = v_row.id),
    'letter', (select jsonb_build_object('id', l.id, 'status', l.status, 'worker_id', l.worker_id,
        'person', (select btrim(w.first_name || ' ' || w.last_name) from public.workers w where w.id = l.worker_id))
      from public.letters l where l.offer_id = v_row.id order by l.sent_at desc, l.id limit 1),
    'people', case when v_row.status = 'accepted' and v_row.closed_at is null and v_row.misdirected_at is null then coalesce((
        select jsonb_agg(to_jsonb(p)) from private.offer_people(p_organisation_id, v_row.email, v_row.first_name || ' ' || v_row.last_name) p), '[]'::jsonb) else '[]'::jsonb end,
    'invited', exists (select 1 from public.onboarding_invites i where i.organisation_id = p_organisation_id and i.email = v_row.email
      and i.status in ('sent', 'opened', 'submitted')));
end;
$$;

-- A manager opens the PDF as sent, or the accepted copy: counted with the other files opened (60 an hour), and logged.
create function private.open_offer_file(p_organisation_id uuid, p_offer_id uuid, p_which text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_content public.job_offer_contents;
begin
  perform private.offer_not_own(p_offer_id);
  select c.* into v_content from public.job_offer_contents c where c.organisation_id = p_organisation_id and c.offer_id = p_offer_id;
  if v_content.offer_id is null or p_which is null or p_which not in ('sent', 'signed') or p_which = 'signed' and not exists (
    select 1 from public.job_offer_answers a where a.offer_id = p_offer_id and a.answer = 'accepted') then
    raise exception 'That offer wasn''t found.' using errcode = 'MLJF2';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('staff_document_opens:' || v_uid::text, 0));
  delete from private.staff_document_opens o where o.user_id = v_uid and o.at < now() - interval '1 day';
  if (select count(*) from private.staff_document_opens o where o.user_id = v_uid and o.at > now() - interval '1 hour') >= 60 then
    raise exception 'You opened 60 files in the last hour. Try again later.' using errcode = 'MLJF9';
  end if;
  insert into private.staff_document_opens (user_id, document_id, own) values (v_uid, p_offer_id, false);
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (p_organisation_id, v_uid, 'offer.opened', 'job_offers', p_offer_id, jsonb_build_object('copy', p_which));
  return jsonb_build_object('has', case p_which when 'sent' then v_content.sent_pdf_sha256 else v_content.signed_pdf_sha256 end is not null,
    'sha256', case p_which when 'sent' then v_content.sent_pdf_sha256 else v_content.signed_pdf_sha256 end);
end;
$$;

-- Everything held about one offer's address, for somebody who asks what the company has on them and never joined.
-- p_checked: whoever hands it over has checked who is asking. Logged.
create function private.offer_person_copy(p_organisation_id uuid, p_offer_id uuid, p_checked boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.offers_caller(p_organisation_id);
  v_email text;
begin
  perform private.offer_not_own(p_offer_id);
  select o.email into v_email from public.job_offers o where o.organisation_id = p_organisation_id and o.id = p_offer_id;
  if v_email is null then
    raise exception 'That offer wasn''t found.' using errcode = 'MLJF2';
  end if;
  if not coalesce(p_checked, false) then
    raise exception 'Check who is asking first, then tick that you did.' using errcode = 'MLJF3';
  end if;
  if (select count(*) from public.audit_log a where a.organisation_id = p_organisation_id and a.action = 'offer.copied'
      and a.at > now() - interval '1 hour') >= 10 then
    raise exception 'That''s 10 copies in an hour. Try again later.' using errcode = 'MLJF9';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
  values (p_organisation_id, v_uid, 'offer.copied', 'job_offers', p_offer_id, '{}'::jsonb);
  -- One that went there by mistake was meant for somebody else: only that, when, and the answer given.
  return (
    select jsonb_build_object('email', v_email, 'company_name', (select o.name from public.organisations o where o.id = p_organisation_id),
      'by_mistake', coalesce(jsonb_agg(jsonb_build_object('sent_at', o.sent_at, 'found_at', coalesce(o.misdirected_at, o.answered_at),
        'answer', a.answer, 'answered_at', a.at, 'their_reason', a.reason) order by o.sent_at, o.id) filter (where x.mistake), '[]'::jsonb),
      'offers', coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'letter', o.name, 'first_name', o.first_name, 'last_name', o.last_name,
        'job_title', o.job_title, 'start_date', o.start_date, 'sent_at', o.sent_at, 'sent_by', o.signer_name, 'status', o.status,
        'answered_at', o.answered_at, 'typed_name', a.typed_name, 'their_reason', a.reason, 'company_reason', o.reason,
        'closed_at', o.closed_at, 'closed_note', o.closed_note, 'text', c.body, 'has_sent_pdf', c.sent_pdf_sha256 is not null,
        'has_accepted_pdf', c.signed_pdf_sha256 is not null,
        'links', (select coalesce(jsonb_agg(jsonb_build_object('sent_at', k.created_at, 'expires_at', k.expires_at, 'opened_at', k.opened_at,
          'wrong_addresses', k.failed_checks) order by k.created_at), '[]'::jsonb) from public.letter_links k where k.offer_id = o.id))
        order by o.sent_at, o.id) filter (where not x.mistake), '[]'::jsonb))
    from public.job_offers o
    join public.job_offer_contents c on c.offer_id = o.id
    left join public.job_offer_answers a on a.offer_id = o.id
    cross join lateral (select o.misdirected_at is not null or o.withdrawn_kind is not distinct from 'wrong_address' as mistake) x
    where o.organisation_id = p_organisation_id and o.email = v_email
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. The accepted copy, on file once they have signed in the app
-- ---------------------------------------------------------------------------------------------

create function private.offers_to_finish(p_limit integer)
returns table (offer_id uuid, organisation_id uuid, file boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.offers_server_only();
  return query
  select o.id, o.organisation_id, l.id is not null and not private.section_off(o.organisation_id, 'documents')
  from public.job_offers o
  join public.job_offer_contents c on c.offer_id = o.id
  left join public.letters l on l.offer_id = o.id and l.status in ('signed', 'paper', 'replaced')
  where o.status = 'accepted' and o.document_id is null
    and (c.signed_pdf_sha256 is null or l.id is not null and not private.section_off(o.organisation_id, 'documents'))
  order by o.answered_at limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

create function private.file_accepted_offer(p_offer_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_offer public.job_offers;
  v_content public.job_offer_contents;
  v_worker uuid;
  v_type uuid;
  v_id uuid := gen_random_uuid();
begin
  perform private.offers_server_only();
  select l.worker_id into v_worker from public.letters l where l.offer_id = p_offer_id and l.status in ('signed', 'paper', 'replaced');
  if v_worker is null then
    raise exception 'It is filed once they have signed the same text in the app.' using errcode = 'MLJF2';
  end if;
  perform private.lock_staff_documents(array[v_worker]);
  select o.* into v_offer from public.job_offers o where o.id = p_offer_id for update;
  perform private.assert_section_on(v_offer.organisation_id, 'documents');
  if v_offer.document_id is not null then
    return v_offer.document_id;
  end if;
  select c.* into v_content from public.job_offer_contents c where c.offer_id = p_offer_id;
  if v_offer.status <> 'accepted' or v_content.signed_pdf_sha256 is null then
    raise exception 'There is no accepted copy to file.' using errcode = 'MLJF2';
  end if;
  -- As file_signed_letter (2.2a): new enough for the sweep to leave alone, and the same bytes by the store's own checksum.
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'staff-documents' and o.name = v_offer.organisation_id::text || '/' || p_offer_id::text || '.pdf'
      and (o.metadata ->> 'size')::bigint = v_content.signed_pdf_bytes and o.created_at > now() - interval '90 minutes'
      and split_part(v_content.signed_pdf_object, '|', 3) not in ('', '-')
      and o.metadata ->> 'eTag' = split_part(v_content.signed_pdf_object, '|', 3)
  ) or v_content.signed_pdf_object is distinct from private.letter_object(
      'staff-letters', private.letter_pdf_path(v_offer.organisation_id, p_offer_id, 'signed')) then
    raise exception 'The PDF isn''t stored.' using errcode = 'MLJF6';
  end if;
  v_type := private.letters_document_type(v_offer.organisation_id, v_offer.sent_by);
  insert into public.worker_document_files (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
  values (p_offer_id, v_offer.organisation_id, 'pdf', 'application/pdf', v_offer.organisation_id::text || '/' || p_offer_id::text || '.pdf',
    v_content.signed_pdf_bytes, v_content.signed_pdf_sha256, v_offer.sent_by);
  insert into public.worker_documents (id, organisation_id, worker_id, document_type_id, file_id, issued_on, source, status, created_by)
  values (v_id, v_offer.organisation_id, v_worker, v_type, p_offer_id,
    (v_offer.answered_at at time zone coalesce((select g.timezone from public.organisations g where g.id = v_offer.organisation_id), 'Africa/Lagos'))::date,
    'letter', 'active', v_offer.sent_by);
  update public.job_offers o set document_id = v_id where o.id = p_offer_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Home and the morning email: counts only, for an owner, a super admin and HR
-- ---------------------------------------------------------------------------------------------

create function private.member_is_owner(p_organisation_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_user_id and m.role = 'owner')
$$;

create function private.offer_counts_for(p_organisation_id uuid, p_user_id uuid)
returns table (todo integer, stuck integer, answered integer, no_answer integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (count(*) filter (where o.status = 'accepted' and o.closed_at is null and o.misdirected_at is null and not exists (
      select 1 from public.letters l where l.offer_id = o.id and l.status in ('sent', 'signed', 'paper', 'replaced'))))::integer,
    -- Waiting for a new link, or to be withdrawn.
    (count(*) filter (where o.status = 'sent' and private.offer_state(o) in ('no_answer', 'locked', 'not_sent')))::integer,
    (count(*) filter (where o.status in ('accepted', 'declined') and o.answered_at > now() - interval '24 hours'))::integer,
    -- Said once, the morning after the last link ended.
    (count(*) filter (where o.status = 'sent' and (select max(k.expires_at) from public.letter_links k where k.offer_id = o.id and k.delivery = 'sent')
      between now() - interval '24 hours' and now()))::integer
  from public.job_offers o where o.organisation_id = p_organisation_id
    and (o.status in ('sent', 'accepted') or o.answered_at > now() - interval '24 hours')
    and (private.member_is_owner(p_organisation_id, p_user_id) or o.id not in (select private.own_offer_ids_for(p_user_id)))
$$;

create function private.offer_counts(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.offers_caller(p_organisation_id);
  return (select to_jsonb(c) from private.offer_counts_for(p_organisation_id, private.session_uid()) c);
end;
$$;

do $patch$
begin
  perform private.patch_once(
    'private.daily_digest_facts(uuid, uuid, text[], boolean, date, date, date, date, uuid[])'::regprocedure,
    $l$  -- 2.2a. Counts only, and only of letters this manager may know of.$l$,
    $l$  -- 2.2b. Counts only, and only for those who may know of offers.
  if 'letters' = any (v_keys) and not private.section_off(p_organisation_id, 'letters')
    and v_m.packs::text[] && array['owner', 'hr'] and not private.member_area_hidden(p_organisation_id, p_user_id, 'people') then
    select v_out || jsonb_build_object('offers_answered', c.answered, 'offers_no_answer', c.no_answer) into v_out
    from private.offer_counts_for(p_organisation_id, p_user_id) c;
  end if;
  -- 2.2a. Counts only, and only of letters this manager may know of.$l$);
  -- A letter that repeats an accepted offer says so on its page.
  perform private.patch_once('private.letter_facts(uuid, uuid)'::regprocedure,
    $l$      'replaces', v_row.replaces, 'replaced_by', v_row.replaced_by,$l$,
    $l$      'replaces', v_row.replaces, 'replaced_by', v_row.replaced_by,
      'offer_id', case when v_hr then v_row.offer_id end, -- 2.2b$l$);
end;
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 8. The exports
-- ---------------------------------------------------------------------------------------------

-- In a person's own copy: the offer they accepted, once they signed the same text in the app.
create function private.offers_of_worker(p_organisation_id uuid, p_worker_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.offer_id from public.letters l
  where l.organisation_id = p_organisation_id and l.worker_id = p_worker_id and l.offer_id is not null
    and l.status in ('signed', 'paper', 'replaced')
$$;

create function private.data_export_worker_offers(p_export_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_export public.data_exports := private.data_export_mine(p_export_id, 'worker');
begin
  return jsonb_build_object(
    -- Offers to the address on their record that aren't here: nobody has shown yet that they are theirs.
    'elsewhere', (select count(*) from public.job_offers o join public.workers w on w.id = v_export.worker_id
      where o.organisation_id = v_export.organisation_id and o.email = lower(btrim(w.email))
        and o.id not in (select private.offers_of_worker(v_export.organisation_id, v_export.worker_id))),
    'offers', coalesce((
    select jsonb_agg(jsonb_build_object('letter', o.name, 'first_name', o.first_name, 'last_name', o.last_name, 'email', o.email,
      'job_title', o.job_title, 'start_date', o.start_date, 'sent_at', o.sent_at, 'accepted_at', o.answered_at,
      'typed_name', a.typed_name, 'text', c.body) order by o.sent_at, o.id)
    from public.job_offers o join public.job_offer_contents c on c.offer_id = o.id left join public.job_offer_answers a on a.offer_id = o.id
    where o.organisation_id = v_export.organisation_id
      and o.id in (select private.offers_of_worker(v_export.organisation_id, v_export.worker_id))
  ), '[]'::jsonb));
end;
$$;

-- A company's copy has every offer's PDFs, for an owner and a super admin (nobody's offer is a record of their own).
do $patch$
begin
  perform private.patch_once('private.staff_letter_paths(uuid)'::regprocedure,
    $l$      or l.worker_id not in (select private.my_identity_worker_ids()))$l$,
    $l$      or l.worker_id not in (select private.my_identity_worker_ids()))
  union all -- 2.2b
  select private.letter_pdf_path(o.organisation_id, o.id, x.which)
  from public.job_offers o cross join (values ('sent'), ('signed')) x(which)
  where o.organisation_id = p_organisation_id
    and ((select private.has_role(p_organisation_id, array['owner']))
      or o.id not in (select private.my_own_offer_ids()))$l$);
  perform private.patch_once('private.data_export_worker_files(uuid)'::regprocedure,
    $l$    select 'staff-letters', private.letter_pdf_path(v_org, c.letter_id, x.which), x.size_bytes, 'letter', null -- 2.2a$l$,
    $l$    select 'staff-letters', private.letter_pdf_path(v_org, c.offer_id, x.which), x.size_bytes, 'letter', null -- 2.2b
    from public.job_offer_contents c
    cross join lateral (values ('sent', c.sent_pdf_bytes::bigint), ('signed', c.signed_pdf_bytes::bigint)) x(which, size_bytes)
    where c.organisation_id = v_org and x.size_bytes is not null and c.offer_id in (select private.offers_of_worker(v_org, v_worker))
    union all
    select 'staff-letters', private.letter_pdf_path(v_org, c.letter_id, x.which), x.size_bytes, 'letter', null -- 2.2a$l$);
  -- What an offer says comes through the export's own read: no session reads it.
  perform private.patch_once('private.data_export_off_tables(uuid, text)'::regprocedure,
    $l$        when t.table_name in ('letters', 'letter_contents', 'letter_signatures') then -- 2.2a$l$,
    $l$        when t.table_name in ('letters', 'letter_contents', 'letter_signatures', 'job_offers', 'job_offer_contents',
          'job_offer_answers') then -- 2.2a, 2.2b$l$);
  perform private.patch_once('private.data_export_rows(uuid, text, text, text, uuid, integer, integer)'::regprocedure,
    $l$      -- 2.2a: in a person's copy, never a letter that was about somebody else; in a super admin's company$l$,
    $l$      -- 2.2b: in a super admin's company copy, never an offer of their own.
      when p_table in ('job_offers', 'job_offer_contents', 'job_offer_answers') then
        case when private.has_role(v_export.organisation_id, array['owner']) then ''
          else format('and t.%I not in (select private.my_own_offer_ids())', case p_table when 'job_offers' then 'id' else 'offer_id' end) end
      -- 2.2a: in a person's copy, never a letter that was about somebody else; in a super admin's company$l$);
end;
$patch$;

create policy job_offers_own on public.job_offers as restrictive for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner'])) or id not in (select private.my_own_offer_ids()));
create policy letter_links_own on public.letter_links as restrictive for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner'])) or offer_id not in (select private.my_own_offer_ids()));
create policy job_offer_answers_own on public.job_offer_answers as restrictive for select to authenticated using (
  organisation_id in (select private.role_org_ids(array['owner'])) or offer_id not in (select private.my_own_offer_ids()));

-- ---------------------------------------------------------------------------------------------
-- 9. What the app calls
-- ---------------------------------------------------------------------------------------------

create function public.offer_preview(p_organisation_id uuid, p_template_id uuid, p_person jsonb)
returns jsonb language sql set search_path = '' as $$ select private.offer_preview(p_organisation_id, p_template_id, p_person) $$;
create function public.send_offer(p_organisation_id uuid, p_template_id uuid, p_version_id uuid, p_person jsonb)
returns jsonb language sql set search_path = '' as $$ select private.send_offer(p_organisation_id, p_template_id, p_version_id, p_person) $$;
create function public.ask_offer_link(p_organisation_id uuid, p_offer_id uuid)
returns uuid language sql set search_path = '' as $$ select private.ask_offer_link(p_organisation_id, p_offer_id) $$;
create function public.withdraw_offer(p_organisation_id uuid, p_offer_id uuid, p_reason text, p_wrong_address boolean default false)
returns void language sql set search_path = '' as $$ select private.withdraw_offer(p_organisation_id, p_offer_id, p_reason, p_wrong_address) $$;
create function public.close_offer(p_organisation_id uuid, p_offer_id uuid, p_note text)
returns void language sql set search_path = '' as $$ select private.close_offer(p_organisation_id, p_offer_id, p_note) $$;
create function public.join_offer(p_organisation_id uuid, p_offer_id uuid, p_worker_id uuid, p_other_name boolean default false)
returns uuid language sql set search_path = '' as $$ select private.join_offer(p_organisation_id, p_offer_id, p_worker_id, p_other_name) $$;
create function public.offers_list(p_organisation_id uuid, p_list text, p_limit integer default 50, p_offset integer default 0)
returns jsonb language sql stable set search_path = '' as $$ select private.offers_list(p_organisation_id, p_list, p_limit, p_offset) $$;
create function public.offer_facts(p_organisation_id uuid, p_offer_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.offer_facts(p_organisation_id, p_offer_id) $$;
create function public.open_offer_file(p_organisation_id uuid, p_offer_id uuid, p_which text)
returns jsonb language sql set search_path = '' as $$ select private.open_offer_file(p_organisation_id, p_offer_id, p_which) $$;
create function public.offer_person_copy(p_organisation_id uuid, p_offer_id uuid, p_checked boolean)
returns jsonb language sql set search_path = '' as $$ select private.offer_person_copy(p_organisation_id, p_offer_id, p_checked) $$;
create function public.offer_counts(p_organisation_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.offer_counts(p_organisation_id) $$;
create function public.data_export_worker_offers(p_export_id uuid)
returns jsonb language sql stable set search_path = '' as $$ select private.data_export_worker_offers(p_export_id) $$;

create function public.arm_offer_link(p_link_id uuid, p_token_hash text, p_platform_cap integer)
returns jsonb language sql set search_path = '' as $$ select private.arm_offer_link(p_link_id, p_token_hash, p_platform_cap) $$;
create function public.claim_offer_email(p_organisation_id uuid, p_kind text, p_ref uuid, p_platform_cap integer)
returns boolean language sql set search_path = '' as $$ select private.claim_offer_email(p_organisation_id, p_kind, p_ref, p_platform_cap) $$;
create function public.release_offer_email(p_kind text, p_ref uuid)
returns void language sql set search_path = '' as $$ select private.release_offer_email(p_kind, p_ref) $$;
create function public.record_offer_delivery(p_link_id uuid, p_delivery text)
returns void language sql set search_path = '' as $$ select private.record_offer_delivery(p_link_id, p_delivery) $$;
create function public.open_offer(p_link_id uuid, p_token_hash text, p_email text, p_address text)
returns jsonb language sql set search_path = '' as $$ select private.open_offer(p_link_id, p_token_hash, p_email, p_address) $$;
create function public.answer_offer(
  p_link_id uuid, p_token_hash text, p_email text, p_address text, p_answer text, p_typed_name text default null, p_agreed boolean default false,
  p_reason text default null, p_body_sha256 text default null, p_pdf_sha256 text default null
)
returns text language sql set search_path = '' as $$
  select private.answer_offer(p_link_id, p_token_hash, p_email, p_address, p_answer, p_typed_name, p_agreed, p_reason, p_body_sha256, p_pdf_sha256)
$$;
create function public.record_offer_pdf(p_offer_id uuid, p_which text, p_sha256 text, p_size_bytes integer)
returns text language sql set search_path = '' as $$ select private.record_offer_pdf(p_offer_id, p_which, p_sha256, p_size_bytes) $$;
create function public.offers_to_finish(p_limit integer default 100)
returns table (offer_id uuid, organisation_id uuid, file boolean) language sql stable set search_path = '' as $$
  select * from private.offers_to_finish(p_limit)
$$;
create function public.file_accepted_offer(p_offer_id uuid)
returns uuid language sql set search_path = '' as $$ select private.file_accepted_offer(p_offer_id) $$;

do $grants$
declare
  v_fn record;
  v_open constant text[] := array['offer_preview', 'send_offer', 'ask_offer_link', 'withdraw_offer', 'close_offer', 'join_offer', 'offers_list',
    'offer_facts', 'open_offer_file', 'offer_person_copy', 'offer_counts', 'data_export_worker_offers', 'my_own_offer_ids'];
  v_server constant text[] := array['arm_offer_link', 'claim_offer_email', 'release_offer_email', 'record_offer_delivery', 'open_offer', 'answer_offer', 'record_offer_pdf',
    'offers_to_finish', 'file_accepted_offer'];
  v_inner constant text[] := array['offers_not_lira', 'job_offers_guard', 'job_offer_contents_guard', 'letter_links_guard', 'job_offer_answers_guard',
    'job_offer_answers_check', 'letter_contents_offer_check', 'job_offers_audit', 'offers_caller', 'offer_address', 'offer_details', 'offer_version',
    'offers_server_only', 'offers_a_day', 'offer_emails_left', 'own_offer_ids_for', 'member_is_owner', 'offer_by_link', 'offer_worker_proven', 'offer_people', 'offer_state', 'offer_counts_for', 'offers_of_worker', 'offer_not_own'];
begin
  for v_fn in
    select p.oid::regprocedure as f, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('private', 'public') and p.proname = any (v_open || v_server || v_inner)
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn.f);
    if v_fn.proname = any (v_open) then
      execute format('grant execute on function %s to authenticated', v_fn.f);
    elsif v_fn.proname = any (v_server) then
      execute format('grant execute on function %s to service_role', v_fn.f);
    end if;
  end loop;
end;
$grants$;

drop function private.patch_once(regprocedure, text, text);
