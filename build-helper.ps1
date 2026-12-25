# Builds release\HeartHelper: the operator's helper for the price table server (docs/DEVELOPMENT.md). Not part of the releases for players.
param([string]$Dotnet = 'dotnet')
$ErrorActionPreference = 'Stop'
$folder = Join-Path $PSScriptRoot 'release\HeartHelper'
function Invoke-Checked([scriptblock]$Command) { & $Command; if ($LASTEXITCODE) { throw "Failed: $Command" } }

if (Test-Path $folder) { Remove-Item $folder -Recurse -Force }
Push-Location (Join-Path $PSScriptRoot 'prices')
try {
    if (-not (Test-Path node_modules)) { Invoke-Checked { npm ci } }
    Invoke-Checked { node build.mjs }
} finally { Pop-Location }
Invoke-Checked { & $Dotnet publish (Join-Path $PSScriptRoot 'helper\HeartHelper.csproj') -c Release -r win-x64 --self-contained -o $folder -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none --nologo -v quiet }
Copy-Item (Join-Path $PSScriptRoot 'prices\dist\helper.mjs') $folder
Copy-Item (Get-Command node).Source (Join-Path $folder 'node.exe')
Write-Output "Built $folder"
