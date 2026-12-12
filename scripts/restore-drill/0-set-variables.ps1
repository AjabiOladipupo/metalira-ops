# Slice 9.1, backup and restore drill, step 0 (docs/OPERATIONS.md): sets the drill's variables
# for THIS PowerShell window only, without the passwords or keys ever appearing on screen or in
# PowerShell's command history (typing $env:X = "..." would save the secret in the history file).
#
# For each project it asks for:
#   - the Session pooler connection string as Supabase shows it (with its placeholder, e.g.
#     [YOUR-PASSWORD] or [YOUR-DATABASE-PASSWORD]; a real password in it is dropped, never kept),
#     then the database password (hidden as you type). The string is
#     kept WITHOUT the password (PROD_DB_URL, RESTORE_DB_URL) and the password apart
#     (PROD_DB_PASSWORD, RESTORE_DB_PASSWORD); the scripts hand it to each pg_dump or psql call
#     in PGPASSWORD for that call only, so it is never on a process command line;
#   - the project URL (not secret) and a secret key (hidden as you type), for the Storage copy;
#   - the file(s) of Supabase's CA certificate you downloaded (Database settings > SSL
#     configuration), so every connection checks the server's certificate (verify-full).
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

function Set-DbUrl([string]$Name, [string]$PasswordName, [string]$Label) {
  $template = (Read-Host "$Label Session pooler connection string, as copied; Enter to skip").Trim()
  if (-not $template) { return }
  # scheme, user (postgres.<ref>), optional :password-or-placeholder, then @host:port/db
  $m = [regex]::Match($template, '^(postgres(?:ql)?://)([^:@/\s]+)(?::([^@]*))?@(\S+)$')
  if (-not $m.Success) {
    Write-Host '    That is not a postgresql:// connection string. Skipped.' -ForegroundColor Yellow
    return
  }
  $scheme = $m.Groups[1].Value
  $user = $m.Groups[2].Value
  $secretPart = $m.Groups[3].Value
  $rest = $m.Groups[4].Value
  if ($rest -match '^db\.[a-z0-9]+\.supabase\.co') {
    Write-Host '    That is the Direct connection (it needs IPv6). In Supabase use Connect > Connection string > Method: Session pooler. Skipped.' -ForegroundColor Yellow
    return
  }
  # Supabase shows a placeholder such as [YOUR-PASSWORD] or [YOUR-DATABASE-PASSWORD]; anything
  # else there is a real password, which is dropped here and never kept in the string.
  if ($secretPart -and $secretPart -notmatch '^\[[A-Z0-9_-]+\]$') {
    Write-Host '    The string held a password. It was removed and not kept. Type the password at the next question; if you pasted it anywhere else, reset it in Supabase.' -ForegroundColor Yellow
  }
  $secretPart = $null
  $m = $null
  $password = Read-Secret "$Label database password (hidden)"
  if (-not $password) { Write-Host '    No password typed. Skipped.' -ForegroundColor Yellow; return }
  $url = "$scheme$user@$rest"
  [Environment]::SetEnvironmentVariable($Name, $url, 'Process')
  [Environment]::SetEnvironmentVariable($PasswordName, $password, 'Process')
  Write-Host "    $Name and $PasswordName set." -ForegroundColor Green
}

function Set-CaFile {
  $default = [System.IO.Path]::Combine($HOME, 'Downloads', 'prod-ca-2021.crt')
  $paths = New-Object System.Collections.Generic.List[string]
  foreach ($label in @('PRODUCTION', 'RESTORE project')) {
    $path = (Read-Host "$label's CA certificate file (Enter for $default)").Trim().Trim('"')
    if (-not $path) { $path = $default }
    if (-not (Test-Path $path) -or -not ((Get-Content -Raw $path) -match 'BEGIN CERTIFICATE')) {
      Write-Host "    $path is not a certificate file. Download it again (docs/OPERATIONS.md, 'Supabase's certificate'). CA not set." -ForegroundColor Yellow
      return
    }
    $paths.Add($path)
  }
  $bundle = [System.IO.Path]::Combine($HOME, 'metalira-drill-ca.pem')
  ($paths | Select-Object -Unique | ForEach-Object { Get-Content -Raw $_ }) -join "`n" | Out-File -FilePath $bundle -Encoding ascii
  $env:DRILL_CA_FILE = $bundle
  $env:PGSSLROOTCERT = $bundle
  $env:PGSSLMODE = 'verify-full'
  Write-Host "    DRILL_CA_FILE set (public certificates only: $bundle)." -ForegroundColor Green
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
Set-DbUrl 'PROD_DB_URL' 'PROD_DB_PASSWORD' 'PRODUCTION'
Set-DbUrl 'RESTORE_DB_URL' 'RESTORE_DB_PASSWORD' 'RESTORE project'
Set-CaFile
Set-Api 'PROD_API_URL' 'PROD_SECRET_KEY' 'PRODUCTION'
Set-Api 'RESTORE_API_URL' 'RESTORE_SECRET_KEY' 'RESTORE project'

$drillDir = (Read-Host "Private drill folder (Enter for $(Join-Path $HOME 'metalira-drill'))").Trim()
if ($drillDir) { $env:DRILL_DIR = $drillDir }

Write-Host ''
Write-Host 'Set in this window:'
foreach ($name in @('PROD_DB_URL', 'PROD_DB_PASSWORD', 'RESTORE_DB_URL', 'RESTORE_DB_PASSWORD', 'DRILL_CA_FILE', 'PROD_API_URL', 'PROD_SECRET_KEY', 'RESTORE_API_URL', 'RESTORE_SECRET_KEY', 'DRILL_DIR')) {
  $state = if ([Environment]::GetEnvironmentVariable($name)) { 'set' } else { 'not set' }
  Write-Host ('    {0,-20} {1}' -f $name, $state)
}
Write-Host 'Close this window when the drill is done; the values go with it.'
