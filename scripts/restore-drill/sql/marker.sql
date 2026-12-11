-- Slice 9.1, backup and restore drill: run by 2-restore.ps1 on the COPY only, inside the restore's
-- single transaction, after the data.
--
-- Labels the database as a restore-drill copy, in two places the later steps check:
--   - a `restore_drill` schema with one marker row (steps 4 and 5 refuse a database without it;
--     step 1 refuses a "production" that has it). counts.sql counts only public and private, so
--     the marker never shows in the comparison;
--   - a private Storage bucket `restore-drill-marker` (step 3 copies only into a project whose
--     Storage API shows this bucket, and only from one whose API doesn't).
-- Production never gets either: step 2 refuses any database that already holds the app.

create schema if not exists restore_drill;
revoke all on schema restore_drill from public;

create table if not exists restore_drill.marker (
  made_at timestamptz not null default now(),
  note text not null
);
revoke all on table restore_drill.marker from public;
insert into restore_drill.marker (note)
values ('This database is a restore-drill copy of Metalira production. It is never production.');

-- What the restore turned off (filled by disable-side-effects.sql, shown by step 2).
create table if not exists restore_drill.side_effects (
  kind text not null,
  name text not null
);
revoke all on table restore_drill.side_effects from public;

insert into storage.buckets (id, name, public)
values ('restore-drill-marker', 'restore-drill-marker', false)
on conflict (id) do nothing;
