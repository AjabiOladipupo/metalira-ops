-- Slice 9.1, backup and restore drill: run by 1-dump.ps1 against PRODUCTION, read-only.
--
-- The schema dump leaves out Supabase's `auth` and `storage` schemas, as `supabase db dump`
-- does, but the app adds its own objects there (supabase/migrations): triggers on `auth.users`
-- (a profile per login, the password-change marker) and the Storage policies on
-- `storage.objects`. Supabase's guide says to restore such changes separately. This query
-- writes them out as SQL for 2-restore.ps1 to run after the schema. It prints DDL only: no
-- rows, no personal data.

set session characteristics as transaction read only;
-- Fully qualified names in the printed DDL (the restore runs with an empty search_path).
set search_path = '';
begin read only;

-- 1. App triggers on auth.* and storage.* tables (their functions live in the app's schemas).
select '-- App triggers on Supabase''s auth and storage tables';
select regexp_replace(pg_get_triggerdef(t.oid), '^CREATE (CONSTRAINT )?TRIGGER', 'CREATE OR REPLACE \1TRIGGER') || ';'
       || case t.tgenabled
            when 'D' then format(E'\nALTER TABLE %I.%I DISABLE TRIGGER %I;', n.nspname, c.relname, t.tgname)
            when 'A' then format(E'\nALTER TABLE %I.%I ENABLE ALWAYS TRIGGER %I;', n.nspname, c.relname, t.tgname)
            when 'R' then format(E'\nALTER TABLE %I.%I ENABLE REPLICA TRIGGER %I;', n.nspname, c.relname, t.tgname)
            else ''
          end
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid
join pg_namespace pn on pn.oid = p.pronamespace
where not t.tgisinternal
  and n.nspname in ('auth', 'storage')
  and pn.nspname not in ('auth', 'storage', 'extensions', 'realtime', 'supabase_functions',
                         'pg_catalog', 'net', 'vault', 'graphql', 'cron')
order by n.nspname, c.relname, t.tgname;

-- 2. Row-level security policies on storage.* tables (a new project has none of its own).
select '-- App policies on Supabase''s storage tables';
select format('DROP POLICY IF EXISTS %I ON %I.%I;', pol.polname, n.nspname, c.relname)
       || E'\n'
       || format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s',
                 pol.polname, n.nspname, c.relname,
                 case when pol.polpermissive then 'PERMISSIVE' else 'RESTRICTIVE' end,
                 case pol.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE'
                                 when 'd' then 'DELETE' else 'ALL' end,
                 case when pol.polroles = '{0}'::oid[] then 'public'
                      else (select string_agg(quote_ident(r.rolname), ', ' order by r.rolname)
                            from pg_roles r where r.oid = any (pol.polroles)) end)
       || coalesce(' USING (' || pg_get_expr(pol.polqual, pol.polrelid) || ')', '')
       || coalesce(' WITH CHECK (' || pg_get_expr(pol.polwithcheck, pol.polrelid) || ')', '')
       || ';'
from pg_policy pol
join pg_class c on c.oid = pol.polrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'storage'
order by c.relname, pol.polname;

rollback;
