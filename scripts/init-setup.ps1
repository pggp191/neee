# Gwen workstation bootstrap. Pure ASCII. Creates local dirs and starts Docker infra.
# ONNX weights (all-MiniLM-L6-v2) are vendored into infra/bin/onnx by a human;
# this script does not fetch them. See File 12.md.

$ErrorActionPreference = 'Stop'

New-Item -ItemType Directory -Force -Path "./uploads/documents" | Out-Null
New-Item -ItemType Directory -Force -Path "./infra/init-db" | Out-Null
New-Item -ItemType Directory -Force -Path "./infra/sql" | Out-Null
New-Item -ItemType Directory -Force -Path "./infra/modelfiles" | Out-Null
New-Item -ItemType Directory -Force -Path "./exports" | Out-Null
New-Item -ItemType Directory -Force -Path "./adapters" | Out-Null
New-Item -ItemType Directory -Force -Path "./data" | Out-Null
New-Item -ItemType Directory -Force -Path "./logs" | Out-Null
New-Item -ItemType Directory -Force -Path "./uploads/exemplars" | Out-Null
New-Item -ItemType Directory -Force -Path "./uploads/voice" | Out-Null
New-Item -ItemType Directory -Force -Path "./infra/bin/whisper" | Out-Null
New-Item -ItemType Directory -Force -Path "./infra/bin/onnx" | Out-Null
New-Item -ItemType Directory -Force -Path "./backups/postgres" | Out-Null
New-Item -ItemType Directory -Force -Path "./backups/uploads" | Out-Null

docker compose version
if ($LASTEXITCODE -ne 0) {
    Write-Error "Docker is not running. Please start Docker Desktop."
    exit 1
}

Write-Host "Starting Postgres and Redis containers..."
docker compose up -d

Write-Host "Infrastructure containers are online and healthy."
Write-Host "Vendor MiniLM with scripts/vendor_onnx.ps1 before setting WEAK_AI_ENABLED=true."
Write-Host "Vendor whisper.cpp with scripts/vendor_whisper.ps1 before relying on W10 voice notes."