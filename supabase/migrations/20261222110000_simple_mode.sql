-- Slice 11.8: company Simple mode (owner, 21 Dec 2026: "Yes to all your recommendations, build and
-- merge"; docs/PHASE_11.md "11.8", "What 11.8 built"). Claude defaults under the owner's
-- delegation, 21 Dec 2026, are listed there.
--
-- No existing function is restated. No new table, so no new RLS, area_tables row or truncate guard.
--
-- 1. public.organisations.app_mode: 'simple' or 'full'. Simple hides Money overview (Revenue, Costs,
--    Stores), "Ready to bill" as its own menu item (it becomes the first tab of Invoices), Overhead
--    in Settings and Home's certificate row, and Lira's links to them; Full shows everything as
--    before. It is a menu and offers setting only: no screen, rule, check, refusal or permission
--    changes, a direct link still opens for anyone allowed, and nothing is deleted or locked when
--    it changes. Changed only by an owner or a super admin whose role shows Settings, on screen
--    (never Lira), through public.set_app_mode, audited as company.app_mode_changed.
-- 2. Default. Every company that exists when this migration runs is Full (the column is added with
--    the default 'full', so each existing row reads 'full'); the column default is then changed to
--    'simple', so every company created afterwards, by sign-up, by Google sign-up or by Metalira's
--    admin portal, starts on Simple. Chosen over setting it in each creator: no creating function
--    (create_organisation_impl, the admin portal's provisioning) is restated, and a creator added
--    later is Simple too. A company whose row can't be read is treated as Full by the app (the side
--    that hides nothing).
--
-- Refusals: MLSM0 through Lira (a Lira card never changes it; it is not offered as one anyway);
--   42501 not an owner or a super admin; MLAR1 Settings hidden for the role; 22023 a value that
--   isn't simple or full.

-- ---------------------------------------------------------------------------------------------
-- 1. The setting
-- ---------------------------------------------------------------------------------------------

alter table public.organisations
  add column app_mode text not null default 'full'
    constraint organisations_app_mode_value check (app_mode in ('simple', 'full'));

-- Companies that exist now keep Full; new ones start Simple.
alter table public.organisations alter column app_mode set default 'simple';

comment on column public.organisations.app_mode is
  'Slice 11.8: Simple (the default for new companies) or Full (existing companies). Simple hides Money overview, Ready to bill as its own menu item, Overhead in Settings and Home''s certificate row from the menu, Home, Settings and Lira''s links; nothing is deleted, locked or refused and a direct link still works for people who are allowed. Changed only by an owner or a super admin through set_app_mode.';

-- Only the setter writes it (members never update it over the Data API: the table grants no
-- column update to members, and this keeps it explicit).
revoke update (app_mode) on table public.organisations from anon, authenticated;

-- Sets Simple or Full: an owner or a super admin whose role shows Settings, on screen only.
-- Audited as company.app_mode_changed; nothing else changes.
create function private.set_app_mode(p_organisation_id uuid, p_mode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.session_uid();
  v_before text;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Simple or Full is changed in Settings, not through Lira.' using errcode = 'MLSM0';
  end if;
  if v_uid is null or p_organisation_id is null or not exists (
    select 1 from public.memberships m
    where m.organisation_id = p_organisation_id and m.user_id = v_uid
      and m.packs::text[] && array['owner', 'super_admin']
  ) then
    raise exception 'Only an owner or a super admin changes Simple or Full.' using errcode = '42501';
  end if;
  if private.member_area_hidden(p_organisation_id, v_uid, 'settings') then
    raise exception 'This part of the app is hidden for your role (settings). Ask an owner to show it in Settings, Team.'
      using errcode = 'MLAR1';
  end if;
  if p_mode is null or p_mode not in ('simple', 'full') then
    raise exception 'Choose Simple or Full.' using errcode = '22023';
  end if;

  select o.app_mode into v_before
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  if v_before = p_mode then
    return jsonb_build_object('app_mode', p_mode, 'changed', false);
  end if;

  update public.organisations o set app_mode = p_mode where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.app_mode_changed', 'organisations', p_organisation_id,
    jsonb_build_object('app_mode', v_before), jsonb_build_object('app_mode', p_mode),
    null
  );
  return jsonb_build_object('app_mode', p_mode, 'changed', true);
end;
$$;

revoke all on function private.set_app_mode(uuid, text) from public, anon;
grant execute on function private.set_app_mode(uuid, text) to authenticated;

create function public.set_app_mode(p_organisation_id uuid, p_mode text)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_app_mode(p_organisation_id, p_mode)
$$;

revoke all on function public.set_app_mode(uuid, text) from public, anon;
grant execute on function public.set_app_mode(uuid, text) to authenticated;
