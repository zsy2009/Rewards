[CmdletBinding()]
param(
    [string] $NodePath,
    [string] $PublicOrigin = 'https://rew.httpstakanashihoshino.org:8443',
    [ValidateRange(1024, 65535)] [int] $BackendPort = 3210
)

$ErrorActionPreference = 'Stop'
$projectDirectory = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
if (-not $NodePath) {
    $NodePath = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
}
if (-not $NodePath) { throw '找不到 Node.js。请安装 Node.js 24 或更新版本，或用 -NodePath 指定 node.exe。' }
$NodePath = (Resolve-Path -LiteralPath $NodePath).Path
$nodeVersion = & $NodePath --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v([0-9]+)\.' -or [int] $Matches[1] -lt 24) {
    throw '家庭积分需要 Node.js 24 或更新版本。'
}

$origin = [uri] $PublicOrigin
if (-not $origin.IsAbsoluteUri -or $origin.Scheme -ne 'https' -or $origin.HostNameType -ne 'Dns' -or
    $origin.UserInfo -or $origin.PathAndQuery -ne '/' -or $origin.Fragment) {
    throw 'PublicOrigin 应为域名的 HTTPS 入口，例如 https://rew.httpstakanashihoshino.org:8443。'
}

$outputDirectory = Join-Path $projectDirectory 'data\launcher'
$exe = Join-Path $outputDirectory 'RewardsLauncher.exe'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$shortcutPath = Join-Path $desktop '家庭积分启动器.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
if ($shortcut.TargetPath -and $shortcut.TargetPath -ne $exe) {
    throw "桌面有同名快捷方式，请先重命名它。$shortcutPath"
}

dotnet publish (Join-Path $PSScriptRoot 'RewardsLauncher.csproj') -c Release -o $outputDirectory
if ($LASTEXITCODE -ne 0) { throw '构建启动器失败。如果启动器正在运行，请从托盘退出后重试。' }

$settings = @{ ProjectDirectory = $projectDirectory; NodePath = $NodePath; PublicOrigin = $origin.GetLeftPart('Authority'); BackendPort = $BackendPort }
$settings | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDirectory 'settings.json') -Encoding utf8
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $projectDirectory
$shortcut.Description = '启动家庭积分后端并查看组件状态'
$shortcut.Save()
Write-Output $shortcutPath
