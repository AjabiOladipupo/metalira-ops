# Slice 9.1, backup and restore drill, step 3 of 4 (docs/OPERATIONS.md).
#
# Copies every Storage file from production's buckets to the same bucket and path in the
# restore project, through the Storage API (storage-copy.ts), then counts the files on both
# sides. Production is only read (list and download); the copy gets uploads with upsert, so
# running this again is safe. The database restore (step 2) already brought the buckets and
# the files' metadata; this step brings the files themselves.
#
# Needs: $env:PROD_API_URL, $env:PROD_SECRET_KEY, $env:RESTORE_API_URL, $env:RESTORE_SECRET_KEY
# (each project's URL and secret key, from Project Settings > API Keys). They are never printed.
# Run from the repo folder:  .\scripts\restore-drill\3-storage-copy.ps1

. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host 'Metalira restore drill, step 3: copy the Storage files' -ForegroundColor White

Write-Step 'Checking the tools and the variables'
Assert-Env @('PROD_API_URL', 'PROD_SECRET_KEY', 'RESTORE_API_URL', 'RESTORE_SECRET_KEY')
Assert-Node
$dir = Get-DrillDir
Invoke-DrillTool @('guard-storage') | Out-Null
Write-Done 'The restore project is not production'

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
