# Slice 9.1, backup and restore drill, step 1 of 4 (docs/OPERATIONS.md).
#
# Takes a READ-ONLY logical dump of production into your private drill folder
# ($env:DRILL_DIR, or <your home>\metalira-drill; never inside the repo). It follows Supabase's
# "Backup and restore using the CLI" guide with PostgreSQL 17's own pg_dump, so Docker is not
# needed: roles, the app's schemas, the auth and storage objects the app added, the migration
# history, the cron jobs' definitions, and the data (auth users, Storage metadata and every
# app table).
#
# Read-only: pg_dump and pg_dumpall only read, inside a read-only transaction; the three small
# SQL files it runs (counts, extras, cron list) start with "begin read only" and end with
# "rollback". Production is never written to.
#
# Needs: $env:PROD_DB_URL (production's Session pooler connection string, no password) and
# $env:PROD_DB_PASSWORD, both set by 0-set-variables.ps1.
# Run from the repo folder:  .\scripts\restore-drill\1-dump.ps1

. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host 'Metalira restore drill, step 1: read-only dump of production' -ForegroundColor White

Write-Step 'Checking the tools'
Assert-Env @('PROD_DB_URL', 'PROD_DB_PASSWORD')
Assert-Node
Invoke-DrillTool @('guard-prod-db') | Out-Null
Assert-Connection
Assert-PgTool 'pg_dump'
Assert-PgTool 'pg_dumpall'
Assert-PgTool 'psql'

$dir = Get-DrillDir
Write-Done "Drill folder: $dir"
$prodTarget = Invoke-DrillTool @('describe-db', 'PROD_DB_URL')
Write-Done "Production: $prodTarget"
if (Test-Marker 'PROD') {
  Stop-Drill 'PROD_DB_URL points at a restore-drill copy (it carries the drill marker), not production. Run 0-set-variables.ps1 again.'
}

$sqlDir = Join-Path $PSScriptRoot 'sql'
$counts = Join-Path $PSScriptRoot 'counts.sql'
$url = $env:PROD_DB_URL
$started = Get-Date

Write-Step 'Counting production before the dump (counts only)'
Invoke-SqlToFile 'PROD' $counts (Join-Path $dir 'counts-before.txt') 'Counting production'
Write-Done 'counts-before.txt written'

Write-Step 'Dumping roles (no passwords)'
$raw = Join-Path $dir 'roles.raw.sql'
Invoke-Pg 'PROD' 'pg_dumpall' @("--dbname=$url", '--roles-only', '--no-role-passwords', '--no-comments', '--quote-all-identifiers', '--role=postgres', "--file=$raw") 'Dumping roles'
Invoke-DrillTool @('filter', 'roles', $raw, (Join-Path $dir 'roles.sql')) | Out-Null
Remove-Item $raw
Write-Done 'roles.sql written'

Write-Step "Dumping the app's schema (public, private; Supabase's own schemas left out)"
$raw = Join-Path $dir 'schema.raw.sql'
$schemaArgs = (Invoke-DrillTool @('pg-args', 'schema')) -join '' | ConvertFrom-Json
Invoke-Pg 'PROD' 'pg_dump' (@("--dbname=$url", '--schema-only', '--quote-all-identifiers', '--role=postgres', "--file=$raw") + $schemaArgs) 'Dumping the schema'
Invoke-DrillTool @('filter', 'schema', $raw, (Join-Path $dir 'schema.sql')) | Out-Null
Remove-Item $raw
Write-Done 'schema.sql written'

Write-Step "Writing the app's triggers and policies on auth and storage"
Invoke-SqlToFile 'PROD' (Join-Path $sqlDir 'extras.sql') (Join-Path $dir 'auth-storage-extras.sql') 'Reading the auth and storage extras'
Write-Done 'auth-storage-extras.sql written'

Write-Step 'Dumping the migration history (supabase_migrations)'
$raw = Join-Path $dir 'history.raw.sql'
Invoke-Pg 'PROD' 'pg_dump' @("--dbname=$url", '--schema=supabase_migrations', '--quote-all-identifiers', '--role=postgres', "--file=$raw") 'Dumping the migration history'
Invoke-DrillTool @('filter', 'schema', $raw, (Join-Path $dir 'history.sql')) | Out-Null
Remove-Item $raw
Write-Done 'history.sql written'

Write-Step 'Dumping the data (this is the long part)'
$dataStarted = Get-Date
$raw = Join-Path $dir 'data.raw.sql'
$dataArgs = (Invoke-DrillTool @('pg-args', 'data')) -join '' | ConvertFrom-Json
Invoke-Pg 'PROD' 'pg_dump' (@("--dbname=$url", '--data-only', '--quote-all-identifiers', '--role=postgres', "--file=$raw") + $dataArgs) 'Dumping the data'
Invoke-DrillTool @('filter', 'data', $raw, (Join-Path $dir 'data.sql')) | Out-Null
Remove-Item $raw
Add-Timing $dir 'dump data' $dataStarted (Get-Date)

Write-Step 'Writing the cron jobs (definitions only)'
Invoke-SqlToFile 'PROD' (Join-Path $sqlDir 'cron-jobs.sql') (Join-Path $dir 'cron-jobs.txt') 'Listing the cron jobs'
Invoke-SqlToFile 'PROD' (Join-Path $sqlDir 'cron-restore.sql') (Join-Path $dir 'cron-restore.sql') 'Writing the cron jobs for the copy'
Write-Done 'cron-jobs.txt and cron-restore.sql written'

Write-Step 'Counting production after the dump (counts only)'
Invoke-SqlToFile 'PROD' $counts (Join-Path $dir 'counts-after.txt') 'Counting production'
Write-Done 'counts-after.txt written'

$finished = Get-Date
Add-Timing $dir '1 dump (all)' $started $finished

Write-Step 'Writing the manifest (file sizes and SHA-256, no contents)'
$version = (& pg_dump --version) | Select-Object -First 1
$lines = @(
  "Metalira restore drill dump",
  "started_utc: $($started.ToUniversalTime().ToString('s'))",
  "finished_utc: $($finished.ToUniversalTime().ToString('s'))",
  "pg_dump: $version",
  "production: $prodTarget",
  ''
)
foreach ($name in @('roles.sql', 'schema.sql', 'auth-storage-extras.sql', 'history.sql', 'data.sql', 'cron-restore.sql', 'cron-jobs.txt', 'counts-before.txt', 'counts-after.txt')) {
  $file = Join-Path $dir $name
  $hash = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLowerInvariant()
  $lines += ('{0,-24} {1,14:N0} bytes  sha256 {2}' -f $name, (Get-Item $file).Length, $hash)
}
$lines | Out-File -FilePath (Join-Path $dir 'manifest.txt') -Encoding utf8
$lines | ForEach-Object { Write-Note $_ }

Write-Host ''
Write-Host "Step 1 done. The dump is in $dir" -ForegroundColor Green
Write-Host 'It holds personal data (names, emails, phone numbers; NIN, BVN, bank and RSA PIN stay encrypted). Keep it private and never put it in the repo, email or chat.'
Write-Host 'Next: create the restore project if you have not, set RESTORE_DB_URL, then run .\scripts\restore-drill\2-restore.ps1'
