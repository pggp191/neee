# Vendor whisper.cpp CPU Windows CLI + ggml-small.bin + ffmpeg.exe into infra/bin/whisper.
# Pure ASCII. Does not run inside Fastify. Whisper is CPU only -- never the CUDA zip.
# Upstream CLI is whisper-cli.exe; Gwen's env default is whisper.exe.
# Also copies to main.exe so File 01 / existing .env keep working (real CLI, not a stub).
# ffmpeg is the Gyan essentials Windows build (W10 OGG -> 16 kHz WAV), from
# GyanD/codexffmpeg GitHub (gyan.dev rolling zip stalls). Never a PATH-only default.

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RepoRoot = Split-Path -Parent $PSScriptRoot
$DestDir = Join-Path $RepoRoot 'infra\bin\whisper'
$ReleaseTag = 'b4938'
$ZipName = 'whisper-bin-x64.zip'
$ZipUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/$ReleaseTag/$ZipName"
$ModelUrl = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
$ModelName = 'ggml-small.bin'
$MinZipBytes = 1000000
$MinModelBytes = 400000000
$FfmpegZipUrl = 'https://github.com/GyanD/codexffmpeg/releases/download/9.0.1/ffmpeg-9.0.1-essentials_build.zip'
$MinFfmpegBytes = 10000000

New-Item -ItemType Directory -Force -Path $DestDir | Out-Null

$Tmp = Join-Path $env:TEMP "gwen-whisper-vendor-$ReleaseTag"
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
$ZipPath = Join-Path $Tmp $ZipName
$ExtractDir = Join-Path $Tmp 'extracted'

function Get-RemoteFile {
    param(
        [string]$Url,
        [string]$Destination
    )
    Write-Host "Fetching $Url"
    & curl.exe -L --fail --retry 3 --retry-delay 2 -o $Destination $Url
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Download failed: $Url"
        exit 1
    }
}

Get-RemoteFile -Url $ZipUrl -Destination $ZipPath
$zipLen = (Get-Item $ZipPath).Length
if ($zipLen -lt $MinZipBytes) {
    Write-Error "$ZipName looks truncated ($zipLen bytes)"
    exit 1
}

if (Test-Path $ExtractDir) {
    Remove-Item -Recurse -Force $ExtractDir
}
Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force

$Cli = Get-ChildItem -Path $ExtractDir -Recurse -Filter 'whisper-cli.exe' | Select-Object -First 1
if (-not $Cli) {
    Write-Error "whisper-cli.exe not in $ZipName"
    exit 1
}

$CliDir = $Cli.DirectoryName
Copy-Item -Path (Join-Path $CliDir 'whisper-cli.exe') -Destination (Join-Path $DestDir 'whisper-cli.exe') -Force
Get-ChildItem -Path $CliDir -Filter '*.dll' -File | ForEach-Object {
    Copy-Item $_.FullName -Destination (Join-Path $DestDir $_.Name) -Force
}

# Canonical Gwen name + File 01 compat name. Overwrite any deprecation stub named main.exe.
Copy-Item (Join-Path $DestDir 'whisper-cli.exe') (Join-Path $DestDir 'whisper.exe') -Force
Copy-Item (Join-Path $DestDir 'whisper-cli.exe') (Join-Path $DestDir 'main.exe') -Force

$ModelPath = Join-Path $DestDir $ModelName
$needModel = $true
if (Test-Path $ModelPath) {
    $modelLen = (Get-Item $ModelPath).Length
    if ($modelLen -ge $MinModelBytes) {
        Write-Host "ggml-small.bin already present ($modelLen bytes)"
        $needModel = $false
    }
}
if ($needModel) {
    Get-RemoteFile -Url $ModelUrl -Destination $ModelPath
    $modelLen = (Get-Item $ModelPath).Length
    if ($modelLen -lt $MinModelBytes) {
        Write-Error "ggml-small.bin looks truncated ($modelLen bytes)"
        exit 1
    }
}

$FfmpegPath = Join-Path $DestDir 'ffmpeg.exe'
$needFfmpeg = $true
if (Test-Path $FfmpegPath) {
    $ffmpegLen = (Get-Item $FfmpegPath).Length
    if ($ffmpegLen -ge $MinFfmpegBytes) {
        Write-Host "ffmpeg.exe already present ($ffmpegLen bytes)"
        $needFfmpeg = $false
    }
}
if ($needFfmpeg) {
    $FfmpegZipPath = Join-Path $Tmp 'ffmpeg-release-essentials.zip'
    $FfmpegExtractDir = Join-Path $Tmp 'ffmpeg-extracted'
    Get-RemoteFile -Url $FfmpegZipUrl -Destination $FfmpegZipPath
    if (Test-Path $FfmpegExtractDir) {
        Remove-Item -Recurse -Force $FfmpegExtractDir
    }
    Expand-Archive -Path $FfmpegZipPath -DestinationPath $FfmpegExtractDir -Force
    $FfmpegSrc = Get-ChildItem -Path $FfmpegExtractDir -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
    if (-not $FfmpegSrc) {
        Write-Error "ffmpeg.exe not in ffmpeg-release-essentials.zip"
        exit 1
    }
    Copy-Item $FfmpegSrc.FullName -Destination $FfmpegPath -Force
    $ffmpegLen = (Get-Item $FfmpegPath).Length
    if ($ffmpegLen -lt $MinFfmpegBytes) {
        Write-Error "ffmpeg.exe looks truncated ($ffmpegLen bytes)"
        exit 1
    }
}

Remove-Item -Recurse -Force $Tmp

Write-Host "Vendored whisper.cpp $ReleaseTag (CPU x64) under $DestDir"
Write-Host "Set WHISPER_BIN_PATH=./infra/bin/whisper/whisper.exe"
Write-Host "Set FFMPEG_BIN_PATH=./infra/bin/whisper/ffmpeg.exe"
Write-Host "Restart Fastify so boot pre-flight re-reads the files."
