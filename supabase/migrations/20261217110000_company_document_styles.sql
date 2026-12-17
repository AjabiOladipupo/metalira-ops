-- Slice PDF.1: a customer company's PDF style and colours (owner, 17 Dec 2026; docs/PDF_STYLES.md;
-- CLAUDE.md rules 2, 4 and 5). Every function here is new; no migration in production is edited.
--
-- 1. public.company_document_styles: insert-only versions of the company's choice: one of three
--    styles (classic, bold, minimal) and three #RRGGBB colours (main, accent, soft), who set it and
--    when. The latest row is in force; a company with no row uses Classic with #0A0A0A, #6D4CFF
--    and #F4F4F5 (src/lib/pdf-theme.ts DEFAULT_DOCUMENT_STYLE). A PDF made later for an earlier
--    document (a first make that failed, a cancelled receipt's copy) takes the version in force at
--    that document's own moment (posting, issue, release), so it looks as it would have then;
--    stored PDFs are never made again (rule 5).
--    Insert-only (MLDS7), truncate guard (9.0), audited, RLS (every member of the company reads it:
--    it is how their documents look, nothing personal), CR.4 areas Settings and the parts that make
--    PDFs (a read-only entry: only the definer writes), 9.2's deletion bypass on the guard.
-- 2. private.document_colour_problem: the readability checks of src/lib/pdf-theme.ts, repeated so
--    no path stores a colour the PDFs can't print readably: Main and Accent reach 4.5:1 with white
--    or near-black text (#0A0A0A); Accent reaches 3:1 as text on white (the large total); body text
--    (#0A0A0A) reaches 4.5:1 on Soft.
-- 3. set_company_document_style(org, style, main, accent, soft): owners and super admins only
--    (MLDS1), never through Lira (MLDS0), the Settings area (MLAR1); a known style (MLDS2), #RRGGBB
--    colours (MLDS3) that read (MLDS4 Main, MLDS5 Accent, MLDS6 Soft). The same choice as the one
--    in force adds no row ("unchanged"). Reset to Metalira defaults is the same call with the
--    defaults.
--
-- Refusals: MLDS0 through Lira; MLDS1 not an owner or super admin; MLDS2 an unknown style; MLDS3 a
-- colour that isn't #RRGGBB; MLDS4 Main unreadable; MLDS5 Accent unreadable or too light on white;
-- MLDS6 Soft too dark for text; MLDS7 a version is kept as it was set; MLAR1 a part of the app the
-- role hides.

-- ---------------------------------------------------------------------------------------------
-- 1. company_document_styles
-- ---------------------------------------------------------------------------------------------

create table public.company_document_styles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id),
  style text not null
    constraint company_document_styles_style_value check (style in ('classic', 'bold', 'minimal')),
  main_colour text not null
    constraint company_document_styles_main_hex check (main_colour ~ '^#[0-9A-F]{6}$'),
  accent_colour text not null
    constraint company_document_styles_accent_hex check (accent_colour ~ '^#[0-9A-F]{6}$'),
  soft_colour text not null
    constraint company_document_styles_soft_hex check (soft_colour ~ '^#[0-9A-F]{6}$'),
  set_by uuid not null,
  -- clock_timestamp(), not now(): exact against a document posted in the same instant (review L2).
  set_at timestamptz not null default clock_timestamp(),
  constraint company_document_styles_organisation_id_id_key unique (organisation_id, id)
);

create index company_document_styles_in_force_idx
  on public.company_document_styles (organisation_id, set_at desc, id desc);

comment on table public.company_document_styles is
  'A customer company''s PDF style and three colours (slice PDF.1, owner 17 Dec 2026): insert-only versions, the latest in force. A company with no row prints Classic with #0A0A0A, #6D4CFF and #F4F4F5. Written only by set_company_document_style (owners and super admins). A document''s PDF takes the version in force at the document''s own moment (posting, issue, release); stored PDFs are never made again.';

create function private.company_document_styles_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A PDF style is kept as it was set. Set a new one instead.' using errcode = 'MLDS7';
end;
$$;

revoke all on function private.company_document_styles_guard() from public, anon, authenticated;

-- 9.2's deletion bypass, written by hand: the guard stands aside only for the deleting company's
-- own rows inside delete_company_data's transaction.
create trigger company_document_styles_guard before update or delete
  on public.company_document_styles
  for each row
  when (not private.deleting_company_row(old.organisation_id))
  execute function private.company_document_styles_guard();
create trigger company_document_styles_no_truncate before truncate
  on public.company_document_styles
  for each statement execute function private.append_only_no_truncate();
alter table public.company_document_styles enable always trigger company_document_styles_guard;
alter table public.company_document_styles enable always trigger company_document_styles_no_truncate;

create trigger company_document_styles_audit after insert on public.company_document_styles
  for each row execute function private.audit_row_change();

alter table public.company_document_styles enable row level security;

revoke all on table public.company_document_styles from anon, authenticated, service_role;
revoke truncate on table public.company_document_styles from public;
-- Members read the choice and when it was set, never who set it (review nit): set_by stays for the
-- audit and the secret key.
grant select (id, organisation_id, style, main_colour, accent_colour, soft_colour, set_at)
  on table public.company_document_styles to authenticated;
grant select on table public.company_document_styles to service_role;

-- Every member of the company: the choice is how their documents look, nothing personal.
create policy company_document_styles_select on public.company_document_styles
  for select to authenticated
  using (organisation_id in (select private.user_org_ids()));

-- Areas (CR.4). A read-only entry: written only through the definer, which checks the Settings
-- area. Read by a role that shows Settings or any part that makes the company's PDFs (Clients for
-- the service report, Invoices and Collections for invoices, credit notes and receipts, Payroll for
-- payslips), so a custom role making one of them still gets the company's look.
insert into private.area_tables (table_name, read_areas, write_areas, own_column, own_write, split)
values ('company_document_styles', '{settings,clients,invoices,collections,payroll}', null, null,
        false, null);

