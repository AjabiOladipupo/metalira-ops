-- Slice 9.1, backup and restore drill: run by 1-dump.ps1 against PRODUCTION, read-only.
-- The pg_cron job definitions, for the drill's record (cron-jobs.txt next to the dump). The data
-- dump already carries `cron.job`; 2-restore.ps1 turns every job off on the copy.
-- Job names, schedules and the SQL each runs only: no rows of app data.

set session characteristics as transaction read only;
begin read only;
select 'jobid|jobname|schedule|active|command';
select format('%s|%s|%s|%s|%s', jobid, jobname, schedule, active, regexp_replace(command, '\s+', ' ', 'g'))
from cron.job
order by jobid;
rollback;
