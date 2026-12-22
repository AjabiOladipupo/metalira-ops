-- Slice 12.5: your own words (docs/PHASE_12.md "12.5", "What 12.5 built").
--
-- - organisations.place_word and people_word: what a company calls its own premises (office,
--   branch, outlet, plant or facility) and its people (employees, staff or workers). Fixed lists,
--   never free text, because the words reach every screen and Lira's instructions (owner decision
--   4, 21 Dec 2026). Null, the default for every existing and new company, keeps each screen's own
--   words exactly as they are. Nothing is backfilled.
-- - Changed only through set_company_words: an owner, a super admin or an admin whose role shows
--   Settings, on screen (never Lira), audited as company.words_changed. Each word is changed on
--   its own: null leaves it as it is, 'default' goes back to the app's own word, so a form that
--   shows an old value never writes it back over someone else's choice. Only words on screen: no
--   rule, check, permission, record or name changes.
--
-- No existing function is restated. No new table, so no new RLS, area_tables row, truncate guard
-- or deletion bypass.
--
-- Refusals: MLWO0 through Lira; 42501 not an owner, super admin or admin; MLAR1 Settings hidden
-- for the role; 22023 a word that isn't on its list.

alter table public.organisations
  add column place_word text
    constraint organisations_place_word_value
      check (place_word in ('office', 'branch', 'outlet', 'plant', 'facility')),
  add column people_word text
    constraint organisations_people_word_value
      check (people_word in ('employees', 'staff', 'workers'));

comment on column public.organisations.place_word is
  'Slice 12.5: what the company calls its own premises on screen, from a fixed list. Null: the app''s own words. Changed only through set_company_words.';
comment on column public.organisations.people_word is
  'Slice 12.5: what the company calls its people on screen, from a fixed list. Null: the app''s own words. Changed only through set_company_words.';

-- Members never write them over the Data API (the table grants no update on them; this keeps it
-- explicit, as for app_mode).
revoke update (place_word, people_word) on table public.organisations from anon, authenticated;

create function private.set_company_words(
  p_organisation_id uuid,
  p_place_word text,
  p_people_word text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_place text;
  v_people text;
  v_new_place text;
  v_new_people text;
begin
  if coalesce(current_setting('metalira.audit_channel', true), '') = 'lira' then
    raise exception 'Your company''s own words are changed in Settings, not through Lira.'
      using errcode = 'MLWO0';
  end if;
  if private.session_uid() is null or p_organisation_id is null
    or not private.has_role(p_organisation_id, array['owner', 'admin']) then
    raise exception 'Only an owner, a super admin or an admin can change your company''s own words.'
      using errcode = '42501';
  end if;
  perform private.assert_area_visible(p_organisation_id, 'settings');
  if p_place_word is not null
    and p_place_word not in ('default', 'office', 'branch', 'outlet', 'plant', 'facility') then
    raise exception 'Choose a word for your premises from the list.' using errcode = '22023';
  end if;
  if p_people_word is not null and p_people_word not in ('default', 'employees', 'staff', 'workers') then
    raise exception 'Choose a word for your people from the list.' using errcode = '22023';
  end if;

  select o.place_word, o.people_word into v_place, v_people
  from public.organisations o
  where o.id = p_organisation_id
  for update;

  -- Null leaves a word as it is; 'default' is the app's own word (stored as null).
  v_new_place := case when p_place_word is null then v_place else nullif(p_place_word, 'default') end;
  v_new_people :=
    case when p_people_word is null then v_people else nullif(p_people_word, 'default') end;

  if v_place is not distinct from v_new_place and v_people is not distinct from v_new_people then
    return jsonb_build_object(
      'place_word', v_place, 'people_word', v_people, 'changed', false
    );
  end if;

  update public.organisations o
  set place_word = v_new_place, people_word = v_new_people
  where o.id = p_organisation_id;

  perform private.log_audit_impl(
    p_organisation_id, 'company.words_changed', 'organisations', p_organisation_id,
    jsonb_build_object('place_word', v_place, 'people_word', v_people),
    jsonb_build_object('place_word', v_new_place, 'people_word', v_new_people),
    null
  );
  return jsonb_build_object(
    'place_word', v_new_place, 'people_word', v_new_people, 'changed', true
  );
end;
$$;

revoke all on function private.set_company_words(uuid, text, text) from public, anon;
grant execute on function private.set_company_words(uuid, text, text) to authenticated;

create function public.set_company_words(
  p_organisation_id uuid,
  p_place_word text default null,
  p_people_word text default null
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.set_company_words(p_organisation_id, p_place_word, p_people_word)
$$;

revoke all on function public.set_company_words(uuid, text, text) from public, anon;
grant execute on function public.set_company_words(uuid, text, text) to authenticated;
