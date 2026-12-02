-- Slice 6.3: invoice PDF and email (docs/PHASE_6.md 6.3; decisions 19 and 20, "Choices made"
-- on the invoice PDF, the accountant's answers of 1 Dec 2026; CLAUDE.md rules 5, 6, 8 and 9).
--
-- 1. invoice_documents (insert-only): one row each time the server makes a POSTED invoice's PDF,
--    with its object path in the private `invoices` bucket ({organisation_id}/{invoice_id}.pdf,
--    fixed here from the row's ids), its SHA-256 and size, who made it and when. The file is
--    never overwritten (the server uploads without upsert); the newest row is the document. No
--    role, not the secret key and not the database owner can update, delete or truncate a row
--    (ENABLE ALWAYS guards, which replica mode doesn't skip and which read no session setting).
--    Written only by record_invoice_document (the secret key, after the server uploaded the PDF).
-- 2. The private bucket `invoices` (PDF only, 5 MB or less). No storage.objects policy names it,
--    so no signed-in role reads, lists, signs or writes its objects; the server uploads with the
--    secret key and signs 60-second URLs only after open_invoice_document said yes (and audited
--    the download). Credit notes (6.7) and receipts (6.6) use the same bucket.
-- 3. invoice_sends: every client email about an invoice (kind invoice now; credit_note, receipt
--    and reminder for 6.6 to 6.8), with the client_contacts ids it went to and whether the
--    company's invoice email was copied, never an address. A row's facts never change and it is
--    never deleted; its outcome is written once: a send claimed under the caps starts `pending`
--    and finish_invoice_send moves it to sent (with Resend's message id), failed (with the error
--    name) or not_configured (no email key outside production); a send over a cap is written as
--    `refused_cap`, final, with the cap that refused it (decision 20: refused, never dropped).
-- 4. claim_billing_email (the secret key): the client billing caps, under one lock: per company
--    p_company_cap a day, per client p_client_cap a day, one reminder per invoice a day, and a
--    platform ceiling p_platform_cap across all companies, each counted in recipients (to and
--    copy) over the last 24 hours of sent rows and pending rows under 15 minutes old. The
--    server passes the caps
--    (src/server/business/invoicing/invoice-sends.ts). Writes the row either way.
-- 5. invoice_document_bank_at (the secret key): the moment the invoice's bank account was chosen
--    at posting (the end of the issue day in the company's time zone, never after posted_at), so
--    the server reads the same account through org_bank_account_as_of and decrypts it in memory.
--
-- Reads: owner, admin, finance and ops_manager read invoice_documents and invoice_sends (RLS);
-- opening the PDF is owner, finance and ops_manager (no PDF for admin, "Roles and access").
--
-- Refusals (SQLSTATE), mapped in src/server/business/invoicing/invoices.ts:
--   MLINI invoice documents and sends are kept as written    MLINJ the invoice isn't posted
--   MLINK the PDF isn't made yet                              MLINL a document or send that
--                                                                   doesn't match its invoice
--   MLINM a contact isn't an active contact of the client     MLINN the send is already finished
--   42501 the wrong role or caller; P0002 not found; 22023 an invalid input

-- ---------------------------------------------------------------------------
-- 1. invoice_documents
-- ---------------------------------------------------------------------------

create table public.invoice_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  invoice_id uuid not null,
  storage_path text not null,
  sha256 text not null
    constraint invoice_documents_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer not null
    constraint invoice_documents_size check (size_bytes between 1 and 5242880),
  -- Who posted, sent or asked for it, or null for a server retry.
  made_by uuid,
  made_at timestamptz not null default now(),
  constraint invoice_documents_organisation_id_id_key unique (organisation_id, id),
  constraint invoice_documents_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.invoices (organisation_id, id),
  constraint invoice_documents_path check (
    storage_path = organisation_id::text || '/' || invoice_id::text || '.pdf'
  )
);

create index invoice_documents_invoice_idx
  on public.invoice_documents (organisation_id, invoice_id, made_at desc);

comment on table public.invoice_documents is
  'A posted invoice''s PDF in the private invoices bucket (slice 6.3): path, SHA-256, size, who and when. Insert-only; the newest row per invoice is the document.';

-- BEFORE INSERT/UPDATE/DELETE: a new row is for a posted invoice, at that invoice's path; nothing
-- changes or goes afterwards.
create function private.invoice_documents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lifecycle text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'Invoice documents are kept as written.' using errcode = 'MLINI';
  end if;
  select i.lifecycle into v_lifecycle
  from public.invoices i
  where i.organisation_id = new.organisation_id and i.id = new.invoice_id;
  if v_lifecycle is null then
    raise exception 'That document doesn''t match its invoice.' using errcode = 'MLINL';
  end if;
  if v_lifecycle <> 'posted' then
    raise exception 'A PDF is made once the invoice is posted.' using errcode = 'MLINJ';
  end if;
  new.storage_path := new.organisation_id::text || '/' || new.invoice_id::text || '.pdf';
  new.made_at := now();
  return new;
end;
$$;

revoke all on function private.invoice_documents_guard() from public, anon, authenticated;

create trigger invoice_documents_guard before insert or update or delete on public.invoice_documents
  for each row execute function private.invoice_documents_guard();

create function private.invoice_send_records_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
end;
$$;

revoke all on function private.invoice_send_records_no_truncate() from public, anon, authenticated;

create trigger invoice_documents_no_truncate before truncate on public.invoice_documents
  for each statement execute function private.invoice_send_records_no_truncate();

alter table public.invoice_documents enable always trigger invoice_documents_guard;
alter table public.invoice_documents enable always trigger invoice_documents_no_truncate;

alter table public.invoice_documents enable row level security;

create policy invoice_documents_select on public.invoice_documents for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.invoice_documents from anon, authenticated, service_role;
grant select on table public.invoice_documents to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The private bucket
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices', 'invoices', false, 5242880, array['application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- No storage.objects policy names this bucket: with RLS on storage.objects, signed-in users can't
-- select (download, list, sign), insert, update or delete its objects. The secret key writes them
-- and signs 60-second URLs (src/server/business/invoicing/invoice-documents.ts) after
-- open_invoice_document.

-- ---------------------------------------------------------------------------
-- 3. invoice_sends
-- ---------------------------------------------------------------------------

create table public.invoice_sends (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  invoice_id uuid not null,
  client_id uuid not null,
  kind text not null
    constraint invoice_sends_kind_value check (kind in ('invoice', 'credit_note', 'receipt', 'reminder')),
  -- The client_contacts the email went to (never their addresses).
  contact_ids uuid[] not null
    constraint invoice_sends_contacts_count check (cardinality(contact_ids) between 1 and 10),
  -- Whether the company's invoice email was copied.
  cc_invoice_email boolean not null,
  -- Addresses on the email (to and copy): what the caps count.
  recipients integer not null
    constraint invoice_sends_recipients_range check (recipients between 1 and 11),
  status text not null
    constraint invoice_sends_status_value check (
      status in ('pending', 'sent', 'failed', 'not_configured', 'refused_cap')
    ),
  -- Which cap refused it.
  refused_by text
    constraint invoice_sends_refused_by_value check (
      refused_by in ('company', 'client', 'invoice', 'platform')
    ),
  error_name text
    constraint invoice_sends_error_name_format check (error_name ~ '^[A-Za-z0-9_ .-]{1,80}$'),
  resend_message_id text
    constraint invoice_sends_message_id_format check (resend_message_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  -- The person who sent it, or null when the server sent it (receipts, reminders).
  sent_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint invoice_sends_organisation_id_id_key unique (organisation_id, id),
  constraint invoice_sends_invoice_fkey foreign key (organisation_id, invoice_id)
    references public.invoices (organisation_id, id),
  constraint invoice_sends_client_fkey foreign key (organisation_id, client_id)
    references public.clients (organisation_id, id),
  constraint invoice_sends_recipients_count check (
    recipients = cardinality(contact_ids) + case when cc_invoice_email then 1 else 0 end
  ),
  constraint invoice_sends_status_shape check (
    case status
      when 'pending' then
        num_nonnulls(refused_by, error_name, resend_message_id, finished_at) = 0
      when 'sent' then
        finished_at is not null and refused_by is null and error_name is null
      when 'failed' then
        finished_at is not null and refused_by is null and error_name is not null
        and resend_message_id is null
      when 'not_configured' then
        finished_at is not null and num_nonnulls(refused_by, error_name, resend_message_id) = 0
      else
        finished_at is not null and refused_by is not null
        and num_nonnulls(error_name, resend_message_id) = 0
    end
  ),
  -- A person sends invoices and credit notes; the server may also send receipts and reminders.
  constraint invoice_sends_sender check (sent_by is not null or kind in ('receipt', 'reminder'))
);

create index invoice_sends_invoice_idx on public.invoice_sends (organisation_id, invoice_id, created_at desc);
create index invoice_sends_recent_idx on public.invoice_sends (created_at)
  where status in ('pending', 'sent');
create index invoice_sends_client_idx on public.invoice_sends (organisation_id, client_id, created_at);

comment on table public.invoice_sends is
  'Client emails about an invoice (slice 6.3; kinds credit_note, receipt and reminder from 6.6 to 6.8): contact ids, never addresses. Facts never change; the outcome (pending -> sent, failed or not_configured) is written once by finish_invoice_send. refused_cap rows are final.';

-- BEFORE INSERT/UPDATE/DELETE for every role:
-- * a new row is for a posted invoice and that invoice's client, names only active contacts of
--   that client, and starts pending or refused_cap (the claim function writes it);
-- * a pending row's outcome is written once (status, message id, error name, finished_at); every
--   other column never changes; a finished row never changes;
-- * nothing is ever deleted.
create function private.invoice_sends_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv record;
begin
  if tg_op = 'DELETE' then
    raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
  end if;
  if tg_op = 'INSERT' then
    select i.lifecycle, i.client_id into v_inv
    from public.invoices i
    where i.organisation_id = new.organisation_id and i.id = new.invoice_id;
    if v_inv.lifecycle is null or v_inv.client_id <> new.client_id then
      raise exception 'That send doesn''t match its invoice.' using errcode = 'MLINL';
    end if;
    if v_inv.lifecycle <> 'posted' then
      raise exception 'An invoice is sent once it is posted.' using errcode = 'MLINJ';
    end if;
    if exists (
      select 1 from unnest(new.contact_ids) as c(id)
      where not exists (
        select 1 from public.client_contacts cc
        where cc.organisation_id = new.organisation_id and cc.client_id = new.client_id
          and cc.id = c.id and cc.status = 'active'
      )
    ) or cardinality(new.contact_ids) <> (select count(distinct c.id) from unnest(new.contact_ids) as c(id)) then
      raise exception 'Send only to the client''s own contacts, once each.' using errcode = 'MLINM';
    end if;
    if new.status not in ('pending', 'refused_cap') then
      raise exception 'A send starts pending or refused.' using errcode = 'MLINL';
    end if;
    new.created_at := now();
    new.finished_at := case when new.status = 'refused_cap' then now() end;
    return new;
  end if;
  -- UPDATE: only a pending row's outcome, once.
  if old.status <> 'pending' then
    raise exception 'This send is already finished.' using errcode = 'MLINN';
  end if;
  if new.status not in ('sent', 'failed', 'not_configured') then
    raise exception 'A send finishes as sent, failed or not configured.' using errcode = 'MLINL';
  end if;
  if (new.id, new.organisation_id, new.invoice_id, new.client_id, new.kind, new.contact_ids,
      new.cc_invoice_email, new.recipients, new.sent_by, new.created_at, new.refused_by)
    is distinct from
    (old.id, old.organisation_id, old.invoice_id, old.client_id, old.kind, old.contact_ids,
      old.cc_invoice_email, old.recipients, old.sent_by, old.created_at, old.refused_by) then
    raise exception 'Invoice documents and sends are kept as written.' using errcode = 'MLINI';
  end if;
  new.finished_at := now();
  return new;
end;
$$;

revoke all on function private.invoice_sends_guard() from public, anon, authenticated;

create trigger invoice_sends_guard before insert or update or delete on public.invoice_sends
  for each row execute function private.invoice_sends_guard();
create trigger invoice_sends_no_truncate before truncate on public.invoice_sends
  for each statement execute function private.invoice_send_records_no_truncate();

alter table public.invoice_sends enable always trigger invoice_sends_guard;
alter table public.invoice_sends enable always trigger invoice_sends_no_truncate;

alter table public.invoice_sends enable row level security;

create policy invoice_sends_select on public.invoice_sends for select to authenticated
  using (organisation_id in (
    select private.role_org_ids(array['owner', 'admin', 'finance', 'ops_manager'])
  ));

revoke all on table public.invoice_sends from anon, authenticated, service_role;
grant select on table public.invoice_sends to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Functions
-- ---------------------------------------------------------------------------

-- The secret key with no signed-in user.
create function private.invoice_send_server_only()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' or auth.uid() is not null then
    raise exception 'Only the server makes and sends invoice documents.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.invoice_send_server_only() from public, anon, authenticated;

-- The server uploaded a posted invoice's PDF: record it (insert-only), with the person whose
-- posting or send made it (or null for a retry). Audited. MLINJ when the invoice isn't posted;
-- MLINL when the file isn't in the bucket at the invoice's path with that size.
create function private.record_invoice_document(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_actor uuid,
  p_sha256 text,
  p_size_bytes integer
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lifecycle text;
  v_path text;
  v_id uuid;
  v_latest public.invoice_documents%rowtype;
begin
  perform private.invoice_send_server_only();
  perform pg_advisory_xact_lock(hashtextextended('invoice_documents:' || coalesce(p_invoice_id::text, ''), 0));
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_size_bytes is null or p_size_bytes not between 1 and 5242880 then
    raise exception 'That document doesn''t match its invoice.' using errcode = 'MLINL';
  end if;
  if p_actor is not null and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
  ) then
    raise exception 'That person isn''t in this company.' using errcode = '42501';
  end if;
  select i.lifecycle into v_lifecycle
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if v_lifecycle is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_lifecycle <> 'posted' then
    raise exception 'A PDF is made once the invoice is posted.' using errcode = 'MLINJ';
  end if;
  v_path := p_organisation_id::text || '/' || p_invoice_id::text || '.pdf';
  -- The server uploads first and never overwrites: a row never points at a missing file, and
  -- the size recorded is the size stored.
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'invoices' and o.name = v_path
      and (o.metadata ->> 'size') is not null
      and (o.metadata ->> 'size')::bigint = p_size_bytes
  ) then
    raise exception 'The invoice''s PDF isn''t in storage as recorded.' using errcode = 'MLINL';
  end if;
  select d.* into v_latest
  from public.invoice_documents d
  where d.organisation_id = p_organisation_id and d.invoice_id = p_invoice_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_latest.id is not null and v_latest.sha256 = p_sha256 and v_latest.size_bytes = p_size_bytes then
    return v_latest.id;
  end if;
  perform set_config('metalira.audit_channel', 'system', true);
  insert into public.invoice_documents (
    organisation_id, invoice_id, storage_path, sha256, size_bytes, made_by
  )
  values (p_organisation_id, p_invoice_id, v_path, p_sha256, p_size_bytes, p_actor)
  returning id into v_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, p_actor, 'invoice.pdf_made', 'invoices', p_invoice_id, null,
    jsonb_build_object('document_id', v_id, 'sha256', p_sha256, 'size_bytes', p_size_bytes)
  );
  return v_id;
end;
$$;

revoke all on function private.record_invoice_document(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function private.record_invoice_document(uuid, uuid, uuid, text, integer) to service_role;

create function public.record_invoice_document(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_actor uuid,
  p_sha256 text,
  p_size_bytes integer
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_invoice_document(p_organisation_id, p_invoice_id, p_actor, p_sha256, p_size_bytes)
$$;

revoke all on function public.record_invoice_document(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.record_invoice_document(uuid, uuid, uuid, text, integer) to service_role;

-- Yes or no to downloading a posted invoice's PDF, before the server signs a 60-second URL: owner,
-- finance and ops_manager (admins read invoices but download no PDF). Audited
-- (invoice.pdf_downloaded: invoice and document ids; never the path or URL). Returns the
-- document's id, its path (for the server to sign) and the invoice number.
create function private.open_invoice_document(p_organisation_id uuid, p_invoice_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_inv record;
  v_doc public.invoice_documents%rowtype;
begin
  if v_uid is null or p_organisation_id is null or p_invoice_id is null
    or not private.has_role(p_organisation_id, array['owner', 'finance', 'ops_manager']) then
    raise exception 'Only an owner, Finance or an operations manager downloads invoice PDFs.'
      using errcode = '42501';
  end if;
  select i.lifecycle, i.number into v_inv
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if v_inv.lifecycle is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'posted' then
    raise exception 'A PDF is made once the invoice is posted.' using errcode = 'MLINJ';
  end if;
  select d.* into v_doc
  from public.invoice_documents d
  where d.organisation_id = p_organisation_id and d.invoice_id = p_invoice_id
  order by d.made_at desc, d.id desc
  limit 1;
  if v_doc.id is null then
    raise exception 'The PDF isn''t made yet. Try again in a minute.' using errcode = 'MLINK';
  end if;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_uid, 'invoice.pdf_downloaded', 'invoices', p_invoice_id, null,
    jsonb_build_object('document_id', v_doc.id)
  );
  return jsonb_build_object(
    'document_id', v_doc.id,
    'storage_path', v_doc.storage_path,
    'number', v_inv.number
  );
end;
$$;

revoke all on function private.open_invoice_document(uuid, uuid) from public, anon;
grant execute on function private.open_invoice_document(uuid, uuid) to authenticated;

create function public.open_invoice_document(p_organisation_id uuid, p_invoice_id uuid)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.open_invoice_document(p_organisation_id, p_invoice_id)
$$;

revoke all on function public.open_invoice_document(uuid, uuid) from public, anon;
grant execute on function public.open_invoice_document(uuid, uuid) to authenticated;

-- The moment post_invoice read the company's bank account at: the end of the issue day in the
-- company's time zone, never after the posting (posted_at is that transaction's now()). Secret
-- key only: the server then reads org_bank_account_as_of at this moment and checks the account
-- is the invoice's organisation_bank_account_id before decrypting it.
create function private.invoice_document_bank_at(p_organisation_id uuid, p_invoice_id uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_at timestamptz;
  v_lifecycle text;
begin
  perform private.invoice_send_server_only();
  select i.lifecycle,
    least(
      i.posted_at,
      ((i.issue_date + 1)::timestamp at time zone coalesce(o.timezone, 'Africa/Lagos'))
        - interval '1 microsecond'
    )
  into v_lifecycle, v_at
  from public.invoices i
  join public.organisations o on o.id = i.organisation_id
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if v_lifecycle is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_lifecycle <> 'posted' then
    raise exception 'A PDF is made once the invoice is posted.' using errcode = 'MLINJ';
  end if;
  return v_at;
end;
$$;

revoke all on function private.invoice_document_bank_at(uuid, uuid) from public, anon, authenticated;
grant execute on function private.invoice_document_bank_at(uuid, uuid) to service_role;

create function public.invoice_document_bank_at(p_organisation_id uuid, p_invoice_id uuid)
returns timestamptz
language sql
stable
security invoker
set search_path = ''
as $$
  select private.invoice_document_bank_at(p_organisation_id, p_invoice_id)
$$;

revoke all on function public.invoice_document_bank_at(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_document_bank_at(uuid, uuid) to service_role;

-- Claims one client email about a posted invoice under the billing caps (decision 20), for the
-- server only. p_actor is the person sending (owner or finance) or null for the server's own
-- receipts and reminders. Writes the invoice_sends row: pending when it may be sent now, else
-- refused_cap with the cap that refused it (never dropped). Returns {send_id, status, refused_by}.
create function private.claim_billing_email(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_kind text,
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_actor uuid,
  p_company_cap integer,
  p_client_cap integer,
  p_platform_cap integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv record;
  v_recipients integer;
  v_company integer;
  v_client integer;
  v_platform integer;
  v_refused text;
  v_id uuid;
  v_status text;
begin
  perform private.invoice_send_server_only();
  if p_company_cap is null or p_company_cap < 0 or p_client_cap is null or p_client_cap < 0
    or p_platform_cap is null or p_platform_cap < 0 then
    raise exception 'Caps must be zero or more.' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('invoice', 'credit_note', 'receipt', 'reminder') then
    raise exception 'Unknown email kind.' using errcode = '22023';
  end if;
  if p_contact_ids is null or cardinality(p_contact_ids) not between 1 and 10
    or p_cc_invoice_email is null then
    raise exception 'Send to 1 to 10 of the client''s contacts.' using errcode = 'MLINM';
  end if;
  if p_actor is null then
    if p_kind not in ('receipt', 'reminder') then
      raise exception 'A person sends invoices and credit notes.' using errcode = '42501';
    end if;
  elsif not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = p_actor
      and m.role::text in ('owner', 'finance')
  ) then
    raise exception 'Only an owner or Finance sends invoices.' using errcode = '42501';
  end if;
  select i.lifecycle, i.client_id into v_inv
  from public.invoices i
  where i.organisation_id = p_organisation_id and i.id = p_invoice_id;
  if v_inv.lifecycle is null then
    raise exception 'That invoice wasn''t found.' using errcode = 'P0002';
  end if;
  if v_inv.lifecycle <> 'posted' then
    raise exception 'An invoice is sent once it is posted.' using errcode = 'MLINJ';
  end if;
  v_recipients := cardinality(p_contact_ids) + case when p_cc_invoice_email then 1 else 0 end;

  -- One claim at a time across every company, so no two sends pass a cap together.
  perform pg_advisory_xact_lock(hashtextextended('billing_email_cap', 0));
  select
    coalesce(sum(s.recipients) filter (where s.organisation_id = p_organisation_id), 0)::integer,
    coalesce(sum(s.recipients) filter (
      where s.organisation_id = p_organisation_id and s.client_id = v_inv.client_id), 0)::integer,
    coalesce(sum(s.recipients), 0)::integer
  into v_company, v_client, v_platform
  from public.invoice_sends s
  where s.created_at > now() - interval '24 hours'
    and (s.status = 'sent'
      -- A send left pending (a crash before its outcome was written) stops holding the caps
      -- after 15 minutes.
      or (s.status = 'pending' and s.created_at > now() - interval '15 minutes'));

  if p_kind = 'reminder' and exists (
    select 1 from public.invoice_sends s
    where s.organisation_id = p_organisation_id and s.invoice_id = p_invoice_id
      and s.kind = 'reminder' and s.status in ('pending', 'sent')
      and s.created_at > now() - interval '24 hours'
  ) then
    v_refused := 'invoice';
  elsif v_platform + v_recipients > p_platform_cap then
    v_refused := 'platform';
  elsif v_company + v_recipients > p_company_cap then
    v_refused := 'company';
  elsif v_client + v_recipients > p_client_cap then
    v_refused := 'client';
  end if;
  v_status := case when v_refused is null then 'pending' else 'refused_cap' end;

  insert into public.invoice_sends (
    organisation_id, invoice_id, client_id, kind, contact_ids, cc_invoice_email, recipients,
    status, refused_by, sent_by
  )
  values (
    p_organisation_id, p_invoice_id, v_inv.client_id, p_kind, p_contact_ids, p_cc_invoice_email,
    v_recipients, v_status, v_refused, p_actor
  )
  returning id into v_id;

  if v_refused is not null then
    insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
    values (
      p_organisation_id, p_actor, 'invoice.send_refused', 'invoices', p_invoice_id, null,
      jsonb_build_object(
        'send_id', v_id, 'kind', p_kind, 'refused_by', v_refused,
        'contact_ids', to_jsonb(p_contact_ids), 'cc_invoice_email', p_cc_invoice_email
      )
    );
  end if;
  return jsonb_build_object('send_id', v_id, 'status', v_status, 'refused_by', v_refused);
end;
$$;

revoke all on function private.claim_billing_email(uuid, uuid, text, uuid[], boolean, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function private.claim_billing_email(uuid, uuid, text, uuid[], boolean, uuid, integer, integer, integer)
  to service_role;

create function public.claim_billing_email(
  p_organisation_id uuid,
  p_invoice_id uuid,
  p_kind text,
  p_contact_ids uuid[],
  p_cc_invoice_email boolean,
  p_actor uuid,
  p_company_cap integer,
  p_client_cap integer,
  p_platform_cap integer
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.claim_billing_email(
    p_organisation_id, p_invoice_id, p_kind, p_contact_ids, p_cc_invoice_email, p_actor,
    p_company_cap, p_client_cap, p_platform_cap
  )
$$;

revoke all on function public.claim_billing_email(uuid, uuid, text, uuid[], boolean, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_billing_email(uuid, uuid, text, uuid[], boolean, uuid, integer, integer, integer)
  to service_role;

-- Writes a pending send's outcome, once: sent (with Resend's message id), failed (with the error
-- name, never its message) or not_configured. Audited (invoice.sent / invoice.send_failed:
-- contact ids, never addresses). Secret key only.
create function private.finish_invoice_send(
  p_organisation_id uuid,
  p_send_id uuid,
  p_status text,
  p_message_id text,
  p_error_name text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_send public.invoice_sends%rowtype;
begin
  perform private.invoice_send_server_only();
  if p_status is null or p_status not in ('sent', 'failed', 'not_configured') then
    raise exception 'A send finishes as sent, failed or not configured.' using errcode = '22023';
  end if;
  select s.* into v_send
  from public.invoice_sends s
  where s.organisation_id = p_organisation_id and s.id = p_send_id
  for update;
  if v_send.id is null then
    raise exception 'That send wasn''t found.' using errcode = 'P0002';
  end if;
  if v_send.status <> 'pending' then
    raise exception 'This send is already finished.' using errcode = 'MLINN';
  end if;
  update public.invoice_sends s
  set status = p_status,
      resend_message_id = case when p_status = 'sent' then p_message_id end,
      error_name = case when p_status = 'failed' then coalesce(p_error_name, 'unknown') end
  where s.organisation_id = p_organisation_id and s.id = p_send_id;
  insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, before, after)
  values (
    p_organisation_id, v_send.sent_by,
    case p_status when 'sent' then 'invoice.sent' when 'failed' then 'invoice.send_failed'
      else 'invoice.send_not_configured' end,
    'invoices', v_send.invoice_id, null,
    jsonb_build_object(
      'send_id', v_send.id, 'kind', v_send.kind, 'contact_ids', to_jsonb(v_send.contact_ids),
      'cc_invoice_email', v_send.cc_invoice_email, 'status', p_status
    )
  );
end;
$$;

revoke all on function private.finish_invoice_send(uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function private.finish_invoice_send(uuid, uuid, text, text, text) to service_role;

create function public.finish_invoice_send(
  p_organisation_id uuid,
  p_send_id uuid,
  p_status text,
  p_message_id text,
  p_error_name text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.finish_invoice_send(p_organisation_id, p_send_id, p_status, p_message_id, p_error_name)
$$;

revoke all on function public.finish_invoice_send(uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.finish_invoice_send(uuid, uuid, text, text, text) to service_role;
