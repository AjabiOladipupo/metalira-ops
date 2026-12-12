-- Slice 9.5b: the solo verification path may verify an account whose own change was solo or held.
--
-- Owner decision (12 Dec 2026), superseding 9.5's review default M3: "Should a bank account changed
-- by the owner alone always need a second person to verify it?" "No, straight approval." So
-- private.confirm_bank_verification_solo no longer refuses an account row with `solo_change` or
-- `new_approver_hold` (MLBVA `held_account`). Restated from its definition in
-- 20261212160000_bank_verification.sql with only that check removed; every other line is kept:
-- the owner check, the note rules, the company lock, one's own documents (MLBV4), the status
-- (MLBV6), the ordered solo blocker (MLBVA: not_owner, other_approver, approver_left, too_new,
-- email_changed, recent_recovery, cancelled_by_link), the fresh password (MLBVB), the approvable
-- checks and the 7-day hold. The cancel link, the reminder, the revert when a second approver
-- joins and the new-joiner hold are untouched (other functions and triggers, not restated).
-- No trigger is added or changed.

create or replace function private.confirm_bank_verification_solo(
  p_organisation_id uuid,
  p_verification_id uuid,
  p_note text
)
returns public.bank_verification_decisions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.session_uid();
  v record;
  v_blocker text;
  v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
  v_row public.bank_verification_decisions;
begin
  perform private.assert_bank_verification_member(
    p_organisation_id, v_actor, array['owner']::public.membership_role[]);
  if not private.has_role(p_organisation_id, array['owner']) then
    raise exception 'Only an owner can confirm alone.' using errcode = '42501';
  end if;
  if v_note is not null and (char_length(v_note) not between 3 and 500
    or v_note ~ '[\x01-\x1f\x7f-\x9f<>]' or v_note ~* '(://|www\.)'
    or private.has_personal_number(v_note)) then
    raise exception 'Keep the note to plain words, without numbers from the documents.' using errcode = '22023';
  end if;
  -- Under the company lock FP.3's confirm takes, so a second approver joining can't race it.
  -- Re-review fix L-2: FOR NO KEY UPDATE, so a membership insert's foreign-key share lock on the
  -- company row never deadlocks with it; the revert trigger below takes the same lock.
  perform 1 from public.organisations o where o.id = p_organisation_id for no key update;
  select * into v from private.bank_verification_for_decision(p_organisation_id, p_verification_id);
  if v.submitted_by is distinct from v_actor then
    raise exception 'The solo path confirms only your own documents.' using errcode = 'MLBV4';
  end if;
  if v.status not in ('pending', 'lapsed') then
    raise exception 'This verification isn''t waiting for a decision.' using errcode = 'MLBV6';
  end if;
  v_blocker := private.bank_verification_solo_blocker(p_organisation_id, v_actor);
  -- Owner decision (12 Dec 2026), superseding review default M3: an account whose own change was
  -- made alone or held for someone new may be verified alone too (no `held_account` refusal).
  if v_blocker is not null then
    raise exception 'You can''t confirm this alone now (%).', v_blocker using errcode = 'MLBVA';
  end if;
  if not private.fresh_password_sign_in(interval '5 minutes') then
    raise exception 'Enter your password again to confirm it''s you.' using errcode = 'MLBVB';
  end if;
  perform private.bank_verification_assert_approvable(
    p_organisation_id, v.account_id, v.business_type, v.document_match, v_note);

  insert into public.bank_verification_decisions (
    organisation_id, verification_id, decision, decided_by, note, hold_ends_at
  )
  values (
    p_organisation_id, v.id, 'solo_approved', v_actor, v_note, clock_timestamp() + interval '7 days'
  )
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function private.confirm_bank_verification_solo(uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.confirm_bank_verification_solo(uuid, uuid, text) to authenticated;
