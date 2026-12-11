# Slice 9.1, backup and restore drill, step 0 (docs/OPERATIONS.md): sets the drill's variables
# for THIS PowerShell window only, without the passwords or keys ever appearing on screen or in
# PowerShell's command history (typing $env:X = "..." would save the secret in the history file).
#
# For each project it asks for:
#   - the Session pooler connection string exactly as Supabase shows it, still containing
#     [YOUR-PASSWORD] (not secret), then the database password (hidden as you type); the script
#     puts the password in, encoded so special characters work;
#   - the project URL (not secret) and a secret key (hidden as you type), for the Storage copy.
# Press Enter at any question to skip it (for example the Storage ones before step 3).
# Everything is forgotten when you close the window.
#
# Run from the repo folder:  .\scripts\restore-drill\0-set-variables.ps1

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Read-Secret([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  return [System.Net.NetworkCredential]::new('', $secure).Password
}

function Set-DbUrl([string]$Name, [string]$Label) {
  $template = (Read-Host "$Label Session pooler connection string, as copied (with [YOUR-PASSWORD]); Enter to skip").Trim()
  if (-not $template) { return }
  if ($template -notmatch '^postgres(ql)?://') {
    Write-Host '    That is not a postgresql:// connection string. Skipped.' -ForegroundColor Yellow
    return
  }
  if ($template -notmatch '\[YOUR-PASSWORD\]') {
    Write-Host '    Paste the string as Supabase shows it, still containing [YOUR-PASSWORD]. Skipped.' -ForegroundColor Yellow
    return
  }
  $password = Read-Secret "$Label database password (hidden)"
  if (-not $password) { Write-Host '    No password typed. Skipped.' -ForegroundColor Yellow; return }
  [Environment]::SetEnvironmentVariable($Name, $template.Replace('[YOUR-PASSWORD]', [Uri]::EscapeDataString($password)), 'Process')
  Write-Host "    $Name set." -ForegroundColor Green
}

function Set-Api([string]$UrlName, [string]$KeyName, [string]$Label) {
  $apiUrl = (Read-Host "$Label project URL (https://....supabase.co); Enter to skip").Trim()
  if (-not $apiUrl) { return }
  if ($apiUrl -notmatch '^https://') {
    Write-Host '    That is not an https:// project URL. Skipped.' -ForegroundColor Yellow
    return
  }
  $key = Read-Secret "$Label secret key (sb_secret_..., hidden)"
  if (-not $key) { Write-Host '    No key typed. Skipped.' -ForegroundColor Yellow; return }
  [Environment]::SetEnvironmentVariable($UrlName, $apiUrl.TrimEnd('/'), 'Process')
  [Environment]::SetEnvironmentVariable($KeyName, $key, 'Process')
  Write-Host "    $UrlName and $KeyName set." -ForegroundColor Green
}

Write-Host 'Metalira restore drill: set the variables for this window' -ForegroundColor White
Write-Host 'Nothing you type for a password or key is shown or saved. Press Enter to skip a question.'
Write-Host ''
Set-DbUrl 'PROD_DB_URL' 'PRODUCTION'
Set-DbUrl 'RESTORE_DB_URL' 'RESTORE project'
Set-Api 'PROD_API_URL' 'PROD_SECRET_KEY' 'PRODUCTION'
Set-Api 'RESTORE_API_URL' 'RESTORE_SECRET_KEY' 'RESTORE project'

$drillDir = (Read-Host "Private drill folder (Enter for $(Join-Path $HOME 'metalira-drill'))").Trim()
if ($drillDir) { $env:DRILL_DIR = $drillDir }

Write-Host ''
Write-Host 'Set in this window:'
foreach ($name in @('PROD_DB_URL', 'RESTORE_DB_URL', 'PROD_API_URL', 'PROD_SECRET_KEY', 'RESTORE_API_URL', 'RESTORE_SECRET_KEY', 'DRILL_DIR')) {
  $state = if ([Environment]::GetEnvironmentVariable($name)) { 'set' } else { 'not set' }
  Write-Host ('    {0,-20} {1}' -f $name, $state)
}
Write-Host 'Close this window when the drill is done; the values go with it.'
