<#
.SYNOPSIS
    Nightly backup of the Gwen PostgreSQL database and uploaded documents.

.DESCRIPTION
    Creates a compressed pg_dump snapshot plus an archive of uploads/, with
    rotation. Run from the repo root.

    Three Windows-specific traps this script avoids:

      1. `pg_dump | gzip > file` does not work here. gzip is not present on stock
         Windows, and in Windows PowerShell 5.1 the `>` operator writes UTF-16LE,
         which silently corrupts the dump. We use `pg_dump -Fc` (custom format,
         already compressed) written inside the container, then `docker cp`.
      2. `docker exec -t` allocates a TTY and mangles binary stream output.
         Never use -t when the output is data.
      3. After a pipeline, $LASTEXITCODE reflects the LAST command, so a failed
         pg_dump piped into a successful gzip reports success. We check each step.

.EXAMPLE
    .\scripts\backup_db.ps1
    .\scripts\backup_db.ps1 -BackupDir "E:\gwen-backups" -RetentionDays 30
#>
param(
    [string]$BackupDir     = "./backups",
    [int]$RetentionDays    = 14,
    [string]$ContainerName = "gwen-postgres",
    [string]$DbUser        = "gwen_admin",
    [string]$DbName        = "gwen_erp",
    [string]$UploadsPath   = "./uploads",
    [switch]$SkipUploads
)

$ErrorActionPreference = "Stop"

$Timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$DbDir     = Join-Path $BackupDir "postgres"
$FilesDir  = Join-Path $BackupDir "uploads"
$DumpFile  = Join-Path $DbDir "gwen_db_$Timestamp.pgc"

foreach ($dir in @($DbDir, $FilesDir)) {
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
}

# --- Preflight -------------------------------------------------------------
$running = docker ps --filter "name=$ContainerName" --filter "status=running" --format "{{.Names}}"
if ($running -ne $ContainerName) {
    Write-Error "Container '$ContainerName' is not running. Start it with: docker compose up -d"
    exit 1
}

# --- Database --------------------------------------------------------------
Write-Host "Dumping database '$DbName'..."

# -Fc = custom format: compressed, and restorable selectively with pg_restore.
docker exec $ContainerName pg_dump -U $DbUser -d $DbName -Fc -f /tmp/gwen_backup.pgc
if ($LASTEXITCODE -ne 0) {
    Write-Error "pg_dump failed with exit code $LASTEXITCODE. No backup written."
    exit 1
}

docker cp "${ContainerName}:/tmp/gwen_backup.pgc" $DumpFile
if ($LASTEXITCODE -ne 0) {
    Write-Error "docker cp failed. The dump is still inside the container at /tmp/gwen_backup.pgc"
    exit 1
}

docker exec $ContainerName rm -f /tmp/gwen_backup.pgc | Out-Null

# A zero-byte or trivially small dump means something went wrong upstream.
$dumpSize = (Get-Item $DumpFile).Length
if ($dumpSize -lt 1024) {
    Write-Error "Dump is only $dumpSize bytes - treating as failed. Inspect $DumpFile."
    exit 1
}
Write-Host ("Database backup written: {0} ({1:N2} MB)" -f $DumpFile, ($dumpSize / 1MB))

# --- Uploaded documents ----------------------------------------------------
# The database alone is NOT a complete backup. Losing uploads/ destroys every
# source scan and every image referenced by model_training_dataset, which makes
# the training corpus unusable for vision fine-tuning.
if (-not $SkipUploads -and (Test-Path $UploadsPath)) {
    $UploadsArchive = Join-Path $FilesDir "gwen_uploads_$Timestamp.zip"
    Write-Host "Archiving uploaded documents..."
    Compress-Archive -Path "$UploadsPath/*" -DestinationPath $UploadsArchive -CompressionLevel Optimal
    $uploadSize = (Get-Item $UploadsArchive).Length
    Write-Host ("Uploads archived: {0} ({1:N2} MB)" -f $UploadsArchive, ($uploadSize / 1MB))
}

# --- Rotation --------------------------------------------------------------
$cutoff = (Get-Date).AddDays(-$RetentionDays)
$removed = 0
foreach ($dir in @($DbDir, $FilesDir)) {
    Get-ChildItem -Path $dir -File |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        ForEach-Object { Remove-Item $_.FullName -Force; $removed++ }
}
Write-Host "Rotation complete. Removed $removed file(s) older than $RetentionDays days."

# --- Offsite reminder ------------------------------------------------------
# A backup on the same physical disk as the database is not a backup. It only
# survives software failure, not drive failure, theft, or ransomware.
if ((Resolve-Path $BackupDir).Path.Substring(0, 1) -eq (Get-Location).Path.Substring(0, 1)) {
    Write-Warning "Backups are on the same drive as the project. Copy them to a second physical disk or offsite target."
}

Write-Host "`nDone. Verify quarterly with: .\scripts\restore_db.ps1 -Verify -DumpFile `"$DumpFile`""
