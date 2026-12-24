-- Slice 12.8d follow-up: who changed a rotation or switched clocking in (private.pay_change_authors) stays
-- quick for a company the database has no statistics for: a new one, or one that just planned its rota.
-- Two causes, and only how rows are found changes, never which: the answers are the same.
--
-- 1. private.rotation_change_authors looks up one person at a time. Without statistics the planner takes
--    "this company" to narrow a table as much as "this person", so it could search by company and read
--    every shift the company has for each person. "is not distinct from" can't use an index, so the only
--    way left is the person's own. Neither side is ever null, so it means exactly "=".
-- 2. private.attendance_change_authors joins everyone switched with where they are mapped. The planner
--    expects one person and one mapping and pairs them row by row, 1,500 times 1,500. Joined by hash
--    instead, as private.project_totals is (20270110143000).

create function private.patch_times(p_function regprocedure, p_line text, p_new text, p_times integer)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_def text := pg_catalog.pg_get_functiondef(p_function);
begin
  if (length(v_def) - length(replace(v_def, p_line, ''))) / length(p_line) <> p_times then
    raise exception '%: expected this % times: %', p_function, p_times, p_line;
  end if;
  execute replace(v_def, p_line, p_new);
end;
$$;

do $$
declare
  v_authors constant regprocedure :=
    'private.rotation_change_authors(uuid, uuid, text, date, date, timestamptz)';
begin
  -- Shifts, leave, rostered days and rotations of the person at hand.
  perform private.patch_times(v_authors,
    'a.organisation_id = p_organisation_id and a.worker_id = v_person.worker_id',
    'a.organisation_id is not distinct from p_organisation_id and a.worker_id = v_person.worker_id', 2);
  perform private.patch_times(v_authors,
    'q.organisation_id = p_organisation_id and q.worker_id = v_person.worker_id',
    'q.organisation_id is not distinct from p_organisation_id and q.worker_id = v_person.worker_id', 2);
  perform private.patch_times(v_authors,
    'l.organisation_id = p_organisation_id and l.worker_id = v_person.worker_id',
    'l.organisation_id is not distinct from p_organisation_id and l.worker_id = v_person.worker_id', 1);
  perform private.patch_times(v_authors,
    'r.organisation_id = p_organisation_id and r.worker_id = v_person.worker_id',
    'r.organisation_id is not distinct from p_organisation_id and r.worker_id = v_person.worker_id', 1);
  -- And of everyone, to find whose changed.
  perform private.patch_times(v_authors,
    'r.organisation_id = p_organisation_id and r.worker_id = p.worker_id',
    'r.organisation_id is not distinct from p_organisation_id and r.worker_id = p.worker_id', 1);
  perform private.patch_times('private.rotations_known(uuid, uuid, timestamptz)'::regprocedure,
    'r.organisation_id = p_organisation_id and r.worker_id = p_worker_id',
    'r.organisation_id is not distinct from p_organisation_id and r.worker_id = p_worker_id', 1);
end;
$$;

drop function private.patch_times(regprocedure, text, text, integer);

alter function
  private.attendance_change_authors(uuid, uuid, text, date, date, timestamptz)
  set enable_nestloop = off;
