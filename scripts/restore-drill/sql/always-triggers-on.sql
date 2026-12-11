-- Slice 9.1, backup and restore drill: run by 2-restore.ps1 on the COPY only, inside the restore's
-- single transaction, straight after the data. Turns the triggers that always-triggers-off.sql
-- paused back on in their own mode (ENABLE ALWAYS or ENABLE REPLICA), exactly as production has
-- them.

do $$
declare
  r record;
  v_count integer := 0;
begin
  for r in select * from drill_always_triggers loop
    execute format('alter table %I.%I enable %s trigger %I', r.schema_name, r.table_name,
                   case r.mode when 'R' then 'replica' else 'always' end, r.trigger_name);
    v_count := v_count + 1;
  end loop;
  raise notice 'restore-drill: % always-on or replica trigger(s) turned back on', v_count;
end
$$;