create policy company_document_styles_area on public.company_document_styles as restrictive
  for select to authenticated
  using (organisation_id not in (select private.hidden_all_area_org_ids(
    array['settings', 'clients', 'invoices', 'collections', 'payroll'])));

-- ---------------------------------------------------------------------------------------------
-- 2. The readability checks (twin of src/lib/pdf-theme.ts)
-- ---------------------------------------------------------------------------------------------

-- WCAG 2.x relative luminance of a #RRGGBB colour.
create function private.colour_luminance(p_hex text)
returns double precision
language sql
immutable
strict
set search_path = ''
as $$
  select 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
  from (
    select
      case when x.r <= 0.04045 then x.r / 12.92 else power((x.r + 0.055) / 1.055, 2.4) end as r,
      case when x.g <= 0.04045 then x.g / 12.92 else power((x.g + 0.055) / 1.055, 2.4) end as g,
      case when x.b <= 0.04045 then x.b / 12.92 else power((x.b + 0.055) / 1.055, 2.4) end as b
    from (
      select
        ('x' || substr(p_hex, 2, 2))::bit(8)::int / 255.0::double precision as r,
        ('x' || substr(p_hex, 4, 2))::bit(8)::int / 255.0::double precision as g,
        ('x' || substr(p_hex, 6, 2))::bit(8)::int / 255.0::double precision as b
    ) x
  ) c
$$;

revoke all on function private.colour_luminance(text) from public, anon;

create function private.colour_contrast(p_a text, p_b text)
returns double precision
language sql
immutable
strict
set search_path = ''
as $$
  select (greatest(a, b) + 0.05) / (least(a, b) + 0.05)
  from (select private.colour_luminance(p_a) as a, private.colour_luminance(p_b) as b) l
$$;

revoke all on function private.colour_contrast(text, text) from public, anon;

