-- Slice 9.1, backup and restore drill: run by 1-dump.ps1 against PRODUCTION, read-only.
--
-- Writes cron-restore.sql for the copy: one line per pg_cron job that schedules it again
-- through pg_cron's own cron.schedule and, in the same statement, turns it off with
-- cron.alter_job(..., active := false). 2-restore.ps1 runs it inside the restore's single
-- transaction, so on the copy every job exists (the same name, schedule and SQL) and none is
-- ever active. The rows of cron.job cannot be loaded directly: Supabase gives the postgres role
-- only SELECT on that table.
-- Job names, schedules and the SQL each runs only: no app data.

set session characteristics as transaction read only;
begin read only;
select '-- pg_cron jobs from production, scheduled again and turned off at once (restore drill)';
select case
         when jobname is null then
           format('select cron.alter_job(job_id := cron.schedule(%L, %L), active := false);',
                  schedule, command)
         else
           format('select cron.alter_job(job_id := cron.schedule(%L, %L, %L), active := false);',
                  jobname, schedule, command)
       end
from cron.job
order by jobid;
rollback;
