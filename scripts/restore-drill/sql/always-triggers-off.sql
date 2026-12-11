-- Slice 9.1, backup and restore drill: run by 2-restore.ps1 on the COPY only, inside the restore's
-- single transaction, just before the data.
--
-- Loading the data with session_replication_role = replica (Supabase's documented way) skips
-- ordinary triggers, so rows go in exactly as production holds them. But triggers marked
-- ENABLE ALWAYS (the app's insert-only guards, truncate guards and audit-log note hiding) fire
-- in replica mode too, and ENABLE REPLICA triggers fire only then: either would refuse or change
-- restored rows. This turns each of them off for the load and remembers its mode;
-- always-triggers-on.sql turns the same ones back on, in the same mode, before the transaction
-- commits. Nothing is left off on the copy.

create temporary table drill_always_triggers (
  schema_name text not null,
  table_name text not null,
  trigger_name text not null,
  mode "char" not null
) on commit drop;

do $$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select n.nspname, c.relname, t.tgname, t.tgenabled
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal
      and t.tgenabled in ('A', 'R')
      and n.nspname in ('public', 'private', 'auth', 'storage')
    order by n.nspname, c.relname, t.tgname
  loop
    execute format('alter table %I.%I disable trigger %I', r.nspname, r.relname, r.tgname);
    insert into drill_always_triggers values (r.nspname, r.relname, r.tgname, r.tgenabled);
    v_count := v_count + 1;
  end loop;
  raise notice 'restore-drill: % always-on or replica trigger(s) paused for the data load', v_count;
end
$$;
