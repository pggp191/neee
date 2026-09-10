# Starts Docker Compose, waits until gwen-postgres and gwen-redis are healthy,
# then runs PM2 in the foreground for NSSM. ASCII only.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

New-Item -ItemType Directory -Force -Path (Join-Path $Root 'logs') | Out-Null

docker compose up -d
if ($LASTEXITCODE -ne 0) {
    Write-Error 'docker compose up -d failed. Start Docker Desktop first.'
    exit 1
}

$deadline = (Get-Date).AddMinutes(2)
$pg = ''
$rd = ''
do {
    $pg = docker inspect --format '{{.State.Health.Status}}' gwen-postgres 2>$null
    $rd = docker inspect --format '{{.State.Health.Status}}' gwen-redis 2>$null
    if ($pg -eq 'healthy' -and $rd -eq 'healthy') { break }
    Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)

if ($pg -ne 'healthy' -or $rd -ne 'healthy') {
    Write-Error 'gwen-postgres or gwen-redis is not healthy. Refusing to start PM2.'
    exit 1
}

$pm2 = Get-Command pm2 -ErrorAction SilentlyContinue
if (-not $pm2) {
    Write-Error 'pm2 is not on PATH. Install it with npm i -g pm2.'
    exit 1
}

& $pm2.Source start (Join-Path $Root 'ecosystem.config.cjs') --no-daemon
exit $LASTEXITCODE
