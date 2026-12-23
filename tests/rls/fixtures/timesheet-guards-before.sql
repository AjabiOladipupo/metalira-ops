-- The two guards that stamp who acted, as they were before 20270110130000_timesheet_bulk_speed.sql.
CREATE OR REPLACE FUNCTION private.timesheet_decisions_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if tg_op <> 'INSERT' then
    raise exception 'A timesheet decision never changes. Add a new one instead.' using errcode = 'MLTA0';
  end if;
  new.actor_id := coalesce(private.session_uid(), auth.uid(), new.actor_id);
  new.created_at := now();
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.timesheet_corrections_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if tg_op <> 'INSERT' then
    raise exception 'A correction never changes. Add a new one instead.' using errcode = 'MLTS0';
  end if;
  new.actor_id := coalesce(private.session_uid(), auth.uid(), new.actor_id);
  new.created_at := now();
  return new;
end;
$function$
;
