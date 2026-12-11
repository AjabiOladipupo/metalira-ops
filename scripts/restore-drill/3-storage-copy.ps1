# Slice 9.1, backup and restore drill, step 3 of 4 (docs/OPERATIONS.md).
#
# Copies every Storage file from production's buckets to the same bucket and path in the
# restore project, through the Storage API (storage-copy.ts), then counts the files on both
# sides. Production is only read (list and download); the copy gets uploads with upsert, so
# running this again is safe. The database restore (step 2) already brought the buckets and
# the files' metadata; this step brings the files themselves.
#
# Needs: $env:PROD_API_URL, $env:PROD_SECRET_KEY, $env:RESTORE_API_URL, $env:RESTORE_SECRET_KEY
# (each project's URL and secret key), and $env:PROD_DB_URL and $env:RESTORE_DB_URL to tie each
# URL to its own project. Set by 0-set-variables.ps1; never printed.
#
# Guards: each project URL must name the same project as its own database string, the two must
# be different projects, and the destination's Storage must show the restore-drill marker bucket
# (made by step 2) while the source's doesn't. Swapped variables are refused.
# Run from the repo folder:  .\scripts\restore-drill\3-storage-copy.ps1

. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host 'Metalira restore drill, step 3: copy the Storage files' -ForegroundColor White

Write-Step 'Checking the tools and the variables'
Assert-Env @('PROD_DB_URL', 'RESTORE_DB_URL', 'PROD_API_URL', 'PROD_SECRET_KEY', 'RESTORE_API_URL', 'RESTORE_SECRET_KEY')
Assert-Node
$dir = Get-DrillDir
Invoke-DrillTool @('guard-storage') | Out-Null
Write-Done 'Each project URL belongs to its own database, and the two are different projects'
Write-Note 'The copy also checks the marker bucket: destination marked, source not.'

Write-Step 'Copying (counts per bucket; file paths never printed)'
$started = Get-Date
& node $script:TsxCli $script:StorageTool 'copy' $dir
$code = $LASTEXITCODE
$finished = Get-Date
Add-Timing $dir '3 storage copy' $started $finished
if ($code -eq 2) {
  Stop-Drill 'Some files did not copy, or the counts differ. Run this step again; if it repeats, send Claude the counts above (not the failures file).'
}
if ($code -ne 0) { Stop-Drill 'The Storage copy failed (see the message above).' }

Write-Host ''
Write-Host 'Step 3 done. Every Storage file is on the copy.' -ForegroundColor Green
Write-Host 'Next: run .\scripts\restore-drill\4-check.ps1 and paste its output to Claude.'
