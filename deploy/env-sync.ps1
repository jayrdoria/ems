<#
  Keep the production settings in sync between your PC and the app server, in one command.
  Secrets never go through GitHub: deploy\.env is ignored by git and by Docker builds.

    .\deploy\env-sync.ps1 push   # upload deploy\.env: shows the changed setting names, asks, then
                                 # the server checks it, keeps a backup, installs it and restarts
    .\deploy\env-sync.ps1 pull   # download the server's /opt/ems/.env into deploy\.env (old copy kept)
    .\deploy\env-sync.ps1 diff   # only show which settings differ (names, never values)
    .\deploy\env-sync.ps1 private  # upload private\*.json (real pairs + brands) to /opt/ems/private

  If Windows blocks the script, run it as:
    powershell -ExecutionPolicy Bypass -File .\deploy\env-sync.ps1 push
  You type your SSH key passphrase (if asked) and the emsadmin password (for sudo).
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet("push", "pull", "diff", "private")][string]$Action,
  [string]$Server = "ems-app"
)
$ErrorActionPreference = "Stop"
$EnvFile = Join-Path $PSScriptRoot ".env"
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Convert-ToLf([string]$Path) {
  # Linux needs LF line endings; Windows editors may add CR. Written without a BOM.
  $text = [IO.File]::ReadAllText($Path) -replace "`r`n", "`n"
  [IO.File]::WriteAllText($Path, $text, (New-Object Text.UTF8Encoding($false)))
}

function Invoke-Checked([string]$What, [scriptblock]$Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)." }
}

function Test-Locally {
  # Optional: the same check the server runs, using the local dev container (if it is running).
  Push-Location $RepoRoot
  try {
    $app = docker compose ps -q app 2>$null
    if (-not $app) {
      Write-Host "Local check skipped (local stack not running); the server checks it anyway." -ForegroundColor Yellow
      return
    }
    Write-Host "Checking deploy\.env locally (pnpm check:deploy)..."
    docker compose exec -T app sh -c "set -a; . /app/deploy/.env; set +a; pnpm -s check:deploy"
    if ($LASTEXITCODE -ne 0) { throw "deploy\.env does not pass the deploy check: fix the ERROR lines above first." }
  } finally { Pop-Location }
}

switch ($Action) {
  "push" {
    if (-not (Test-Path $EnvFile)) { throw "$EnvFile not found. Run '.\deploy\env-sync.ps1 pull' first." }
    Convert-ToLf $EnvFile
    Test-Locally
    Write-Host "Uploading to $Server..."
    Invoke-Checked "Upload" { scp -q $EnvFile "${Server}:.ems-env.new" }
    try {
      # -t: so sudo can ask for the emsadmin password and env-apply can ask for confirmation.
      Invoke-Checked "Apply on the server" { ssh -t $Server 'sudo /opt/ems/bin/ems env-apply ~/.ems-env.new' }
    } finally {
      # Never leave a copy of the settings in the home folder, even when applying failed.
      ssh $Server 'rm -f ~/.ems-env.new' | Out-Null
    }
  }
  "diff" {
    if (-not (Test-Path $EnvFile)) { throw "$EnvFile not found." }
    Convert-ToLf $EnvFile
    Invoke-Checked "Upload" { scp -q $EnvFile "${Server}:.ems-env.compare" }
    try {
      Invoke-Checked "Compare" { ssh -t $Server 'sudo /opt/ems/bin/ems env-diff ~/.ems-env.compare' }
    } finally { ssh $Server 'rm -f ~/.ems-env.compare' | Out-Null }
  }
  "private" {
    $files = Get-ChildItem (Join-Path $RepoRoot "private") -Filter *.json -ErrorAction SilentlyContinue
    if (-not $files) { throw "No private\*.json files found (pairs.production.json, brands.production.json)." }
    foreach ($f in $files) { Convert-ToLf $f.FullName }
    Write-Host "Uploading $($files.Name -join ', ') to $Server..."
    Invoke-Checked "Prepare" { ssh $Server 'rm -rf ~/.ems-private && mkdir -m 700 ~/.ems-private' }
    try {
      Invoke-Checked "Upload" { scp -q $files.FullName "${Server}:.ems-private/" }
      Invoke-Checked "Install on the server" { ssh -t $Server 'sudo /opt/ems/bin/ems private-apply ~/.ems-private' }
    } finally { ssh $Server 'rm -rf ~/.ems-private' | Out-Null }
  }
  "pull" {
    Invoke-Checked "Export on the server" { ssh -t $Server 'sudo /opt/ems/bin/ems env-export' }
    if (Test-Path $EnvFile) {
      $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
      Copy-Item $EnvFile "$EnvFile.bak-$stamp"
      Write-Host "Previous local copy kept as deploy\.env.bak-$stamp"
    }
    try {
      Invoke-Checked "Download" { scp -q "${Server}:.ems-env.export" $EnvFile }
    } finally { ssh $Server 'rm -f ~/.ems-env.export' | Out-Null }
    Convert-ToLf $EnvFile
    Write-Host "deploy\.env now matches the server." -ForegroundColor Green
  }
}
