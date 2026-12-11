# Slice 9.1, backup and restore drill, step 5 (docs/OPERATIONS.md, "Check the saved key").
#
# Checks that the personal data key you saved in your password manager is the one production
# uses: it reads ONE encrypted value (a bank account number, NIN or RSA PIN) from the RESTORE
# copy, read-only, and tries to decrypt it with the app's own code (verify-key.ts). It prints only
# "Key works: yes" or "Key works: no (<reason>)". The key is typed hidden, kept in memory only,
# and handed to Node on standard input: never shown, saved, logged or put on a command line.
# Neither the value nor the decrypted text is ever printed.
#
# Refuses to run when RESTORE_DB_URL names production's database (same guard as step 2).
#
# Needs: $env:RESTORE_DB_URL, $env:RESTORE_DB_PASSWORD and $env:PROD_DB_URL (only to compare;
# never connected to).
# Run from the repo folder:  .\scripts\restore-drill\5-verify-key.ps1

. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host 'Metalira restore drill: check the saved encryption key against the copy' -ForegroundColor White

Write-Step 'Checking the variables'
Assert-Env @('PROD_DB_URL', 'RESTORE_DB_URL', 'RESTORE_DB_PASSWORD')
Assert-Node
$dir = Get-DrillDir
Invoke-DrillTool @('guard-db') | Out-Null
Assert-Connection
if (-not (Test-Marker 'RESTORE')) {
  Stop-Drill 'RESTORE_DB_URL has no restore-drill marker: it is not the restored copy.'
}
Write-Done 'The copy is not production, and carries the restore-drill marker'

Write-Step 'Your saved key'
$secure = Read-Host 'Paste the key from your password manager (44 characters, hidden)' -AsSecureString
$started = Get-Date
$verifier = [System.IO.Path]::Combine($PSScriptRoot, 'verify-key.ts')
# The database password goes in PGPASSWORD for this one call only; the key goes on stdin.
$env:PGPASSWORD = $env:RESTORE_DB_PASSWORD
try {
  $result = [System.Net.NetworkCredential]::new('', $secure).Password | & node $script:TsxCli $verifier
  $code = $LASTEXITCODE
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
$secure.Dispose()
Remove-Variable secure
Add-Timing $dir '5 key check' $started (Get-Date)

Write-Host ''
$result | ForEach-Object { Write-Host $_ }
if ($code -eq 0) {
  Write-Host 'The saved key is the key production uses. Keep it safe; a restore is readable with it.' -ForegroundColor Green
} elseif ($code -eq 3) {
  Write-Host 'The saved key does not open the restored data. Tell Claude; the planned key change (slice 9.0b) puts a new key in place and in your password manager.' -ForegroundColor Yellow
} else {
  Stop-Drill 'The key check could not run (see the message above).'
}
