-- Slice 9.1, backup and restore drill: run by 2-restore.ps1 on the COPY after the restore. Lists
-- what disable-side-effects.sql turned off (kinds and object names only, no rows of app data).

set session characteristics as transaction read only;
begin read only;
select kind || ': ' || name from restore_drill.side_effects order by kind, name;
select 'total: ' || count(*) from restore_drill.side_effects;
rollback;
