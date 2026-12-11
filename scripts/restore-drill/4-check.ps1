# Slice 9.1, backup and restore drill, step 4 of 4 (docs/OPERATIONS.md).
#
# Checks the copy and prints a counts-only report to paste back to Claude:
#   - production (counted just before and just after the dump in step 1) next to the copy:
#     rows in every table of the app's schemas (public, private), auth users and identities,
#     the latest migration and the number of migrations, tables with row-level security on,
#     policies, functions, triggers, Storage buckets and files per bucket, cron jobs;
#   - the tenancy isolation probe on the copy (sql/isolation-probe.sql, rolled back);
#   - Storage files per bucket through the API on both sides, when the step 3 variables are set;
#   - the time each step took.
# No row data and no personal data: table and bucket names, versions and whole numbers only.
# The report is also saved as check-report.txt in the drill folder.
#
# Needs: $env:PROD_DB_URL (only to compare, never connected to), $env:RESTORE_DB_URL and
# $env:RESTORE_DB_PASSWORD. It runs the production guard and checks the copy's restore-drill
# marker before anything else, so the probe (which writes and rolls back) only ever runs on the
# copy. It never connects to production's database (production's counts come from step 1); with
# the Storage variables set it lists production's files read-only.
# Run from the repo folder:  .\scripts\restore-drill\4-check.ps1

. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host 'Metalira restore drill, step 4: check the copy' -ForegroundColor White

Write-Step 'Checking the tools and the counts from step 1'
Assert-Env @('PROD_DB_URL', 'RESTORE_DB_URL', 'RESTORE_DB_PASSWORD')
Assert-Node
Assert-PgTool 'psql'
$dir = Get-DrillDir
$before = Join-Path $dir 'counts-before.txt'
$after = Join-Path $dir 'counts-after.txt'
Assert-File $before 'Run step 1 (1-dump.ps1) first.'
Assert-File $after 'Run step 1 (1-dump.ps1) first.'
Invoke-DrillTool @('guard-db') | Out-Null
Assert-Connection
if (-not (Test-Marker 'RESTORE')) {
  Stop-Drill 'RESTORE_DB_URL has no restore-drill marker: it is not the restored copy. Nothing was run.'
}
Write-Done 'RESTORE_DB_URL is the marked restore-drill copy'

$started = Get-Date
$report = New-Object System.Collections.Generic.List[string]
$report.Add('Metalira restore drill: check report (counts only)')
$report.Add("Checked (UTC): $((Get-Date).ToUniversalTime().ToString('s'))")
$report.Add("Copy: restore project, $(Invoke-DrillTool @('describe-db', 'RESTORE_DB_URL'))")
$report.Add('')

Write-Step 'Counting the copy'
$copy = Join-Path $dir 'counts-copy.txt'
Invoke-SqlToFile 'RESTORE' (Join-Path $PSScriptRoot 'counts.sql') $copy 'Counting the copy'
$comparison = & node $script:TsxCli $script:DrillTool 'compare' $before $after $copy
$compareCode = $LASTEXITCODE
if ($compareCode -ne 0 -and $compareCode -ne 2) { Stop-Drill 'Comparing the counts failed.' }
$report.Add('== Counts: production at the dump vs the copy ==')
$comparison | ForEach-Object { $report.Add($_) }
$report.Add('')

Write-Step 'Tenancy isolation probe on the copy (rolled back)'
$probe = Join-Path $dir 'isolation-probe.txt'
Invoke-SqlToFile 'RESTORE' (Join-Path (Join-Path $PSScriptRoot 'sql') 'isolation-probe.sql') $probe 'The isolation probe'
$report.Add('== Isolation probe on the copy ==')
Get-Content $probe | Where-Object { $_.Trim() } | ForEach-Object { $report.Add($_) }
$report.Add('')

$storageVars = @('PROD_API_URL', 'PROD_SECRET_KEY', 'RESTORE_API_URL', 'RESTORE_SECRET_KEY')
if (@($storageVars | Where-Object { -not [Environment]::GetEnvironmentVariable($_) }).Count -eq 0) {
  Write-Step 'Counting Storage files through the API on both sides'
  $storage = & node $script:TsxCli $script:StorageTool 'count'
  $report.Add('== Storage files through the API ==')
  $storage | ForEach-Object { $report.Add($_) }
} else {
  $report.Add('== Storage files through the API: not counted (set the four Storage variables to include it) ==')
}
$report.Add('')

Add-Timing $dir '4 check' $started (Get-Date)
$report.Add('== Timings (drill-timings.csv) ==')
Get-Content (Join-Path $dir 'drill-timings.csv') | ForEach-Object { $report.Add($_) }

$reportFile = Join-Path $dir 'check-report.txt'
$report | Out-File -FilePath $reportFile -Encoding utf8
Write-Host ''
Write-Host '----- copy from here -----'
$report | ForEach-Object { Write-Host $_ }
Write-Host '----- to here -----'
Write-Host ''
Write-Host "Saved as $reportFile. Paste the part between the lines to Claude." -ForegroundColor Green
Write-Host 'Then clean up (docs/OPERATIONS.md, "Clean up"): pause or delete the restore project and delete or lock away the dump.'
