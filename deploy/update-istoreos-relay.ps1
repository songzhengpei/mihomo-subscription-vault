param(
    [Parameter(Mandatory)][string]$Router,
    [string]$Directory = '/mnt/mydisk/mihomo-subscription-relay',
    [switch]$CheckEgress,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
if ($Router -notmatch '^[a-zA-Z0-9][a-zA-Z0-9.-]*$' -or
    $Directory -notmatch '^/[A-Za-z0-9_./-]+$' -or $Directory.Contains('..')) {
    throw 'Invalid router name or deployment path.'
}
$payload = ''
if (-not $CheckOnly) {
    $render = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'render-istoreos-direct.sh')
    $activate = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'activate-istoreos-direct.sh')
    $payload = @"
set -eu
cd '$Directory'
umask 077
set -C
candidate=`$(sh -s <<'RENDER'
$render
RENDER
)
sh -s "`$candidate" <<'ACTIVATE'
$activate
ACTIVATE
"@
    Write-Host "Router: $Router   Compose directory: $Directory"
    Write-Host 'Recreate only relay and tunnel with group 65534 and WAN DNS. No image downloads.'
    Write-Host 'The base compose file and tunnel token are kept. Failed registration rolls back.'
    if ((Read-Host 'Type yes to apply, or press Enter to cancel').Trim() -ne 'yes') {
        Write-Host 'Cancelled. No SSH login.'
        return
    }
}
if ($CheckOnly -or $CheckEgress) {
    Write-Host 'Checking public IP services without subscription URLs.'
    $payload += "`n" + (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'check-istoreos-relay.sh'))
}
$payload += "`nexit 0`n"
$nativeArgs = @('-T','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=12',
    '-o','ServerAliveInterval=10',"root@$Router",'sh','-s')
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$payload.Replace("`r","") | & ssh.exe @nativeArgs
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) { throw "Remote operation failed with exit code $exitCode." }
