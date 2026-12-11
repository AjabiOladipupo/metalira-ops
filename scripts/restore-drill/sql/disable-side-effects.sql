-- Slice 9.1, backup and restore drill: run by 2-restore.ps1 on the COPY only, inside the restore's
-- single transaction, after the data and the marker (with session_replication_role back to
-- origin, so pg_cron's own trigger sees the change). The copy must never email anyone, call a
-- production URL or touch a real user. What it does (docs/OPERATIONS.md "What the restore turns
-- off"); each item is listed by name in restore_drill.side_effects, which step 2 prints:
--
-- 1. Every pg_cron job: cron-restore.sql (from step 1) already scheduled each production job
--    again and turned it off in the same statement; this sets any job still active to inactive
--    with cron.alter_job, as a safety net. All of it is one transaction, so not one job runs on
--    the copy, not even once. The jobs only call the app's own SQL (expire imports, apply held
--    bank changes, purge Lira rows, end contracts), but a copy must stay as it was restored.
-- 2. Every trigger, on any table, whose function sends HTTP: pg_net's net.http_*, a database
--    webhook (supabase_functions.http_request), or any function that calls one of those, directly
--    or through other functions (followed through up to 5 levels of calls by name). The app has
--    none (supabase/migrations); this is a safety net in case one is ever added.
-- 3. App functions that reach outbound HTTP are listed by name (they can only run from a trigger
--    or a job, both off, or from a person signed in to the copy).
-- 4. The one-time tokens on auth.users (email confirmation, password recovery, email change,
--    reauthentication, phone change) are blanked, so no emailed link from production works on
--    the copy. Sessions, refresh tokens and one-time-token rows were never dumped.
--
-- Emails are not sent from the database: the app sends them from Vercel (Resend), and the
-- Vercel crons call production only. The copy's own Auth emails are covered in the runbook.

do $$
declare
  r record;
  v_http oid[];
  v_more oid[];
  v_round integer;
  v_col text;
begin
  -- 1. pg_cron jobs off.
  if to_regclass('cron.job') is not null then
    for r in select jobid, jobname from cron.job where active loop
      perform cron.alter_job(job_id := r.jobid, active := false);
      insert into restore_drill.side_effects values ('cron job turned off', coalesce(r.jobname, r.jobid::text));
    end loop;
  end if;

  -- 2 and 3. Functions that reach outbound HTTP, directly or through other functions.
  select coalesce(array_agg(p.oid), '{}') into v_http
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where (n.nspname = 'net' and p.proname like 'http%')
     or (n.nspname = 'supabase_functions' and p.proname = 'http_request')
     or (n.nspname not in ('pg_catalog', 'information_schema', 'net', 'supabase_functions')
         and p.prosrc ~* '(net\.http_|supabase_functions\.http_request|http_post|http_get)');
  for v_round in 1..5 loop
    select coalesce(array_agg(p.oid), '{}') into v_more
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and not (p.oid = any (v_http))
      and exists (
        select 1 from pg_proc h
        where h.oid = any (v_http)
          and p.prosrc ~* ('\m' || regexp_replace(h.proname, '([^a-zA-Z0-9_])', '\\\1', 'g') || '\s*\(')
      );
    exit when cardinality(v_more) = 0;
    v_http := v_http || v_more;
  end loop;

  for r in
    select n.nspname, c.relname, t.tgname
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal
      and t.tgenabled <> 'D'
      and t.tgfoid = any (v_http)
  loop
    execute format('alter table %I.%I disable trigger %I', r.nspname, r.relname, r.tgname);
    insert into restore_drill.side_effects
    values ('HTTP trigger disabled', format('%I.%I %I', r.nspname, r.relname, r.tgname));
  end loop;

  insert into restore_drill.side_effects
  select 'app function reaches outbound HTTP (named only)', format('%I.%I', n.nspname, p.proname)
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.oid = any (v_http) and n.nspname in ('public', 'private');

  -- 4. One-time tokens on auth.users blanked (only the columns this Auth version has).
  foreach v_col in array array['confirmation_token', 'recovery_token', 'email_change_token_new',
                                'email_change_token_current', 'reauthentication_token',
                                'phone_change_token'] loop
    if exists (select 1 from information_schema.columns
               where table_schema = 'auth' and table_name = 'users' and column_name = v_col) then
      execute format('update auth.users set %I = %L where coalesce(%I, %L) <> %L',
                     v_col, '', v_col, '', '');
      insert into restore_drill.side_effects values ('auth token column blanked', 'auth.users ' || v_col);
    end if;
  end loop;
end
$$;
