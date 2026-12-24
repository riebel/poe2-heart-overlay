# Builds the release: release\HeartOverlay (the program), a portable ZIP and, with Inno Setup installed, the installer.
param([string]$Version = '0.1.0', [string]$Dotnet = 'dotnet', [string]$Repository,
    # Only for trying out the update itself: a local server in place of GitHub, and a name that does not clash with a running overlay.
    [string]$UpdateServer, [string]$InstanceName = 'HeartOverlay.SingleInstance')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$release = Join-Path $root 'release'
$folder = Join-Path $release 'HeartOverlay'
function Invoke-Checked([scriptblock]$Command) { & $Command; if ($LASTEXITCODE) { throw "Failed: $Command" } }

# The overlay asks this GitHub repository for new versions.
if (-not $Repository -and "$(git -C $root remote get-url origin 2>$null)" -match 'github\.com[:/]([\w.-]+/[\w.-]+?)(\.git)?$') { $Repository = $Matches[1] }
if (-not $Repository) { Write-Warning 'No GitHub repository known: this build does not look for updates (-Repository owner/name).' }

if (Test-Path $release) { Remove-Item $release -Recurse -Force }
Push-Location (Join-Path $root 'prices')
try {
    if (-not (Test-Path node_modules)) { Invoke-Checked { npm ci } }
    Invoke-Checked { node build.mjs }
} finally { Pop-Location }
Invoke-Checked { & $Dotnet publish (Join-Path $root 'app\HeartOverlay.csproj') -c Release -r win-x64 --self-contained -o $folder "-p:Version=$Version" "-p:Repository=$Repository" "-p:UpdateServer=$UpdateServer" "-p:InstanceName=$InstanceName" -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none --nologo -v quiet }

# The price side runs on its own copy of Node.js, so users install nothing.
$prices = New-Item -ItemType Directory (Join-Path $folder 'prices')
Copy-Item (Join-Path $root 'prices\dist\overlay.mjs') $prices
Copy-Item (Get-Command node).Source (Join-Path $prices 'node.exe')
Copy-Item (Join-Path $root 'LICENSE'), (Join-Path $root 'THIRD-PARTY.md') $folder
Copy-Item (Join-Path $root 'licenses') $folder -Recurse
if (-not (Test-Path (Join-Path $root 'licenses\node-LICENSE.txt'))) { Write-Warning 'licenses\node-LICENSE.txt is missing: needed before publishing.' }

# Portable: the mark file keeps the data next to the program.
$portable = Join-Path $release 'portable\HeartOverlay'
New-Item -ItemType Directory (Split-Path $portable) | Out-Null
Copy-Item $folder $portable -Recurse
Set-Content (Join-Path $portable 'portable.txt') 'With this file next to HeartOverlay.exe, settings and data stay in the folder "userdata" here.'
Compress-Archive $portable (Join-Path $release "HeartOverlay-$Version-portable.zip")

$iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($iscc) { Invoke-Checked { & $iscc /Qp "/DAppVersion=$Version" "/DMutex=$InstanceName" (Join-Path $root 'installer.iss') } }
else { Write-Warning 'Inno Setup 6 not found: no installer built (winget install JRSoftware.InnoSetup).' }
Get-ChildItem $release -File | ForEach-Object { '{0}  {1:N1} MB  SHA256 {2}' -f $_.Name, ($_.Length / 1MB), (Get-FileHash $_.FullName).Hash }
