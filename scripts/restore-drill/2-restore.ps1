# Slice 9.1, backup and restore drill, step 2 of 4 (docs/OPERATIONS.md).
#
# Restores the dump from step 1 into the separate RESTORE project, in one transaction, and
# times it. In the same transaction it labels the copy (sql/marker.sql: a `restore_drill`
# schema and a private `restore-drill-marker` bucket, which steps 3, 4 and 5 require and
# production never has) and turns off everything on the copy that could send email,
# call a production URL or touch a real user: each pg_cron job is scheduled again and set
# inactive in the same statement (cron-restore.sql from step 1), then
# sql/disable-side-effects.sql turns off any job still active, disables every trigger that
# sends HTTP (directly or through other functions) and blanks the auth.users email and phone
# tokens. Nothing is committed until all of it has run, so no job ever runs on the copy.
#
# Guards (any one stops the script before it writes anything):
#   1. RESTORE_DB_URL must name a project, none of its refs may be production's, and its host
#      must not be PROD_DB_URL's host (one exception: Supabase's shared Session pooler host,
#      accepted only when the two strings name two different projects).
#   2. The restore database must not already hold the app (public.organisations): production
#      always does, and a restore goes only into a new, empty project.
#   3. You type the restore project's ref, shown on screen, to confirm.
#
# Needs: $env:PROD_DB_URL (only to compare, never connected to here), $env:RESTORE_DB_URL and
# $env:RESTORE_DB_PASSWORD (set by 0-set-variables.ps1).
# Run from the repo folder:  .\scripts\restore-drill\2-restore.ps1

param(
  # For a rehearsal script only: the ref you would type at the prompt.
  [string]$ConfirmRef = ''
)

. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host 'Metalira restore drill, step 2: restore into the separate restore project' -ForegroundColor White

Write-Step 'Checking the tools and the dump'
Assert-Env @('PROD_DB_URL', 'RESTORE_DB_URL', 'RESTORE_DB_PASSWORD')
Assert-Node
Assert-PgTool 'psql'
$dir = Get-DrillDir
foreach ($name in @('roles.sql', 'schema.sql', 'auth-storage-extras.sql', 'history.sql', 'data.sql', 'cron-restore.sql')) {
  Assert-File (Join-Path $dir $name) 'Run step 1 (1-dump.ps1) first.'
}
Write-Done "Dump folder: $dir"

Write-Step 'Guard 1: the restore project is not production'
Invoke-DrillTool @('guard-db') | Out-Null
Assert-Connection
$restoreTarget = Invoke-DrillTool @('describe-db', 'RESTORE_DB_URL')
Write-Done "Restore project: $restoreTarget"

Write-Step 'Guard 2: the restore project is empty'
$url = $env:RESTORE_DB_URL
$hasApp = Invoke-SqlValue 'RESTORE' "select (to_regclass('public.organisations') is not null or to_regclass('restore_drill.marker') is not null)::text" 'Connecting to the restore project'
if ($hasApp -ne 'false') {
  Stop-Drill 'The restore database already holds the app (public.organisations exists). Restore only into a new, empty project: delete the restore project and create a fresh one (docs/OPERATIONS.md, "Run it again").'
}
Write-Done 'Empty: no app tables yet'

Write-Step 'Guard 3: confirm the target'
$ref = Invoke-DrillTool @('ref-of', 'RESTORE_DB_URL')
$typed = if ($ConfirmRef) { $ConfirmRef } else { Read-Host "Type the restore project's ref ($ref) to restore into it" }
if ($typed.Trim() -ne $ref) {
  Stop-Drill 'The ref you typed does not match the restore project. Nothing was changed.'
}

Write-Step 'Restoring (one transaction: roles, schema, auth and storage extras, migration history, data, marker, cron jobs off, side effects off)'
$started = Get-Date
$sql = Join-Path $PSScriptRoot 'sql'
$disable = Join-Path $sql 'disable-side-effects.sql'
Invoke-Pg 'RESTORE' 'psql' @(
  '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-v', 'SHOW_CONTEXT=never',
  '--single-transaction', "--dbname=$url",
  '-o', (Join-Path $dir 'restore-output.txt'),
  '-c', 'set statement_timeout = 0',
  '-f', (Join-Path $dir 'roles.sql'),
  '-f', (Join-Path $dir 'schema.sql'),
  '-f', (Join-Path $dir 'auth-storage-extras.sql'),
  '-f', (Join-Path $dir 'history.sql'),
  '-f', (Join-Path $sql 'always-triggers-off.sql'),
  '-c', 'set session_replication_role = replica',
  '-f', (Join-Path $dir 'data.sql'),
  '-c', 'set session_replication_role = origin',
  '-f', (Join-Path $sql 'always-triggers-on.sql'),
  '-f', (Join-Path $sql 'request-gate.sql'),
  '-f', (Join-Path $sql 'marker.sql'),
  '-f', (Join-Path $dir 'cron-restore.sql'),
  '-f', $disable
) 'The restore (it was rolled back as a whole; the restore project is still empty)'
$finished = Get-Date
Add-Timing $dir '2 restore' $started $finished

Write-Step 'Checking the copy: no cron job active, marker present'
$active = Invoke-SqlValue 'RESTORE' "select case when to_regclass('cron.job') is null then 0 else (select count(*) from cron.job where active) end" 'Reading cron.job on the copy'
if ($active -ne '0') {
  Stop-Drill "A cron job is still active on the copy. Pause the restore project now (Project Settings > General > Pause project) and tell Claude."
}
Write-Done 'No cron job active on the copy'
if (-not (Test-Marker 'RESTORE')) { Stop-Drill 'The restore-drill marker is missing on the copy. Tell Claude.' }
Write-Done 'Marker present: the copy is labelled as a restore-drill copy'

Write-Step 'What the restore turned off on the copy'
$log = Join-Path $dir 'side-effects-off.txt'
Invoke-SqlToFile 'RESTORE' (Join-Path $sql 'side-effects-report.sql') $log 'Reading what was turned off'
Get-Content $log | Where-Object { $_.Trim() } | ForEach-Object { Write-Note $_ }

Write-Host ''
Write-Host 'Step 2 done. The restore project now holds the copy.' -ForegroundColor Green
Write-Host 'Next: check your saved key with .\scripts\restore-drill\5-verify-key.ps1, then set the Storage variables and run .\scripts\restore-drill\3-storage-copy.ps1'
