# Run in a fresh PowerShell process, with an initialized SlClash Flutter checkout.
param([Parameter(Mandatory)][string]$Client)
$ErrorActionPreference = 'Stop'
$Client = (Resolve-Path -LiteralPath $Client).Path
$root = Split-Path -Parent $PSScriptRoot
$bridge = Join-Path $PSScriptRoot 'slclash_roundtrip_test.dart'
$dir = Join-Path $root ('.wrangler/cross-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$env:VAULT_CROSS_DIR = $dir
$env:SLCLASH_CROSS_FIXTURE_OUT = Join-Path $dir 'slclash.zip'
$env:SLCLASH_CROSS_INPUT = $env:SLCLASH_CROSS_FIXTURE_OUT
$env:WORKER_CROSS_FIXTURE_OUT = Join-Path $dir 'worker.zip'
$env:SLCLASH_CROSS_RETURN = $null
$identity = Get-Content -Raw -LiteralPath (Join-Path $Client 'lib/services/unified_backup_export/identity.dart')
$env:VAULT_CROSS_ORIGIN = [regex]::Match($identity, "unifiedBackupCustomBaseUrl\s*=\s*'([^']+)'").Groups[1].Value
if (!$env:VAULT_CROSS_ORIGIN) { throw 'Missing trusted client origin' }
$cache = Join-Path $Client '.dev-tools/pub-cache'
if (Test-Path -LiteralPath $cache) { $env:PUB_CACHE = $cache }
Push-Location -LiteralPath $Client
try {
    flutter test --no-pub --reporter expanded test/services/unified_backup_export/exporter_test.dart --plain-name 'generates the client policy cross-repository fixture'
    if ($LASTEXITCODE) { throw 'SlClash export failed' }
    Set-Location -LiteralPath $root
    & .\node_modules\.bin\vitest.cmd run test/client-policy-cross-roundtrip.test.ts test/provider-materialize.test.ts
    if ($LASTEXITCODE) { throw 'Worker roundtrip failed' }
    Set-Location -LiteralPath $Client
    flutter test --no-pub --reporter expanded $bridge
    if ($LASTEXITCODE) { throw 'SlClash restore and re-export failed' }
    Set-Location -LiteralPath $root
    $env:SLCLASH_CROSS_RETURN = Join-Path $dir 'returned.zip'
    & .\node_modules\.bin\vitest.cmd run test/client-policy-cross-roundtrip.test.ts test/provider-materialize.test.ts
    if ($LASTEXITCODE) { throw 'Worker re-import failed' }
} finally {
    Pop-Location
}
