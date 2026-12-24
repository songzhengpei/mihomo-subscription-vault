param(
    [Parameter(Mandatory)][string]$Router,
    [string]$Directory = '/mnt/mydisk/mihomo-subscription-relay'
)
$ErrorActionPreference = 'Stop'
if ($Router -notmatch '^[a-zA-Z0-9][a-zA-Z0-9.-]*$' -or
    $Directory -notmatch '^/[A-Za-z0-9_./-]+$' -or $Directory.Contains('..')) {
    throw 'Invalid router name or deployment path.'
}
$script = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'upgrade-istoreos-relay.sh'))
$bytes = [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot '../scripts/upstream-relay.mjs'))
$encoded = [Convert]::ToBase64String($bytes, [Base64FormattingOptions]::InsertLineBreaks)
$payload = @"
set -eu
cd '$Directory'
umask 077
stage=`$(mktemp ./relay-v2.XXXXXX)
trap 'rm -f "`$stage"' EXIT
base64 -d > "`$stage" <<'RELAY_JS'
$encoded
RELAY_JS
test "`$(wc -c < "`$stage")" -eq $($bytes.Length)
sh -s -- "`$stage" <<'UPGRADE'
$script
UPGRADE
"@
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$payload.Replace("`r","") | & ssh.exe -T -o StrictHostKeyChecking=yes -o ConnectTimeout=12 "root@$Router" sh -s
if ($LASTEXITCODE -ne 0) { throw "Relay upgrade failed ($LASTEXITCODE). Check rollback output." }
