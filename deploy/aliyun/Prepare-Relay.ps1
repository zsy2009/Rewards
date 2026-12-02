[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $ServerIpv4,
    [Parameter(Mandatory)] [ValidatePattern('^SHA256:[A-Za-z0-9+/]{43}$')] [string] $HostFingerprint,
    [ValidatePattern('^[A-Za-z0-9_-]+$')] [string] $DeviceName = 'android',
    [string] $RewardsOrigin = 'https://rew.httpstakanashihoshino.org:8443'
)

$ErrorActionPreference = 'Stop'
if ([uri]::CheckHostName($ServerIpv4) -ne [UriHostNameType]::IPv4) { throw '请填写服务器的 IPv4 地址。' }
$origin = [uri] $RewardsOrigin
if (!$origin.IsAbsoluteUri -or $origin.Scheme -ne 'https' -or $origin.HostNameType -ne 'Dns' -or
    $origin.UserInfo -or $origin.PathAndQuery -ne '/' -or $origin.Fragment) { throw '请填写万吉的域名 HTTPS 入口。' }

$directory = Join-Path (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path 'data\relay'
if (!(Test-Path -LiteralPath $directory)) {
    New-Item -ItemType Directory -Path $directory | Out-Null
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $directory /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE) { throw '无法限制中转密钥目录的访问权限。' }
}

$scan = @(ssh-keyscan.exe -T 5 -t ecdsa $ServerIpv4 2>$null | Where-Object { $_ -match ' ecdsa-sha2-nistp256 ' })
if ($scan.Count -ne 1) { throw '无法读取服务器 SSH 主机公钥。' }
$fingerprint = $scan[0] | ssh-keygen.exe -lf -
if ($LASTEXITCODE -or ($fingerprint -split '\s+')[1] -cne $HostFingerprint) {
    throw '服务器的 SSH 指纹与控制台显示的指纹不一致。'
}
Set-Content -LiteralPath (Join-Path $directory 'known_hosts') -Value $scan[0] -Encoding ascii

function New-RelayKey([string] $Path, [string] $Algorithm, [string] $Comment) {
    if (Test-Path -LiteralPath $Path) { return }
    $arguments = @('-q', '-t', $Algorithm, '-f', ('"' + $Path + '"'), '-N', '""', '-C', $Comment)
    if ($Algorithm -eq 'ecdsa') { $arguments += @('-b', '256', '-m', 'PEM') }
    $process = Start-Process -FilePath (Get-Command ssh-keygen.exe).Source -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode) { throw '生成 SSH 密钥失败。' }
}

$homeKey = Join-Path $directory 'home_ed25519'
$phoneKey = Join-Path $directory ("phone-$DeviceName-ecdsa")
New-RelayKey $homeKey 'ed25519' 'family-rewards-home'
New-RelayKey $phoneKey 'ecdsa' "family-rewards-$DeviceName"
$profile = Join-Path $directory "家庭积分-阿里云连接-$DeviceName.json"
@{
    version = 1
    server = $ServerIpv4
    origin = $origin.GetLeftPart([UriPartial]::Authority)
    knownHost = $scan[0]
    privateKey = Get-Content -LiteralPath $phoneKey -Raw
} | ConvertTo-Json | Set-Content -LiteralPath $profile -Encoding ascii

Write-Output "手机连接文件 $profile"
Write-Output '请将以下两行公钥用于阿里云安装命令。'
Get-Content -LiteralPath "$homeKey.pub","$phoneKey.pub"
