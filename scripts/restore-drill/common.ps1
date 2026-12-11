# Slice 9.1, backup and restore drill: helpers shared by the four numbered scripts.
# docs/OPERATIONS.md explains the drill step by step. Dot-sourced, never run on its own.
#
# Secrets (database connection strings with their passwords, the two projects' secret keys) are
# read from environment variables the owner sets in the PowerShell window. Nothing here prints,
# logs or writes them to a file.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:RepoRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($PSScriptRoot, '..', '..'))
$script:DrillTool = [System.IO.Path]::Combine($PSScriptRoot, 'drill.ts')
$script:StorageTool = [System.IO.Path]::Combine($PSScriptRoot, 'storage-copy.ts')
$script:TsxCli = [System.IO.Path]::Combine($script:RepoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')

# libpq settings for every pg_dump, pg_dumpall and psql call: TLS required (Supabase supports
# it on the Session pooler), UTF-8, and a name that shows up in Supabase's connection list.
if (-not $env:PGSSLMODE) { $env:PGSSLMODE = 'require' }
$env:PGCLIENTENCODING = 'UTF8'
$env:PGAPPNAME = 'metalira-restore-drill'

function Write-Step([string]$Text) {
  Write-Host ''
  Write-Host "==> $Text" -ForegroundColor Cyan
}

function Write-Done([string]$Text) {
  Write-Host "    $Text" -ForegroundColor Green
}

function Write-Note([string]$Text) {
  Write-Host "    $Text"
}

function Stop-Drill([string]$Text) {
  Write-Host ''
  Write-Host "STOPPED: $Text" -ForegroundColor Red
  exit 1
}

# Each named variable must be set in this window. Only the names are ever printed.
function Assert-Env([string[]]$Names) {
  $missing = @($Names | Where-Object { -not [Environment]::GetEnvironmentVariable($_) })
  if ($missing.Count -gt 0) {
    Stop-Drill ("Set these in this PowerShell window first (run .\scripts\restore-drill\0-set-variables.ps1): " + ($missing -join ', '))
  }
}

# PostgreSQL 17 or newer command-line tools on PATH (Supabase runs Postgres 17).
function Assert-PgTool([string]$Name) {
  $command = Get-Command $Name -ErrorAction SilentlyContinue
  if (-not $command) {
    Stop-Drill "$Name was not found. Install the PostgreSQL 17 command-line tools and add their bin folder to PATH (docs/OPERATIONS.md, 'Before you start')."
  }
  $version = (& $Name --version) | Select-Object -First 1
  if ($version -notmatch '(\d+)(\.\d+)?') { Stop-Drill "Could not read the version of $Name." }
  if ([int]$Matches[1] -lt 17) {
    Stop-Drill "$Name is version $($Matches[1]). The drill needs version 17 or newer: $version"
  }
  Write-Note "$version"
}

function Assert-Node {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Stop-Drill 'Node.js was not found. Install Node 24 (docs/OPERATIONS.md, "Before you start").'
  }
  if (-not (Test-Path $script:TsxCli)) {
    Stop-Drill "The repo's packages are not installed. In the repo folder run: pnpm install"
  }
}

# Runs the drill tool (drill.ts) and returns its output lines; stops on a refusal.
function Invoke-DrillTool([string[]]$Arguments) {
  $output = & node $script:TsxCli $script:DrillTool @Arguments
  if ($LASTEXITCODE -ne 0) { Stop-Drill "The drill tool refused or failed (see the message above)." }
  return $output
}

# Runs a native command (pg_dump, psql, node ...) and stops when it fails.
function Invoke-Native([string]$Name, [string[]]$Arguments, [string]$What) {
  & $Name @Arguments
  if ($LASTEXITCODE -ne 0) { Stop-Drill "$What failed (exit code $LASTEXITCODE). Nothing secret was printed; read the error above." }
}

# The private folder that holds the dump: $env:DRILL_DIR, or <your home>\metalira-drill.
# It must be outside the repository (the dump holds personal data).
function Get-DrillDir {
  $dir = if ($env:DRILL_DIR) { $env:DRILL_DIR } else { Join-Path $HOME 'metalira-drill' }
  $full = [System.IO.Path]::GetFullPath($dir)
  Invoke-DrillTool @('check-dir', $full, $script:RepoRoot) | Out-Null
  if (-not (Test-Path $full)) { New-Item -ItemType Directory -Path $full | Out-Null }
  return $full
}

function Assert-File([string]$Path, [string]$Hint) {
  if (-not (Test-Path $Path)) { Stop-Drill "Missing $Path. $Hint" }
}

# Appends one line to drill-timings.csv in the drill folder and prints the time taken.
function Add-Timing([string]$Dir, [string]$Step, [datetime]$Start, [datetime]$End) {
  $file = Join-Path $Dir 'drill-timings.csv'
  if (-not (Test-Path $file)) {
    'step,started_utc,finished_utc,seconds' | Out-File -FilePath $file -Encoding utf8
  }
  $seconds = [math]::Round(($End - $Start).TotalSeconds)
  ('{0},{1},{2},{3}' -f $Step, $Start.ToUniversalTime().ToString('s'), $End.ToUniversalTime().ToString('s'), $seconds) |
    Out-File -FilePath $file -Encoding utf8 -Append
  $pretty = Invoke-DrillTool @('duration', [string]$seconds)
  Write-Done "$Step took $pretty"
}

# Runs a read-only SQL file with psql and writes its rows to a file (no headers, one column).
function Invoke-SqlToFile([string]$UrlVar, [string]$SqlFile, [string]$OutFile, [string]$What) {
  $url = [Environment]::GetEnvironmentVariable($UrlVar)
  Invoke-Native 'psql' @('-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', "--dbname=$url", '-f', $SqlFile, '-o', $OutFile) $What
}
