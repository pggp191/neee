# Installs an NSSM service that starts Docker Compose then PM2.
# ASCII only. Run from an elevated PowerShell after nssm.exe is on PATH.
# Start order: Docker Desktop -> gwen-postgres/gwen-redis healthy -> PM2.
param(
    [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
    [string]$ServiceName = 'GwenPM2',
    [string]$NssmExe = 'nssm'
)

$ErrorActionPreference = 'Stop'

$nssm = Get-Command $NssmExe -ErrorAction SilentlyContinue
if (-not $nssm) {
    Write-Error 'nssm.exe is not on PATH. Install NSSM and re-run.'
    exit 1
}

$pwsh = (Get-Command powershell.exe).Source
$wrapper = Join-Path $RepoRoot 'scripts\start-pm2-service.ps1'
if (-not (Test-Path $wrapper)) {
    Write-Error "Missing $wrapper"
    exit 1
}

$logDir = Join-Path $RepoRoot 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$existing = & $nssm.Source status $ServiceName 2>$null
if ($LASTEXITCODE -eq 0 -and $existing) {
    Write-Host "Service $ServiceName already exists ($existing). Not overwriting."
    exit 0
}

& $nssm.Source install $ServiceName $pwsh
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$args = "-NoProfile -ExecutionPolicy Bypass -File `"$wrapper`""
& $nssm.Source set $ServiceName AppDirectory $RepoRoot
& $nssm.Source set $ServiceName AppParameters $args
& $nssm.Source set $ServiceName DisplayName 'Gwen PM2 (Docker then Fastify)'
& $nssm.Source set $ServiceName Start SERVICE_AUTO_START
& $nssm.Source set $ServiceName DependOnService com.docker.service
& $nssm.Source set $ServiceName AppStdout (Join-Path $logDir 'nssm-pm2.out.log')
& $nssm.Source set $ServiceName AppStderr (Join-Path $logDir 'nssm-pm2.err.log')
& $nssm.Source set $ServiceName AppRotateFiles 1
& $nssm.Source set $ServiceName AppStopMethodConsole 8000
& $nssm.Source set $ServiceName AppStopMethodSkip 6

Write-Host "Installed $ServiceName. Start with: nssm start $ServiceName"
Write-Host 'Docker Desktop must be set to start with Windows. Ollama stays a separate native service.'
Write-Host 'Do not publish :11434 or :9000 on the Cloudflare tunnel.'
exit 0
