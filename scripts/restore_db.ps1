<#
.SYNOPSIS
    Restore, or verify a restore of, a Gwen PostgreSQL backup.

.DESCRIPTION
    An untested backup is not a backup. Run -Verify quarterly: it restores the
    dump into a scratch database, counts rows in the tables that matter, then
    drops the scratch database. It never touches production data.

    -Force performs a real restore into the live database. It is destructive
    and requires typing the database name to confirm.

.EXAMPLE
    # Quarterly drill - safe, read-only against production
    .\scripts\restore_db.ps1 -Verify -DumpFile ".\backups\postgres\gwen_db_20260826_020000.pgc"

    # Real disaster recovery
    .\scripts\restore_db.ps1 -Force -DumpFile ".\backups\postgres\gwen_db_20260826_020000.pgc"
#>
param(
    [Parameter(Mandatory = $true)][string]$DumpFile,
    [switch]$Verify,
    [switch]$Force,
    [string]$ContainerName = "gwen-postgres",
    [string]$DbUser        = "gwen_admin",
    [string]$DbName        = "gwen_erp"
)

$ErrorActionPreference = "Stop"

if (-not $Verify -and -not $Force) {
    Write-Error "Specify -Verify (safe drill) or -Force (destructive real restore)."
    exit 1
}
if (-not (Test-Path $DumpFile)) {
    Write-Error "Dump file not found: $DumpFile"
    exit 1
}

$TargetDb = if ($Verify) { "gwen_restore_check" } else { $DbName }

# Snapshot the live table list BEFORE anything is restored. In -Force mode the target IS
# the live database and pg_restore --clean is about to drop its objects, so reading this
# afterwards would compare the restore against itself and always pass.
$listSql = @"
SELECT table_name FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
 ORDER BY table_name;
"@

