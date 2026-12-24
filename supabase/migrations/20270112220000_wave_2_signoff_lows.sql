-- Phase 12 wave 2 sign-off (24 Dec 2026): two of its four Lows are the database's.
--
-- 1. A letter taken back because it was about somebody else no longer shows whoever got it its name or the
--    reason: only that one was sent by mistake and taken back, when and by whom, as their copy of their data
--    says (2.2a). Their own list, the letter itself, and the row behind both.
-- 2. "The PIN was typed again" (private.letter_checks) goes with a closed company. It holds no company's id, so
--    the deletion, which goes by that, left it.
--
-- Functions are changed from the definition in force, one line at a time, so every slice's lines stay.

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

do $patch$
declare
  v_list constant regprocedure := 'private.my_letters(uuid)'::regprocedure;
  v_one constant regprocedure := 'private.my_letter(uuid, uuid)'::regprocedure;
begin
  perform private.patch_once(v_list, $l$jsonb_build_object('id', x.id, 'name', x.name,$l$,
    $l$jsonb_build_object('id', x.id,
      'name', case when x.withdrawn_kind = 'wrong_person' then 'A letter sent to you by mistake' else x.name end, -- wave 2 sign-off
     $l$);
  perform private.patch_once(v_list, $l$'due_on', x.due_on,$l$,
    $l$'due_on', case when x.withdrawn_kind is distinct from 'wrong_person' then x.due_on end,$l$);
  perform private.patch_once(v_list, $l$'reason', x.reason,$l$,
    $l$'reason', case when x.withdrawn_kind is distinct from 'wrong_person' then x.reason end,$l$);
  perform private.patch_once(v_one, $l$jsonb_build_object('id', l.id, 'name', l.name,$l$,
    $l$jsonb_build_object('id', l.id,
    'name', case when l.withdrawn_kind = 'wrong_person' then 'A letter sent to you by mistake' else l.name end, -- wave 2 sign-off
     $l$);
  perform private.patch_once(v_one, $l$'due_on', l.due_on,$l$,
    $l$'due_on', case when l.withdrawn_kind is distinct from 'wrong_person' then l.due_on end,$l$);
  perform private.patch_once(v_one, $l$'reason', l.reason,$l$,
    $l$'reason', case when l.withdrawn_kind is distinct from 'wrong_person' then l.reason end,$l$);

  perform private.patch_once('private.delete_company_data(uuid, uuid)'::regprocedure,
    $l$  perform set_config('metalira.deleting_org', p_organisation_id::text, true);
$l$,
    $l$  perform set_config('metalira.deleting_org', p_organisation_id::text, true);
  -- Wave 2 sign-off: these hold a letter's id and no company's.
  delete from private.letter_checks k using public.letters l
  where l.id = k.letter_id and l.organisation_id = p_organisation_id;
$l$);
end;
$patch$;
drop function private.patch_once(regprocedure, text, text);

-- The row itself: the app never reads it for the person, but it would give both away.
alter policy letters_select on public.letters using (
  organisation_id in (select private.role_org_ids(array['owner']))
  or (
    worker_id not in (select private.my_identity_worker_ids())
    and (
      organisation_id in (select private.role_org_ids(array['hr']))
      or (not private and organisation_id in (select private.role_org_ids(array['admin', 'ops_manager'])))
    )
  )
  or (worker_id in (select private.my_working_ids()) and withdrawn_kind is distinct from 'wrong_person')
);

-- Left by a company deleted before this.
delete from private.letter_checks k where not exists (select 1 from public.letters l where l.id = k.letter_id);
