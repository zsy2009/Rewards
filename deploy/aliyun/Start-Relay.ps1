[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $ServerIpv4,
    [ValidateRange(1, 65535)] [int] $TlsPort = 8443,
    [switch] $KeepConnected
)

$ErrorActionPreference = 'Stop'
if ([Console]::IsOutputRedirected) { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) }
if ([uri]::CheckHostName($ServerIpv4) -ne [UriHostNameType]::IPv4) { throw '请填写服务器的 IPv4 地址。' }
$directory = Join-Path (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path 'data\relay'
$privateKey = Join-Path $directory 'home_ed25519'
$knownHosts = Join-Path $directory 'known_hosts'
if (!(Test-Path -LiteralPath $privateKey) -or !(Test-Path -LiteralPath $knownHosts)) {
    throw '请先运行 Prepare-Relay.ps1，并在阿里云服务器授权公钥。'
}

$hostsPath = $knownHosts.Replace('\', '/')
$arguments = @('-F', 'NUL', '-N', '-T', '-i', $privateKey, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
    '-o', 'HostKeyAlgorithms=ecdsa-sha2-nistp256', '-o', 'StrictHostKeyChecking=yes', '-o', 'GlobalKnownHostsFile=NUL',
    '-o', ('UserKnownHostsFile="' + $hostsPath + '"'), '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=25',
    '-o', 'ServerAliveCountMax=2', '-o', 'ExitOnForwardFailure=yes',
    '-R', ('127.0.0.1:13210:[::1]:' + $TlsPort), "rewards-home@$ServerIpv4")
do {
    Write-Host "正在连接阿里云中转 $ServerIpv4。"
    & ssh.exe @arguments
    if (!$KeepConnected) { break }
    Write-Host '连接已关闭，5 秒后重试。'
    Start-Sleep -Seconds 5
} while ($KeepConnected)
