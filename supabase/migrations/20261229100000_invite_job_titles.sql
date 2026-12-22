-- Slice 12.2 (docs/PHASE_12.md): any job title on onboarding invites (People > Onboard).
--
-- 1. onboarding_invites.role takes one more frontline value, `staff` (a text check, not an enum):
--    a phone app invite whose job title the inviter typed. `guard` and `cleaner` stay valid, so
--    invites already sent keep working and nothing is backfilled; the screens stop offering them.
-- 2. onboarding_invites.job_title: the typed title, on `staff` invites and on no other. It reaches
--    a new person in an email from our domain, so private.invite_job_title_ok adds to a person's
--    own job title rules: 60 characters, a short list of Latin letters (look-alike and invisible
--    characters refused), nothing that reads as a web address, no BVN, NIN, PIN, OTP or password, at
--    most 4 digits. src/lib/invite-job-title.ts
--    is the same rule; fixtures/people/invite-job-titles.json is run against both.
-- 3. The title is fixed once sent (the invite guard, every role), and approval puts it on the
--    employee record. It is text only: no function reads it to decide a role or a permission.
--    private.onboarding_is_manager_role is unchanged, so `staff` is a phone app role that HR may
--    invite, and manager roles stay the owner's.
--
-- Restated from the latest version, with only the lines above changed:
--   private.create_self_onboarding_invite, private.resend_self_onboarding_invite
--     (20261204180200_super_admin.sql) and their public wrappers (20261122300000)
--   private.self_onboarding_lookup (20261213120000) and its public wrapper (20261122300000)
--   private.onboarding_invites_guard (20261213090000)
-- private.approve_self_onboarding (20261204180200) has one expression replaced in place.
-- `onboarding.*` audit rows stay ids and the role only: the title is on the invite, which never
-- changes and is never deleted.
-- No new refusal code: a refused title is 22023, a change of title MLSO8.

-- ---------------------------------------------------------------------------
-- 1. The title's text rules
-- ---------------------------------------------------------------------------

-- As it is kept: NFKC (full-width letters and dots become plain ones), plain quotes and dashes,
-- every run of spaces one space, trimmed. Nothing left is null.
create function private.invite_job_title_clean(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(
    translate(normalize(p_text, NFKC),
      U&'\2018\2019\02BC\2010\2011\2012\2013\2014', '''''''-----'),
    '[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+', ' ', 'g'), ' '), '')
$$;

revoke all on function private.invite_job_title_clean(text) from public, anon, authenticated;

