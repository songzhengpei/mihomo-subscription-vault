# Run in a fresh PowerShell process, with an initialized SlClash Flutter checkout.
param([Parameter(Mandatory)][string]$Client)
$ErrorActionPreference = 'Stop'
$Client = (Resolve-Path -LiteralPath $Client).Path
$root = Split-Path -Parent $PSScriptRoot
$bridge = Join-Path $PSScriptRoot 'slclash_roundtrip_test.dart'
$identity = Get-Content -Raw -LiteralPath (Join-Path $Client 'lib/services/unified_backup_export/identity.dart')
$env:VAULT_CROSS_ORIGIN = [regex]::Match($identity, "unifiedBackupCustomBaseUrl\s*=\s*'([^']+)'").Groups[1].Value
if (!$env:VAULT_CROSS_ORIGIN) { throw 'Missing trusted client origin' }
$cache = Join-Path $Client '.dev-tools/pub-cache'
if (Test-Path -LiteralPath $cache) { $env:PUB_CACHE = $cache }
$scratch = Join-Path $root '.wrangler'
$dir = Join-Path $scratch ('cross-' + [guid]::NewGuid().ToString('N'))
if ((Test-Path -LiteralPath $scratch) -and (Get-Item -LiteralPath $scratch -Force).LinkType) {
    throw "Refusing to use linked directory: $scratch"
}
New-Item -ItemType Directory -Path $dir | Out-Null
$pushed = $false
try {
    $env:VAULT_CROSS_DIR = $dir
    $env:SLCLASH_CROSS_FIXTURE_OUT = Join-Path $dir 'slclash.zip'
    $env:SLCLASH_CROSS_INPUT = $env:SLCLASH_CROSS_FIXTURE_OUT
    $env:WORKER_CROSS_FIXTURE_OUT = Join-Path $dir 'worker.zip'
    $env:SLCLASH_CROSS_RETURN = $null
    Push-Location -LiteralPath $Client
    $pushed = $true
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
    if ($pushed) { Pop-Location }
    if (Test-Path -LiteralPath $dir) {
        # Remove only this run's ZIP fixtures, even when other runs are active.
        $target = Get-Item -LiteralPath $dir -Force
        if ($target.FullName -ne $dir -or $target.Parent.FullName -ne $scratch -or
            $target.Name -notmatch '^cross-[a-f0-9]{32}$' -or $target.LinkType -or $target.Parent.LinkType) {
            throw "Unexpected cross-test cleanup path: $dir"
        }
        Remove-Item -LiteralPath $target.FullName -Recurse -Force
    }
}
