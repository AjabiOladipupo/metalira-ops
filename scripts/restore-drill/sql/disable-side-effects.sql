-- Slice 9.1, backup and restore drill: run by 2-restore.ps1 on the COPY only, inside the restore's
-- single transaction, straight after the data (with session_replication_role back to origin, so
-- pg_cron's own trigger sees the change). The copy must never email anyone, call a production
-- URL or touch a real user. What it turns off (docs/OPERATIONS.md "What the restore turns off"):
--
-- 1. Every pg_cron job: cron-restore.sql (from step 1) already scheduled each production job
--    again and turned it off in the same statement; this sets any job still active to inactive
--    with cron.alter_job, as a safety net. All of it is one transaction, so not one job runs on
--    the copy, not even once. The jobs only call the app's own SQL (expire imports, apply held
--    bank changes, purge Lira rows, end contracts), but a copy must stay as it was restored.
-- 2. Any trigger, on any table, whose function sends HTTP (pg_net's net.http_*, or a database
--    webhook through supabase_functions.http_request). The app has none (supabase/migrations);
--    this is a safety net in case one is ever added from the dashboard.
-- 3. Reports (counts only) any app function that mentions net.http_ or http_post, so the
--    owner sees it; such a function can only run from a trigger or a job, both off.
--
-- Emails are not sent from the database: the app sends them from Vercel (Resend), and the
-- Vercel crons call production only. The copy's own Auth emails are covered in the runbook.

do $$
declare
  v_jobs integer := 0;
  v_triggers integer := 0;
  v_functions integer := 0;
  r record;
begin
  -- 1. pg_cron jobs off.
  if to_regclass('cron.job') is not null then
    for r in select jobid from cron.job where active loop
      perform cron.alter_job(job_id := r.jobid, active := false);
      v_jobs := v_jobs + 1;
    end loop;
  end if;

  -- 2. Triggers that send HTTP.
  for r in
    select n.nspname, c.relname, t.tgname
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace pn on pn.oid = p.pronamespace
    where not t.tgisinternal
      and t.tgenabled <> 'D'
      and (pn.nspname = 'supabase_functions'
           or p.prosrc ~* '(net\.http_|supabase_functions\.http_request)')
  loop
    execute format('alter table %I.%I disable trigger %I', r.nspname, r.relname, r.tgname);
    v_triggers := v_triggers + 1;
  end loop;

  -- 3. App functions that mention outbound HTTP (reported, not changed).
  select count(*) into v_functions
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosrc ~* '(net\.http_|http_post|http_get|supabase_functions\.http_request)';

  raise notice 'restore-drill: % cron job(s) turned off, % HTTP trigger(s) disabled, % app function(s) mention outbound HTTP',
    v_jobs, v_triggers, v_functions;
end
$$;
