-- Slice 9.1, backup and restore drill (docs/OPERATIONS.md): counts only, read-only.
-- 1-dump.ps1 runs it on production just before and just after the dump; 4-check.ps1 runs it on
-- the copy and prints the three side by side. Each line is `key|value`. No row data, no names,
-- no personal data: table names, bucket names, migration versions and whole-number counts.

set session characteristics as transaction read only;
begin read only;

with app_tables as (
  select n.nspname, c.relname
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private')
    and c.relkind in ('r', 'p')
    and not c.relispartition
),
rows as (
  -- Exact row counts, one dynamic count(*) per table (query_to_xml keeps it to one statement).
  select format('table.%s.%s', nspname, relname) as key,
         (xpath('/row/c/text()',
                query_to_xml(format('select count(*) as c from %I.%I', nspname, relname),
                             false, true, '')))[1]::text as value
  from app_tables
),
auth_rows as (
  select 'auth.users' as key, (select count(*) from auth.users)::text as value
  union all
  select 'auth.identities', (select count(*) from auth.identities)::text
),
migrations as (
  select 'migrations.count' as key,
         case when to_regclass('supabase_migrations.schema_migrations') is null then 'none'
              else (xpath('/row/c/text()', query_to_xml(
                     'select count(*) as c from supabase_migrations.schema_migrations',
                     false, true, '')))[1]::text end as value
  union all
  select 'migrations.latest',
         case when to_regclass('supabase_migrations.schema_migrations') is null then 'none'
              else coalesce((xpath('/row/v/text()', query_to_xml(
                     'select max(version) as v from supabase_migrations.schema_migrations',
                     false, true, '')))[1]::text, 'none') end
),
security as (
  select 'security.pre_request_hook' as key,
         (select count(*) from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
          where r.rolname = 'authenticator'
            and 'pgrst.db_pre_request=public.request_gate' = any (s.setconfig))::text as value
  union all
  select 'rls.app_tables_enabled' as key,
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
            and c.relrowsecurity)::text as value
  union all
  select 'rls.app_tables_total',
         (select count(*) from app_tables)::text
  union all
  select 'rls.storage_tables_enabled',
         (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'storage' and c.relkind in ('r', 'p') and c.relrowsecurity)::text
  union all
  select 'policies.app',
         (select count(*) from pg_policies where schemaname in ('public', 'private'))::text
  union all
  select 'policies.storage',
         (select count(*) from pg_policies where schemaname = 'storage')::text
  union all
  select 'functions.app',
         (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'private'))::text
  union all
  select 'triggers.app_tables',
         (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
          join pg_namespace n on n.oid = c.relnamespace
          where not t.tgisinternal and n.nspname in ('public', 'private'))::text
  union all
  select 'triggers.auth_storage_from_app',
         (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
          join pg_namespace n on n.oid = c.relnamespace
          join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
          where not t.tgisinternal and n.nspname in ('auth', 'storage')
            and pn.nspname in ('public', 'private'))::text
),
storage_rows as (
  -- The drill's own marker bucket (restore copies only, sql/marker.sql) is not counted.
  select 'storage.buckets' as key,
         (select count(*) from storage.buckets where id <> 'restore-drill-marker')::text as value
  union all
  select format('storage.objects.%s', b.id),
         (select count(*) from storage.objects o where o.bucket_id = b.id)::text
  from storage.buckets b
  where b.id <> 'restore-drill-marker'
),
cron_rows as (
  select 'cron.jobs' as key,
         case when to_regclass('cron.job') is null then '0'
              else (xpath('/row/c/text()', query_to_xml('select count(*) as c from cron.job',
                    false, true, '')))[1]::text end as value
  union all
  select 'cron.active',
         case when to_regclass('cron.job') is null then '0'
              else (xpath('/row/c/text()', query_to_xml(
                    'select count(*) as c from cron.job where active', false, true, '')))[1]::text end
)
select key || '|' || value
from (
  select * from rows
  union all select * from auth_rows
  union all select * from migrations
  union all select * from security
  union all select * from storage_rows
  union all select * from cron_rows
) all_counts
order by key;

rollback;
