# Vendor Xenova/all-MiniLM-L6-v2 ONNX into infra/bin/onnx.
# Pure ASCII. Does not run inside Fastify. WEAK_AI_ENABLED stays false until shadow evidence.
# HuggingFace is fetched once by a human; the backend never downloads weights at startup.

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ModelId = 'Xenova/all-MiniLM-L6-v2'
$DestRoot = Join-Path $RepoRoot 'infra\bin\onnx'
$ModelDir = Join-Path $DestRoot ($ModelId -replace '/', '\')
$OnnxDir = Join-Path $ModelDir 'onnx'
$BaseUrl = 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main'

New-Item -ItemType Directory -Force -Path $OnnxDir | Out-Null

function Get-HfFile {
    param(
        [string]$RelativePath,
        [string]$Destination
    )
    $url = "$BaseUrl/$RelativePath"
    Write-Host "Fetching $RelativePath"
    Invoke-WebRequest -Uri $url -OutFile $Destination -UseBasicParsing
}

Get-HfFile -RelativePath 'config.json' -Destination (Join-Path $ModelDir 'config.json')
Get-HfFile -RelativePath 'tokenizer.json' -Destination (Join-Path $ModelDir 'tokenizer.json')
Get-HfFile -RelativePath 'tokenizer_config.json' -Destination (Join-Path $ModelDir 'tokenizer_config.json')
Get-HfFile -RelativePath 'special_tokens_map.json' -Destination (Join-Path $ModelDir 'special_tokens_map.json')
Get-HfFile -RelativePath 'onnx/model_quantized.onnx' -Destination (Join-Path $OnnxDir 'model_quantized.onnx')

Write-Host "Vendored $ModelId under $DestRoot"
Write-Host "Leave WEAK_AI_ENABLED=false until shadow samples are labelled."