create function private.invite_job_title_ok(p_title text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_title is null or (
    char_length(p_title) between 1 and 60
    and p_title is not distinct from private.invite_job_title_clean(p_title)
    -- Only the letters titles and names need: basic Latin and Latin-1, Yoruba, Igbo and Hausa ones,
    -- the French ligature; never a look-alike such as dotless i. Loose marks, digits, plain marks.
    and p_title ~ '^[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE5\u0300\u0301\u0304\u03230-9 &/,''().-]+$'
    and p_title ~ '^[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE50-9]'
    and p_title ~ '[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE5]'
    and p_title !~ '[\u0300\u0301\u0304\u0323]{2}'
    -- A dot with no space after it reads as an address ("paypal.co", "10.0").
    and p_title !~ '\.([A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE5\u0300\u0301\u0304\u0323]{2}|[0-9])'
    -- The same split by spaces ("paypal. com", "paypal.c om", "paypal dot com").
    and p_title !~* '(\.| dot ) *(c *o *m|n *e *t|o *r *g|n *g|i *o|l *y|b *i *z|x *y *z|c *o(?!-))(?![A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE5\u0300\u0301\u0304\u03230-9])'
    -- Never a word that asks for a secret.
    and p_title !~* '(^|[^A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE5\u0300\u0301\u0304\u03230-9])(b[ .-]?v[ .-]?n|o[ .-]?t[ .-]?p|n[.-]?i[.-]?n|p[.-]?i[.-]?n|password|passcode)s?(?![A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100\u0101\u0112\u0113\u012A\u012B\u014C\u014D\u016A\u016B\u0143\u0144\u01F8\u01F9\u1E3E\u1E3F\u0152\u0153\u0178\u0181\u0253\u018A\u0257\u0198\u0199\u01B3\u01B4\u1E44\u1E45\u1E62\u1E63\u1EB8\u1EB9\u1ECA-\u1ECD\u1EE4\u1EE5\u0300\u0301\u0304\u03230-9])'
    -- The rules of workers.job_title, so an approved title always fits there.
    and p_title !~* '(://|www\.)'
    -- At most 4 digits: no phone, account or other long number.
    and p_title !~ '([0-9][^0-9]*){5}'
  )
$$;

revoke all on function private.invite_job_title_ok(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The column and the role value
-- ---------------------------------------------------------------------------

alter table public.onboarding_invites
  drop constraint onboarding_invites_role_value,
  add constraint onboarding_invites_role_value check (
    role in ('hr', 'finance', 'ops_manager', 'line_manager', 'supervisor', 'guard', 'cleaner', 'staff')
  ),
  add column job_title text
    constraint onboarding_invites_job_title_text check (private.invite_job_title_ok(job_title)),
  add constraint onboarding_invites_job_title_role check ((role = 'staff') = (job_title is not null));

comment on column public.onboarding_invites.job_title is
  'Slice 12.2: the job title typed for a phone app invite (role staff only), fixed once sent. Text only: it never decides a role or a permission.';

-- ---------------------------------------------------------------------------
-- 3. The title never changes after sending
-- ---------------------------------------------------------------------------

-- Restated from 20261213090000; the only change: job_title is one of the fixed choices.
create or replace function private.onboarding_invites_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'An onboarding invite is never deleted. Cancel it instead.' using errcode = 'MLSO8';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'sent' or new.user_id is not null or new.worker_id is not null
      or new.membership_id is not null or new.submitted_at is not null then
      raise exception 'A new onboarding invite starts unsent and empty.' using errcode = 'MLSO8';
    end if;
    new.created_at := now();
    return new;
  end if;
  -- The line manager's membership was removed: the foreign key clears the column, nothing else.
  if old.line_manager_membership_id is not null
    and new.line_manager_membership_id is null
    and (to_jsonb(new) - 'line_manager_membership_id') = (to_jsonb(old) - 'line_manager_membership_id')
    and not exists (
      select 1 from public.memberships m
      where m.organisation_id = old.organisation_id and m.id = old.line_manager_membership_id
    ) then
    return new;
  end if;
  if (new.id, new.organisation_id, new.email, new.role, new.on_payroll, new.department_id,
      new.line_manager_worker_id, new.line_manager_membership_id, new.created_by, new.created_at,
      new.job_title)
    is distinct from
     (old.id, old.organisation_id, old.email, old.role, old.on_payroll, old.department_id,
      old.line_manager_worker_id, old.line_manager_membership_id, old.created_by, old.created_at,
      old.job_title) then
    raise exception 'The role and choices of an invite never change. Cancel it and send a new one.'
      using errcode = 'MLSO8';
  end if;
  if old.status in ('approved', 'cancelled') then
    raise exception 'This invite is closed.' using errcode = 'MLSO8';
  end if;
  if not (
    (old.status = new.status and old.status in ('sent', 'opened', 'submitted'))
    or (old.status in ('sent', 'opened') and new.status in ('sent', 'opened', 'submitted', 'cancelled'))
    or (old.status = 'submitted' and new.status in ('approved', 'cancelled'))
  ) then
    raise exception 'That isn''t a step this invite can take.' using errcode = 'MLSO8';
  end if;
  return new;
end;
$$;

revoke all on function private.onboarding_invites_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Create (the old signature goes: an overload would leave a call without a title ambiguous)
-- ---------------------------------------------------------------------------

drop function public.create_self_onboarding_invite(uuid, text, text, boolean, uuid, uuid, uuid);
drop function private.create_self_onboarding_invite(uuid, text, text, boolean, uuid, uuid, uuid);

-- Restated from 20261204180200; changed: `staff` with its title, and two sentences.
CREATE FUNCTION private.create_self_onboarding_invite(p_organisation_id uuid, p_email text, p_role text, p_on_payroll boolean, p_department_id uuid, p_line_manager_worker_id uuid, p_line_manager_membership_id uuid, p_job_title text)
 RETURNS TABLE(invite_id uuid, token text, invite_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.onboarding_assert_staff(p_organisation_id);
  v_email text := lower(btrim(p_email));
  v_token text;
  v_id uuid;
  v_expires timestamptz;
  v_title text := private.invite_job_title_clean(p_job_title);
begin
  if p_role is null or p_role not in (
    'hr', 'finance', 'ops_manager', 'line_manager', 'supervisor', 'guard', 'cleaner',
    'staff'
  ) then
    raise exception 'Choose a manager role, crew supervisor, or a job title for the phone app.'
      using errcode = '22023';
  end if;
  -- Security review H1: manager roles are the owner's to grant (HR and finance are owner-only
  -- roles since 20261119110100, and HR can't make managers today). HR onboards worker roles only.
  if private.onboarding_is_manager_role(p_role)
    and not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only the owner can invite managers. HR invites phone app staff and crew supervisors.'
      using errcode = '42501';
  end if;
  -- Slice 12.2: a phone app invite carries the title the inviter typed; no other role takes one, so
  -- a title is never read as a role, nor a role hidden behind a title.
  if p_role = 'staff' then
    if v_title is null then
      raise exception 'Enter their job title.' using errcode = '22023';
    end if;
    if not private.invite_job_title_ok(v_title) then
      raise exception 'Use a plain job title of 1 to 60 characters, with no web address or long number.'
        using errcode = '22023';
    end if;
  elsif v_title is not null then
    raise exception 'This role sets the job title. Leave the job title out.' using errcode = '22023';
  end if;
  if v_email is null or char_length(v_email) not between 3 and 320
    or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if p_line_manager_worker_id is not null and p_line_manager_membership_id is not null then
    raise exception 'Choose one line manager.' using errcode = '22023';
  end if;
  if p_department_id is not null and not exists (
    select 1 from public.departments d
    where d.organisation_id = p_organisation_id and d.id = p_department_id
  ) then
    raise exception 'That department wasn''t found.' using errcode = 'P0002';
  end if;
  if p_line_manager_worker_id is not null and not exists (
    select 1 from public.workers w
    where w.organisation_id = p_organisation_id and w.id = p_line_manager_worker_id
      and w.status = 'active'
  ) then
    raise exception 'That line manager wasn''t found.' using errcode = 'P0002';
  end if;
  if p_line_manager_membership_id is not null and not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.id = p_line_manager_membership_id
      and m.packs && private.manager_packs()
  ) then
    raise exception 'That line manager wasn''t found.' using errcode = 'P0002';
  end if;

  perform private.onboarding_assert_address(p_organisation_id, v_email);

  -- One company's sends queue here, so the daily count holds.
  perform pg_advisory_xact_lock(hashtextextended('onboarding_invites:' || p_organisation_id::text, 0));
  if (
    select count(*) from public.onboarding_invites i
    where i.organisation_id = p_organisation_id and i.sent_at > now() - interval '24 hours'
  ) >= 50 then
    raise exception 'Your company has sent 50 onboarding invites in 24 hours. Try again tomorrow.'
      using errcode = 'MLSO9';
  end if;
  if exists (
    select 1 from public.onboarding_invites i
    where i.organisation_id = p_organisation_id and i.email = v_email
      and i.status in ('sent', 'opened', 'submitted')
  ) then
    raise exception 'An invite for this address is already open. Resend or cancel it.'
      using errcode = 'MLSO2';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.onboarding_invites (
    organisation_id, email, role, on_payroll, department_id, line_manager_worker_id,
    line_manager_membership_id, token_hash, created_by, job_title
  )
  values (
    p_organisation_id, v_email, p_role,
    coalesce(p_on_payroll, false) or not private.onboarding_is_manager_role(p_role),
    p_department_id, p_line_manager_worker_id, p_line_manager_membership_id,
    encode(extensions.digest(v_token, 'sha256'), 'hex'), v_uid, v_title
  )
  returning id, expires_at into v_id, v_expires;

  perform private.onboarding_audit(
    p_organisation_id, v_uid, 'onboarding.invited', v_id, jsonb_build_object('role', p_role)
  );
  return query select v_id, v_token, v_expires;
end;
$function$;

revoke all on function private.create_self_onboarding_invite(uuid, text, text, boolean, uuid, uuid, uuid, text)
  from public, anon;
grant execute on function private.create_self_onboarding_invite(uuid, text, text, boolean, uuid, uuid, uuid, text)
  to authenticated;

create function public.create_self_onboarding_invite(
  p_organisation_id uuid,
  p_email text,
  p_role text,
  p_on_payroll boolean default false,
  p_department_id uuid default null,
  p_line_manager_worker_id uuid default null,
  p_line_manager_membership_id uuid default null,
  p_job_title text default null
)
returns table (invite_id uuid, token text, invite_expires_at timestamptz)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.create_self_onboarding_invite(
    p_organisation_id, p_email, p_role, p_on_payroll, p_department_id, p_line_manager_worker_id,
    p_line_manager_membership_id, p_job_title
  )
$$;

revoke all on function public.create_self_onboarding_invite(uuid, text, text, boolean, uuid, uuid, uuid, text)
  from public, anon;
grant execute on function public.create_self_onboarding_invite(uuid, text, text, boolean, uuid, uuid, uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Resend: also returns the invite's title, for the email
-- ---------------------------------------------------------------------------

drop function public.resend_self_onboarding_invite(uuid, uuid);
drop function private.resend_self_onboarding_invite(uuid, uuid);

-- Restated from 20261204180200; changed: the title is returned.
CREATE FUNCTION private.resend_self_onboarding_invite(p_organisation_id uuid, p_invite_id uuid)
 RETURNS TABLE(token text, invite_email text, invite_role text, invite_expires_at timestamp with time zone, invite_job_title text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.onboarding_assert_staff(p_organisation_id);
  inv public.onboarding_invites%rowtype;
  v_token text;
  v_expires timestamptz;
begin
  select * into inv
  from public.onboarding_invites i
  where i.organisation_id = p_organisation_id and i.id = p_invite_id
  for update;
  if not found then
    raise exception 'That invite wasn''t found.' using errcode = 'P0002';
  end if;
  if inv.status not in ('sent', 'opened') then
    raise exception 'Only an invite nobody has sent details for can be sent again.' using errcode = 'MLSO6';
  end if;
  if private.onboarding_is_manager_role(inv.role)
    and not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only the owner can send a manager invite.' using errcode = '42501';
  end if;
  perform private.onboarding_assert_address(p_organisation_id, inv.email);

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update public.onboarding_invites i
  set token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'),
      status = 'sent',
      sent_at = now(),
      opened_at = null,
      expires_at = now() + interval '7 days'
  where i.id = inv.id
  returning i.expires_at into v_expires;

  perform private.onboarding_audit(
    p_organisation_id, v_uid, 'onboarding.resent', inv.id, jsonb_build_object('role', inv.role)
  );
  return query select v_token, inv.email, inv.role, v_expires, inv.job_title;
end;
$function$;

revoke all on function private.resend_self_onboarding_invite(uuid, uuid) from public, anon;
grant execute on function private.resend_self_onboarding_invite(uuid, uuid) to authenticated;

create function public.resend_self_onboarding_invite(p_organisation_id uuid, p_invite_id uuid)
returns table (
  token text, invite_email text, invite_role text, invite_expires_at timestamptz,
  invite_job_title text
)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.resend_self_onboarding_invite(p_organisation_id, p_invite_id)
$$;

revoke all on function public.resend_self_onboarding_invite(uuid, uuid) from public, anon;
grant execute on function public.resend_self_onboarding_invite(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The join page's lookup: also returns the title (server's secret key only, as before)
-- ---------------------------------------------------------------------------

drop function public.self_onboarding_lookup(text, boolean);
drop function private.self_onboarding_lookup(text, boolean);

-- Restated from 20261213120000; changed: the title is returned.
create function private.self_onboarding_lookup(p_token text, p_mark_opened boolean)
returns table (
  invite_id uuid,
  organisation_id uuid,
  organisation_name text,
  email text,
  role text,
  on_payroll boolean,
  state text,
  user_id uuid,
  expires_at timestamptz,
  job_title text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  inv public.onboarding_invites%rowtype;
  v_state text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select * into inv
  from public.onboarding_invites i
  where i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if not found then
    return;
  end if;
  -- AP.3 review H1: a banned company's link reads as not valid.
  if private.company_banned(inv.organisation_id) then
    return;
  end if;
  v_state := case
    when inv.status in ('sent', 'opened') and inv.expires_at <= now() then 'expired'
    when inv.status in ('sent', 'opened') then 'pending'
    else inv.status
  end;
  if v_state = 'pending' and inv.status = 'sent' and coalesce(p_mark_opened, false) then
    update public.onboarding_invites i
    set status = 'opened', opened_at = now()
    where i.id = inv.id and i.status = 'sent';
  end if;
  return query
  select inv.id, inv.organisation_id, o.name, inv.email, inv.role, inv.on_payroll, v_state,
    inv.user_id, inv.expires_at, inv.job_title
  from public.organisations o
  where o.id = inv.organisation_id;
end;
$$;

revoke all on function private.self_onboarding_lookup(text, boolean) from public, anon, authenticated;
grant execute on function private.self_onboarding_lookup(text, boolean) to service_role;

create function public.self_onboarding_lookup(p_token text, p_mark_opened boolean default false)
returns table (
  invite_id uuid,
  organisation_id uuid,
  organisation_name text,
  email text,
  role text,
  on_payroll boolean,
  state text,
  user_id uuid,
  expires_at timestamptz,
  job_title text
)
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.self_onboarding_lookup(p_token, p_mark_opened)
$$;

revoke all on function public.self_onboarding_lookup(text, boolean) from public, anon, authenticated;
grant execute on function public.self_onboarding_lookup(text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Approval: the employee gets the invite's title
-- ---------------------------------------------------------------------------

-- The one-argument version goes, so a caller that forgets the typed title fails loudly.
drop function private.onboarding_job_title(text);

create function private.onboarding_job_title(p_role text, p_job_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_role
    when 'staff' then p_job_title
    when 'supervisor' then 'Supervisor'
    when 'guard' then 'Guard'
    when 'cleaner' then 'Cleaner'
    when 'hr' then 'HR'
    when 'finance' then 'Finance'
    when 'ops_manager' then 'Operations manager'
    when 'line_manager' then 'Line manager'
  end
$$;

revoke all on function private.onboarding_job_title(text, text) from public, anon, authenticated;

-- One expression of private.approve_self_onboarding changes; the rest of the body stays as it is
-- in the database. Refuses to run if that expression isn't there exactly once.
do $do$
declare
  v_def text := pg_get_functiondef(
    'private.approve_self_onboarding(uuid, uuid, jsonb, jsonb, bytea, uuid, bytea)'::regprocedure);
  v_old constant text := 'private.onboarding_job_title(inv.role)';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'approve_self_onboarding isn''t the version slice 12.2 expects';
  end if;
  execute replace(v_def, v_old, 'private.onboarding_job_title(inv.role, inv.job_title)');
end;
$do$;
