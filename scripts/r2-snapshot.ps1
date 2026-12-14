#requires -Version 7.2
# Offline administrative operation. Pause writers for the duration of the copy.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Backup','Verify','Restore')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^[\w][\w.-]*:[\w][\w.-]*(/[\w][\w.-]*)*$')][string]$Snapshot,
    [ValidatePattern('^[\w][\w.-]*:[a-zA-Z0-9][a-zA-Z0-9.-]*$')][string]$Bucket
)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Invoke-VaultRclone {
    & rclone @args
    if ($LASTEXITCODE -ne 0) { throw "rclone $($args[0]) failed ($LASTEXITCODE)" }
}
function Assert-EmptyDestination([string]$Target) {
    if (Invoke-VaultRclone lsf $Target --max-depth 1) {
        throw 'Destination is not empty. Choose a new snapshot or an empty recovery bucket.'
    }
}

$remotes = Invoke-VaultRclone listremotes --json | ConvertFrom-Json
$cryptName = $Snapshot.Split(':')[0]
if (!($remotes | Where-Object { $_.name -ceq $cryptName -and $_.type -eq 'crypt' })) {
    throw 'Snapshot must use a configured rclone crypt remote.'
}
if ($Action -ne 'Verify' -and (!$Bucket -or $Bucket.Split(':')[0] -eq $cryptName)) {
    throw 'Provide a separate remote:bucket for backup or restore.'
}
$objects = "$Snapshot/objects"
$manifest = "$Snapshot/SHA256SUMS"
if ($Action -eq 'Backup') {
    # Never sync, delete or reuse a backup directory. Write the manifest last.
    Invoke-VaultRclone mkdir $Snapshot
    Assert-EmptyDestination $Snapshot
    $hashes = @(Invoke-VaultRclone hashsum sha256 $Bucket --download)
    if (!$hashes.Count) { throw 'Refusing to archive an empty bucket.' }
    Invoke-VaultRclone copy $Bucket $objects --immutable
    Invoke-VaultRclone check $Bucket $objects --download
    $hashes | & rclone rcat $manifest
    if ($LASTEXITCODE -ne 0) { throw 'Cannot write snapshot checksums.' }
}
# Check all archived bytes before any restore writes. An interrupted copy lacks
# this manifest. Always restore into a new, offline bucket.
if (!(Invoke-VaultRclone cat $manifest)) { throw 'Empty snapshot manifest.' }
Invoke-VaultRclone check $manifest $objects --checkfile sha256 --download
if ($Action -eq 'Restore') {
    Assert-EmptyDestination $Bucket
    Invoke-VaultRclone copy $objects $Bucket --immutable
    Invoke-VaultRclone check $manifest $Bucket --checkfile sha256 --download
}
Write-Output "$Action completed and verified."
