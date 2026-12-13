-- Slice BK.1: the payroll bank file works out a missing bank code from the bank name
-- (owner, 13 Dec 2026, option B: "Build, review, and merge when CI passes").
--
-- Production refused "Make the bank file" for 12 workers whose details hold bank_name 'GTBank'
-- and an account number but no bank_code (loaded with the bank's name typed, not picked). Now:
--
-- * When the bank details in force hold a bank name but no code, the bank file (and a
--   supplementary file) uses the code that name means, ONLY when it names exactly one bank in
--   src/lib/banks.ts (`bankCodeFromName`; the SQL twin below is generated from that list and a
--   unit test keeps them equal). A name naming no bank or several still refuses (MLBF3), as before.
-- * Nothing stored about the worker changes: not the account number, not workers.bank_code, not a
--   bank-detail change. So no second approver is needed (rule 10 is about changing details).
-- * The code is worked out in the database from the stored name, inside the plan rows. The items
--   the server sends must equal the plan (MLBF4 / MLAR3), so a caller can't supply a code of its
--   own: a code is used only when the stored code is null and the stored name maps to it.
-- * Each item records `bank_code_from_name`, the Pay step and the preview mark such rows "code
--   from bank name" so a person checks them, and the audit row counts them.
--
-- Return types of the plan reads gain one last column (`bank_code_from_name`), so they are
-- dropped and created again with the same grants. make_payout_batch and make_payout_supplement
-- are patched in place (each patched line asserted to occur exactly once). No DELETE trigger is
-- added (9.2's deletion bypass is unaffected).

-- ---------------------------------------------------------------------------------------------
-- 1. The name key and the code a name means (twins of bankNameKey and bankCodeFromName)
-- ---------------------------------------------------------------------------------------------

-- NFKD, ASCII letters lower-cased (translate, not lower(): the same whatever the collation), only
-- a-z and 0-9 kept, then up to four trailing noise words dropped while 2 or more characters stay.
create function private.bank_name_key(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text;
  c_noise constant text := '(plc|limited|ltd|nigeria|nig|bank|mfb|microfinancebank|microfinance)$';
begin
  if p_name is null then
    return null;
  end if;
  v := regexp_replace(
    translate(normalize(p_name, NFKD), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'),
    '[^a-z0-9]+', '', 'g'
  );
  for i in 1..4 loop
    exit when v !~ c_noise or char_length(regexp_replace(v, c_noise, '')) < 2;
    v := regexp_replace(v, c_noise, '');
  end loop;
  return nullif(v, '');
end;
$$;

revoke all on function private.bank_name_key(text) from public, anon, authenticated;

-- The bank code a stored bank name means when it names exactly one bank; null otherwise. The list
-- is generated from BANK_NAME_KEYS in src/lib/banks.ts (one row per key and bank; a key two banks
-- share appears twice and gives null). Change it only together with that list.
create function private.bank_code_from_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when count(distinct k.code) = 1 then min(k.code) end
  from (
    values
      ('9mobilepsb', '120001'),
      ('9paymentservice', '120001'),
      ('9psb', '120001'),
      ('9psb9paymentservice', '120001'),
      ('access', '044'),
      ('accion', '090134'),
      ('airtelsmartcash', '080002'),
      ('alat', '035'),
      ('alatbywema', '035'),
      ('baobab', '090136'),
      ('carbon', '940'),
      ('citi', '023'),
      ('coronation', '946'),
      ('coronationmerchant', '946'),
      ('diamond', '044'),
      ('eco', '050'),
      ('fairmoney', '51318'),
      ('fbn', '011'),
      ('fcmb', '214'),
      ('fidelity', '070'),
      ('first', '011'),
      ('firstbankof', '011'),
      ('firstcitymonument', '214'),
      ('firstcitymonumentbankfcmb', '214'),
      ('fsdh', '400001'),
      ('fsdhmerchant', '400001'),
      ('globus', '103'),
      ('greenwich', '060004'),
      ('greenwichmerchant', '060004'),
      ('gt', '058'),
      ('gtb', '058'),
      ('gtbankguarantytrust', '058'),
      ('gtco', '058'),
      ('guarantytrust', '058'),
      ('hope', '120002'),
      ('hopepsb', '120002'),
      ('ibtc', '221'),
      ('jaiz', '301'),
      ('keystone', '082'),
      ('kuda', '50211'),
      ('lapo', '090177'),
      ('lotus', '303'),
      ('mint', '51406'),
      ('momo', '120003'),
      ('momopsb', '120003'),
      ('moniepoint', '50515'),
      ('mtnmomo', '120003'),
      ('nova', '637'),
      ('novamerchant', '637'),
      ('npf', '947'),
      ('opay', '999992'),
      ('opaydigital', '999992'),
      ('optimus', '00107'),
      ('paga', '100002'),
      ('palmpay', '100033'),
      ('parallex', '907'),
      ('paycom', '999992'),
      ('paylater', '940'),
      ('polaris', '076'),
      ('premiumtrust', '105'),
      ('providus', '101'),
      ('rand', '502'),
      ('randmerchant', '502'),
      ('renmoney', '090198'),
      ('rmb', '502'),
      ('rubies', '125'),
      ('safehaven', '090286'),
      ('signature', '000034'),
      ('skye', '076'),
      ('smartcash', '080002'),
      ('smartcashpsb', '080002'),
      ('sparkle', '51310'),
      ('stanbic', '221'),
      ('stanbicibtc', '221'),
      ('stanchart', '068'),
      ('standardchartered', '068'),
      ('sterling', '232'),
      ('suntrust', '100'),
      ('taj', '302'),
      ('teamapt', '50515'),
      ('titan', '102'),
      ('titantrust', '102'),
      ('uba', '033'),
      ('union', '032'),
      ('unionbankof', '032'),
      ('unitedbankforafrica', '033'),
      ('unitedbankforafricauba', '033'),
      ('unity', '215'),
      ('vbank', '566'),
      ('vfd', '566'),
      ('wema', '035'),
      ('zenith', '057')
  ) as k(key, code)
  where k.key = private.bank_name_key(p_name)
$$;

revoke all on function private.bank_code_from_name(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Items record whether their code came from the bank name
-- ---------------------------------------------------------------------------------------------

alter table public.payout_items
  add column bank_code_from_name boolean not null default false,
  add constraint payout_items_bank_code_from_name_code
    check (not bank_code_from_name or bank_code is not null);

comment on column public.payout_items.bank_code_from_name is
  'BK.1: the details in force had a bank name but no code; the code is the one that name means (exactly one bank). Nothing stored about the worker changed.';

alter table public.payout_supplement_items
  add column bank_code_from_name boolean not null default false,
  add constraint payout_supplement_items_bank_code_from_name_code
    check (not bank_code_from_name or bank_code is not null);

comment on column public.payout_supplement_items.bank_code_from_name is
  'BK.1: as payout_items.bank_code_from_name.';

-- ---------------------------------------------------------------------------------------------
-- 3. The bank file's plan rows (5.4's, unchanged but the code and its flag)
-- ---------------------------------------------------------------------------------------------

drop function public.payout_plan(uuid, uuid, boolean);
drop function private.payout_plan(uuid, uuid, boolean);
drop function private.payout_plan_rows(uuid, uuid);

-- Each payslip of the run with the bank details in force now. No role check: definers call it.
-- BK.1: bank_code is the stored code, else the code the stored bank name means (exactly one bank),
-- with bank_code_from_name true in that case only.
create function private.payout_plan_rows(p_organisation_id uuid, p_run_id uuid)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  net_kobo bigint,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  in_hold boolean,
  acknowledged_code text,
  bank_code_from_name boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.id, s.worker_id, btrim(w.first_name || ' ' || w.last_name), w.staff_id, s.net_kobo,
    d.bank_name, coalesce(d.bank_code, private.bank_code_from_name(d.bank_name)),
    d.account_name, d.bank_account_last4, d.bank_detail_change_id,
    d.bank_account_enc,
    exists (
      select 1 from public.bank_detail_changes c
      where c.organisation_id = s.organisation_id and c.worker_id = s.worker_id
        and (c.status = 'pending' or (c.status = 'approved' and c.applies_after > now()))
    ),
    (
      select min(a.code) from public.payroll_anomalies a
      where a.organisation_id = s.organisation_id and a.run_id = s.run_id
        and a.worker_id = s.worker_id and a.code in ('bank_missing', 'bank_in_hold')
        and a.acknowledged_at is not null
    ),
    d.bank_code is null and private.bank_code_from_name(d.bank_name) is not null
  from public.payslips s
  join public.workers w on w.organisation_id = s.organisation_id and w.id = s.worker_id
  left join lateral private.worker_bank_details_as_of(s.organisation_id, s.worker_id, now()) d
    on true
  where s.organisation_id = p_organisation_id and s.run_id = p_run_id
  order by w.last_name, w.first_name, w.staff_id, s.id
$$;

revoke all on function private.payout_plan_rows(uuid, uuid) from public, anon, authenticated;

-- 5.4's plan read, unchanged but the last column.
create function private.payout_plan(
  p_organisation_id uuid,
  p_run_id uuid,
  p_with_ciphertext boolean
)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  net_kobo text,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  on_file boolean,
  in_hold boolean,
  acknowledged_code text,
  bank_code_from_name boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if auth.uid() is not null then
    if coalesce(p_with_ciphertext, true) then
      raise exception 'Only the server reads encrypted account numbers.' using errcode = '42501';
    end if;
    perform private.require_payout_maker(p_organisation_id);
  elsif coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only an owner or Finance can read the bank file''s plan.' using errcode = '42501';
  end if;
  v_status := private.payroll_run_status(p_organisation_id, p_run_id);
  if v_status is null then
    raise exception 'That payroll run wasn''t found.' using errcode = 'P0002';
  end if;
  if v_status not in ('approved', 'released') then
    raise exception 'The bank file is made once the run is approved.' using errcode = 'MLBF5';
  end if;
  return query
  select r.payslip_id, r.worker_id, r.worker_name, r.staff_id, r.net_kobo::text, r.bank_name,
    r.bank_code, r.account_name, r.bank_account_last4, r.bank_detail_change_id,
    case when p_with_ciphertext then r.bank_account_enc end,
    r.bank_account_enc is not null, r.in_hold, r.acknowledged_code, r.bank_code_from_name
  from private.payout_plan_rows(p_organisation_id, p_run_id) r;
end;
$$;

revoke all on function private.payout_plan(uuid, uuid, boolean) from public, anon;
grant execute on function private.payout_plan(uuid, uuid, boolean) to authenticated, service_role;

create function public.payout_plan(
  p_organisation_id uuid,
  p_run_id uuid,
  p_with_ciphertext boolean default false
)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  net_kobo text,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  on_file boolean,
  in_hold boolean,
  acknowledged_code text,
  bank_code_from_name boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.payout_plan(p_organisation_id, p_run_id, p_with_ciphertext)
$$;

revoke all on function public.payout_plan(uuid, uuid, boolean) from public, anon;
grant execute on function public.payout_plan(uuid, uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. make_payout_batch keeps the flag (patched in place)
-- ---------------------------------------------------------------------------------------------

alter type private.payout_plan_row add attribute bank_code_from_name boolean;

do $bk1_batch$
declare
  v_def text;
  v_new text;
  v_pairs text[][] := array[
    -- the plan row carries the flag
    array[
      E'        else ''pending''\n      end\n    )::private.payout_plan_row',
      E'        else ''pending''\n      end,\n      r.bank_code_from_name\n    )::private.payout_plan_row'
    ],
    -- each item records it
    array[
      E'    bank_name, bank_code, account_name, bank_account_last4, bank_detail_change_id, amount_kobo\n  )\n  select p_organisation_id, p_batch_id, p_run_id,',
      E'    bank_name, bank_code, account_name, bank_account_last4, bank_detail_change_id, amount_kobo,\n    bank_code_from_name\n  )\n  select p_organisation_id, p_batch_id, p_run_id,'
    ],
    array[
      E'    case when p.expected = ''pending'' then p.net_kobo else 0 end\n  from unnest(v_plan) p',
      E'    case when p.expected = ''pending'' then p.net_kobo else 0 end,\n    p.expected = ''pending'' and coalesce(p.bank_code_from_name, false)\n  from unnest(v_plan) p'
    ],
    -- the audit row counts them
    array[
      E'      ''not_uploaded_attested'', v_downloaded_at is not null and coalesce(p_not_uploaded, false)\n    ),\n    v_reason',
      E'      ''not_uploaded_attested'', v_downloaded_at is not null and coalesce(p_not_uploaded, false),\n      ''bank_codes_from_name'', (\n        select count(*) from unnest(v_plan) p\n        where p.expected = ''pending'' and coalesce(p.bank_code_from_name, false)\n      )\n    ),\n    v_reason'
    ]
  ];
  i integer;
begin
  v_def := pg_get_functiondef(
    'private.make_payout_batch(uuid, uuid, uuid, text, text, integer, jsonb, text, boolean)'::regprocedure
  );
  if strpos(v_def, 'bank_code_from_name') > 0 then
    raise exception 'BK.1: make_payout_batch already records bank_code_from_name';
  end if;
  v_new := v_def;
  for i in 1..array_length(v_pairs, 1) loop
    if array_length(string_to_array(v_new, v_pairs[i][1]), 1) <> 2 then
      raise exception 'BK.1: make_payout_batch no longer holds patch % exactly once', i;
    end if;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  end loop;
  execute v_new;
end;
$bk1_batch$;

-- ---------------------------------------------------------------------------------------------
-- 5. The supplementary file's rows and plan (6.9's and 5.7c's, unchanged but the code and flag)
-- ---------------------------------------------------------------------------------------------

drop function public.payout_supplement_plan(uuid, uuid, boolean);
drop function private.payout_supplement_plan(uuid, uuid, boolean);
drop function private.payout_supplement_rows(uuid, uuid);

-- 6.9's outstanding rows (migration 20261127140000). BK.1: bank_code as payout_plan_rows.
create function private.payout_supplement_rows(p_organisation_id uuid, p_run_id uuid)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  original_item_id uuid,
  left_out_reason text,
  net_kobo bigint,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  in_hold boolean,
  bank_code_from_name boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.id, s.worker_id, btrim(w.first_name || ' ' || w.last_name), w.staff_id, i.id,
    i.left_out_reason, s.net_kobo,
    d.bank_name, coalesce(d.bank_code, private.bank_code_from_name(d.bank_name)),
    d.account_name, d.bank_account_last4, d.bank_detail_change_id,
    d.bank_account_enc,
    exists (
      select 1 from public.bank_detail_changes c
      where c.organisation_id = s.organisation_id and c.worker_id = s.worker_id
        and (c.status = 'pending' or (c.status = 'approved' and c.applies_after > now()))
    ),
    d.bank_code is null and private.bank_code_from_name(d.bank_name) is not null
  from public.payout_batches b
  join public.payout_items i
    on i.organisation_id = b.organisation_id and i.batch_id = b.id
  join public.payslips s on s.organisation_id = i.organisation_id and s.id = i.payslip_id
  join public.workers w on w.organisation_id = s.organisation_id and w.id = s.worker_id
  left join lateral private.worker_bank_details_as_of(s.organisation_id, s.worker_id, now()) d
    on true
  where b.organisation_id = p_organisation_id and b.run_id = p_run_id and b.status = 'active'
    and i.status = 'left_out'
    and i.left_out_reason in ('no_bank_details', 'bank_change_in_hold')
    and s.net_kobo > 0
    and not exists (
      select 1
      from public.payout_supplement_items x
      join public.payout_supplements y
        on y.organisation_id = x.organisation_id and y.id = x.supplement_id
      where x.organisation_id = s.organisation_id and x.payslip_id = s.id
        and x.status in ('pending', 'matched') and y.status = 'confirmed'
    )
    and not exists (
      select 1 from public.payout_item_matches m
      where m.organisation_id = i.organisation_id and m.payout_item_id = i.id
        and m.basis = 'outside_file' and m.entry = 'match'
        and private.payout_match_standing(m.organisation_id, m.id)
    )
  order by w.last_name, w.first_name, w.staff_id, s.id
$$;

revoke all on function private.payout_supplement_rows(uuid, uuid) from public, anon, authenticated;

-- 5.7c's plan read (migration 20261122200000), unchanged but the last column.
create function private.payout_supplement_plan(
  p_organisation_id uuid,
  p_run_id uuid,
  p_with_ciphertext boolean
)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  original_item_id uuid,
  left_out_reason text,
  net_kobo text,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  on_file boolean,
  in_hold boolean,
  ready boolean,
  bank_code_from_name boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if auth.uid() is not null then
    if coalesce(p_with_ciphertext, true) then
      raise exception 'Only the server reads encrypted account numbers.' using errcode = '42501';
    end if;
    perform private.require_payout_maker(p_organisation_id);
  elsif coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only an owner or Finance can read the supplementary file''s plan.'
      using errcode = '42501';
  end if;
  v_status := private.payroll_run_status(p_organisation_id, p_run_id);
  if v_status is null then
    raise exception 'That payroll run wasn''t found.' using errcode = 'P0002';
  end if;
  if v_status <> 'released' then
    raise exception 'A supplementary file is made once the run is released.' using errcode = 'MLAR2';
  end if;
  return query
  select r.payslip_id, r.worker_id, r.worker_name, r.staff_id, r.original_item_id,
    r.left_out_reason, r.net_kobo::text, r.bank_name, r.bank_code, r.account_name,
    r.bank_account_last4, r.bank_detail_change_id,
    case when p_with_ciphertext then r.bank_account_enc end,
    r.bank_account_enc is not null, r.in_hold,
    private.payout_supplement_ready(
      r.bank_account_enc, r.bank_name, r.bank_code, r.account_name, r.bank_account_last4, r.in_hold
    ),
    r.bank_code_from_name
  from private.payout_supplement_rows(p_organisation_id, p_run_id) r;
end;
$$;

revoke all on function private.payout_supplement_plan(uuid, uuid, boolean) from public, anon;
grant execute on function private.payout_supplement_plan(uuid, uuid, boolean) to authenticated, service_role;

create function public.payout_supplement_plan(
  p_organisation_id uuid,
  p_run_id uuid,
  p_with_ciphertext boolean default false
)
returns table (
  payslip_id uuid,
  worker_id uuid,
  worker_name text,
  staff_id text,
  original_item_id uuid,
  left_out_reason text,
  net_kobo text,
  bank_name text,
  bank_code text,
  account_name text,
  bank_account_last4 text,
  bank_detail_change_id uuid,
  bank_account_enc bytea,
  on_file boolean,
  in_hold boolean,
  ready boolean,
  bank_code_from_name boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.payout_supplement_plan(p_organisation_id, p_run_id, p_with_ciphertext)
$$;

revoke all on function public.payout_supplement_plan(uuid, uuid, boolean) from public, anon;
grant execute on function public.payout_supplement_plan(uuid, uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. make_payout_supplement keeps the flag (patched in place)
-- ---------------------------------------------------------------------------------------------

do $bk1_supplement$
declare
  v_def text;
  v_new text;
  v_pairs text[][] := array[
    -- the ready rows carry the flag
    array[
      E'''bank_account_last4'', r.bank_account_last4, ''bank_detail_change_id'', r.bank_detail_change_id\n    )), ''[]''::jsonb)',
      E'''bank_account_last4'', r.bank_account_last4, ''bank_detail_change_id'', r.bank_detail_change_id,\n      ''bank_code_from_name'', r.bank_code_from_name\n    )), ''[]''::jsonb)'
    ],
    -- each item records it
    array[
      E'    bank_name, bank_code, account_name, bank_account_last4, bank_detail_change_id, amount_kobo\n  )\n  select p_organisation_id, p_supplement_id,',
      E'    bank_name, bank_code, account_name, bank_account_last4, bank_detail_change_id, amount_kobo,\n    bank_code_from_name\n  )\n  select p_organisation_id, p_supplement_id,'
    ],
    array[
      E'    p.bank_account_last4, p.bank_detail_change_id, p.net_kobo\n  from jsonb_to_recordset(v_rows) as p(\n    payslip_id uuid, worker_id uuid, original_item_id uuid, net_kobo bigint, bank_name text,\n    bank_code text, account_name text, bank_account_last4 text, bank_detail_change_id uuid\n  )',
      E'    p.bank_account_last4, p.bank_detail_change_id, p.net_kobo,\n    coalesce(p.bank_code_from_name, false)\n  from jsonb_to_recordset(v_rows) as p(\n    payslip_id uuid, worker_id uuid, original_item_id uuid, net_kobo bigint, bank_name text,\n    bank_code text, account_name text, bank_account_last4 text, bank_detail_change_id uuid,\n    bank_code_from_name boolean\n  )'
    ],
    -- the audit row counts them
    array[
      E'      ''voided_supplement_id'', v_active.id,\n',
      E'      ''voided_supplement_id'', v_active.id,\n      ''bank_codes_from_name'', (\n        select count(*) from jsonb_array_elements(v_rows) e\n        where coalesce((e ->> ''bank_code_from_name'')::boolean, false)\n      ),\n'
    ]
  ];
  i integer;
begin
  v_def := pg_get_functiondef(
    'private.make_payout_supplement(uuid, uuid, uuid, text, text, integer, jsonb, text, boolean)'::regprocedure
  );
  if strpos(v_def, 'bank_code_from_name') > 0 then
    raise exception 'BK.1: make_payout_supplement already records bank_code_from_name';
  end if;
  v_new := v_def;
  for i in 1..array_length(v_pairs, 1) loop
    if array_length(string_to_array(v_new, v_pairs[i][1]), 1) <> 2 then
      raise exception 'BK.1: make_payout_supplement no longer holds patch % exactly once', i;
    end if;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  end loop;
  execute v_new;
end;
$bk1_supplement$;

-- ---------------------------------------------------------------------------------------------
-- 7. The people import stores the bank code (scope added by the owner, 13 Dec 2026)
-- ---------------------------------------------------------------------------------------------

-- The root cause: the people import stored the typed bank name and never a code. The import now
-- holds a row whose bank name names no bank or several ("Bank name not recognised. Pick the bank
-- from the list.") and sends the list's name and code for the rest. Through the usual path the
-- code rides on the not_checked bank-detail request for a second approver (import_bank_change
-- already takes it). An owner's first import before setup (owner decision 20, never from a Lira
-- card, L2.5) saves details straight to the new worker: that save now also stores the code the
-- saved name means, worked out here from the name, never taken from the caller. Patched in place.
do $bk1_import$
declare
  v_def text;
  v_old constant text :=
    E'      bank_account_last4 = p_bank_account_last4\n  where w.id = p_worker_id';
  v_new constant text :=
    E'      bank_account_last4 = p_bank_account_last4,\n      bank_code = private.bank_code_from_name(p_bank_name)\n  where w.id = p_worker_id';
begin
  v_def := pg_get_functiondef(
    'private.import_bank_details_single_approver(uuid, uuid, uuid, text, text, bytea, text)'::regprocedure
  );
  if array_length(string_to_array(v_def, v_old), 1) <> 2 then
    raise exception 'BK.1: import_bank_details_single_approver no longer saves the details as expected';
  end if;
  if strpos(v_def, 'bank_code') > 0 then
    raise exception 'BK.1: import_bank_details_single_approver already sets bank_code';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$bk1_import$;
