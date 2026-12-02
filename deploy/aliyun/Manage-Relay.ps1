[CmdletBinding()]
param(
    [ValidateSet('Start', 'Status', 'Stop')] [string] $Action = 'Status',
    [string] $ServerIpv4 = '47.100.163.218',
    [ValidateRange(1, 65535)] [int] $TlsPort = 8443
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$directory = Join-Path $project 'data\relay'
$relayScript = Join-Path $PSScriptRoot 'Start-Relay.ps1'
$pidFile = Join-Path $directory 'background.pid'
$relayLog = Join-Path $directory 'background.log'
$relayError = Join-Path $directory 'background-error.log'

function Get-RelayProcess {
    $relayPid = 0
    if (!(Test-Path -LiteralPath $pidFile) -or
        ![int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref] $relayPid) -or $relayPid -lt 1) {
        return
    }
    $instance = Get-CimInstance Win32_Process -Filter "ProcessId = $relayPid"
    if ($instance -and $instance.Name -eq 'powershell.exe' -and $instance.CommandLine -and
        $instance.CommandLine.IndexOf('"' + $relayScript + '"', [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $instance.CommandLine -match '\s-KeepConnected(?:\s|$)') {
        $instance
    }
}

$mutex = [System.Threading.Mutex]::new($false, 'Local\FamilyRewards-IPv4-Relay-Management')
$locked = $false
try {
    try { $locked = $mutex.WaitOne(5000) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw '另一个窗口正在管理中转，请稍后重试。' }
    $relayProcess = Get-RelayProcess

    if ($Action -eq 'Start' -and !$relayProcess) {
        if ([uri]::CheckHostName($ServerIpv4) -ne [UriHostNameType]::IPv4) { throw '请填写服务器的 IPv4 地址。' }
        foreach ($name in @('known_hosts', 'home_ed25519')) {
            if (!(Test-Path -LiteralPath (Join-Path $directory $name))) { throw '请先运行 Prepare-Relay.ps1。' }
        }
        $runner = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $runnerArgs = @('-NoProfile', '-File', ('"' + $relayScript + '"'), '-ServerIpv4', $ServerIpv4, '-TlsPort', $TlsPort, '-KeepConnected')
        $started = Start-Process -FilePath $runner -ArgumentList $runnerArgs -WorkingDirectory $project -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput $relayLog -RedirectStandardError $relayError
        Set-Content -LiteralPath $pidFile -Value $started.Id -Encoding ascii
        Write-Output "已启动后台中转进程（PID $($started.Id)）。"
        return
    }

    if (!$relayProcess) {
        Write-Output '后台中转未运行。'
        return
    }
    if ($Action -eq 'Stop') {
        & taskkill.exe /PID $relayProcess.ProcessId /T /F | Out-Null
        if ($LASTEXITCODE -ne 0 -and (Get-RelayProcess)) { throw '停止中转进程失败。' }
        Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
        Write-Output '已停止后台中转。'
        return
    }
    Write-Output "后台中转进程正在运行（PID $($relayProcess.ProcessId)）。"
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