-- The refusal code for one colour, or null when it reads. `p_colour` is main, accent or soft.
create function private.document_colour_problem(p_colour text, p_hex text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text double precision;
begin
  if p_hex is null or p_hex !~ '^#[0-9A-Fa-f]{6}$' then
    return 'MLDS3';
  end if;
  if p_colour = 'soft' then
    return case when private.colour_contrast('#0A0A0A', upper(p_hex)) >= 4.5 then null
                else 'MLDS6' end;
  end if;
  v_text := greatest(private.colour_contrast('#FFFFFF', upper(p_hex)),
                     private.colour_contrast('#0A0A0A', upper(p_hex)));
  if p_colour = 'main' then
    return case when v_text >= 4.5 then null else 'MLDS4' end;
  end if;
  if v_text < 4.5 or private.colour_contrast(upper(p_hex), '#FFFFFF') < 3 then
    return 'MLDS5';
  end if;
  return null;
end;
$$;

revoke all on function private.document_colour_problem(text, text) from public, anon;

-- ---------------------------------------------------------------------------------------------
-- 3. set_company_document_style
-- ---------------------------------------------------------------------------------------------

create function private.set_company_document_style(
  p_organisation_id uuid,
  p_style text,
  p_main text,
  p_accent text,
  p_soft text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_code text;
  v_row public.company_document_styles%rowtype;
  v_main text;
  v_accent text;
  v_soft text;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'The PDF style is set on screen, not through Lira.' using errcode = 'MLDS0';
  end if;
  if v_uid is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'super_admin']) then
    raise exception 'Only an owner or a super admin can change how the company''s PDFs look.'
      using errcode = 'MLDS1';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_style is null or p_style not in ('classic', 'bold', 'minimal') then
    raise exception 'Choose Classic, Bold header or Modern minimal.' using errcode = 'MLDS2';
  end if;
  v_code := coalesce(private.document_colour_problem('main', p_main),
                     private.document_colour_problem('accent', p_accent),
                     private.document_colour_problem('soft', p_soft));
  if v_code = 'MLDS3' then
    raise exception 'Use colours like #6D4CFF.' using errcode = 'MLDS3';
  elsif v_code = 'MLDS4' then
    raise exception 'Neither white nor black text reads well on the Main colour.'
      using errcode = 'MLDS4';
  elsif v_code = 'MLDS5' then
    raise exception 'The Accent colour doesn''t read well for the total.' using errcode = 'MLDS5';
  elsif v_code = 'MLDS6' then
    raise exception 'The Soft colour is too dark for text on it.' using errcode = 'MLDS6';
  end if;
  v_main := upper(p_main);
  v_accent := upper(p_accent);
  v_soft := upper(p_soft);

  perform pg_advisory_xact_lock(
    hashtextextended('company_document_styles:' || p_organisation_id::text, 0));
  select d.* into v_row
  from public.company_document_styles d
  where d.organisation_id = p_organisation_id
  order by d.set_at desc, d.id desc
  limit 1;
  if v_row.id is not null and v_row.style = p_style and v_row.main_colour = v_main
    and v_row.accent_colour = v_accent and v_row.soft_colour = v_soft then
    return jsonb_build_object('id', v_row.id, 'set_at', v_row.set_at, 'unchanged', true);
  end if;
  insert into public.company_document_styles
    (organisation_id, style, main_colour, accent_colour, soft_colour, set_by, set_at)
  values (p_organisation_id, p_style, v_main, v_accent, v_soft, v_uid, clock_timestamp())
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'set_at', v_row.set_at, 'unchanged', false);
end;
$$;

revoke all on function private.set_company_document_style(uuid, text, text, text, text)
  from public, anon;
grant execute on function private.set_company_document_style(uuid, text, text, text, text)
  to authenticated;

create function public.set_company_document_style(
  p_organisation_id uuid,
  p_style text,
  p_main text,
  p_accent text,
  p_soft text
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_company_document_style(p_organisation_id, p_style, p_main, p_accent, p_soft)
$$;

revoke all on function public.set_company_document_style(uuid, text, text, text, text)
  from public, anon;
grant execute on function public.set_company_document_style(uuid, text, text, text, text)
  to authenticated;