$liveTables = @(docker exec $ContainerName psql -U $DbUser -d $DbName -tAc $listSql |
                ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($LASTEXITCODE -ne 0) {
    Write-Error "Could not read the table list from the live database '$DbName'."
    exit 1
}

docker cp $DumpFile "${ContainerName}:/tmp/restore.pgc"
if ($LASTEXITCODE -ne 0) { Write-Error "Failed to copy dump into container."; exit 1 }

if ($Verify) {
    Write-Host "Restoring into scratch database '$TargetDb'. Production is untouched.`n"
    docker exec $ContainerName psql -U $DbUser -d postgres -c "DROP DATABASE IF EXISTS $TargetDb;" | Out-Null
    docker exec $ContainerName psql -U $DbUser -d postgres -c "CREATE DATABASE $TargetDb;" | Out-Null
}
else {
    Write-Warning "This OVERWRITES the live database '$DbName'. All current data will be replaced."
    $confirm = Read-Host "Type the database name to confirm"
    if ($confirm -ne $DbName) { Write-Host "Aborted."; exit 1 }
}

# --clean drops existing objects first; without it a restore over a populated
# database fails on every duplicate key.
docker exec $ContainerName pg_restore -U $DbUser -d $TargetDb --clean --if-exists --no-owner /tmp/restore.pgc
$restoreExit = $LASTEXITCODE

docker exec $ContainerName rm -f /tmp/restore.pgc | Out-Null

# pg_restore returns 1 for non-fatal warnings, so inspect the row counts before judging.
if ($restoreExit -ne 0) {
    Write-Warning "pg_restore exited $restoreExit (warnings are common). Checking row counts..."
}

# A hardcoded table list goes stale silently. This one sat at eight entries while the
# schema grew to seventeen, so a dump missing voucher_sequences verified clean - and that
# is the one table where loss is unrecoverable, because restoring a stale counter
# re-issues voucher numbers that already exist in Tally.
#
# So do not assert against a list. Ask the LIVE database what it has, and require the
# restored copy to have all of it. That stays correct as phases add tables, and it also
# catches the case a fixed list never could: a table that exists in production but was
# never written to the dump. The live list was captured above, before pg_restore ran.
$restoredTables = @(docker exec $ContainerName psql -U $DbUser -d $TargetDb -tAc $listSql |
                    ForEach-Object { $_.Trim() } | Where-Object { $_ })

# Drizzle's own bookkeeping is not business data; its absence is not a failed restore.
$ignored = @("__drizzle_migrations")
$expected = @($liveTables | Where-Object { $ignored -notcontains $_ })

# Without this guard an empty live database makes every check below vacuous and the
# script prints "Restore verified" over a dump it never actually inspected.
if ($expected.Count -eq 0) {
    Write-Error "The live database '$DbName' reports no tables. Run db:migrate first - there is nothing to verify against."
    exit 1
}

# ---------------------------------------------------------------------------
# FLOOR: the tables whose absence means the restore is worthless, asserted by name.
#
# The live diff above is the primary check and stays correct as phases add tables.
# It has one blind spot: it only ever proves "the copy matches production". If
# production itself has lost a table - a bad migration, a manual DROP, a restore
# from an older dump - the diff compares two equally broken databases and passes.
#
# This list is the second opinion. It is deliberately allowed to go stale: a name
# here that no longer exists is a loud failure someone must look at, which is the
# correct outcome for "a table this system cannot operate without has vanished".
# Keep it in sync with CLAUDE.md section 12.
# ---------------------------------------------------------------------------
$CriticalTables = @(
    "users",
    "invoices",
    "outbox_events",
    "contact_policies",
    "knowledge_ledgers",
    "ledger_aliases",
    "export_batches",
    "voucher_sequences",
    "visual_exemplars",
    "custom_vocabulary",
    "contact_trust_scores",
    "ledger_embeddings",
    "linguistic_preferences",
    "web_fetch_cache",
    "layout_templates",
    "intent_embeddings",
    "weak_ai_decisions",
    "model_training_dataset",
    "audit_logs"
)

$absentFromLive = @($CriticalTables | Where-Object { $liveTables -notcontains $_ })

# Union the two: everything production has, plus every critical table by name. A critical
# table missing from both databases must still fail, or the drill quietly certifies a
# backup of an already-broken schema.
$expected = @($expected + $CriticalTables | Sort-Object -Unique)

Write-Host ("`nLive database has {0} table(s). Row counts in '{1}':" -f $expected.Count, $TargetDb)

$missing = @()
foreach ($t in $expected) {
    if ($restoredTables -notcontains $t) {
        Write-Host ("  MISSING     {0}" -f $t)
        $missing += $t
        continue
    }
    $count = docker exec $ContainerName psql -U $DbUser -d $TargetDb -tAc "SELECT COUNT(*) FROM `"$t`";" 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host ("  UNREADABLE  {0}" -f $t)
        $missing += $t
    }
    else {
        Write-Host ("  {0,10}  {1}" -f $count.Trim(), $t)
    }
}

# A dump can restore every table and still be useless if the extension backing
# vector(384) columns did not come with it - the failure would surface later, as a
# confusing query error rather than a failed restore.
$hasVector = docker exec $ContainerName psql -U $DbUser -d $TargetDb -tAc `
    "SELECT COUNT(*) FROM pg_extension WHERE extname = 'vector';" 2>$null
if ($hasVector -and $hasVector.Trim() -eq "0") {
    Write-Warning "The 'vector' extension is absent from the restored database. Embedding tables will not work."
}

if ($Verify) {
    docker exec $ContainerName psql -U $DbUser -d postgres -c "DROP DATABASE IF EXISTS $TargetDb;" | Out-Null
    Write-Host "`nScratch database dropped."
}

if ($absentFromLive.Count -gt 0) {
    Write-Warning ("Also absent from the LIVE database '{0}': {1}" -f $DbName, ($absentFromLive -join ', '))
    Write-Warning "The dump is not necessarily at fault - run db:migrate, or investigate why production lost a table."
}

if ($missing.Count -gt 0) {
    Write-Error "Restore incomplete. Expected but not readable in '$TargetDb': $($missing -join ', ')"
    exit 1
}

Write-Host ("`nRestore verified: {0} table(s), including all {1} critical tables." -f $expected.Count, $CriticalTables.Count)
Write-Host "Record the date - this drill is only valid if repeated quarterly."
