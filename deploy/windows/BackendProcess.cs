using System.Diagnostics;
using System.Text;

namespace RewardsLauncher;

internal sealed class BackendProcess(LauncherSettings settings) : IDisposable
{
    private readonly object _logLock = new();
    private Process? _child;

    public bool IsRunning => _child is { HasExited: false };
    public string? ExitDetail => _child is { HasExited: true }
        ? $"后端进程已退出（{_child.ExitCode}），可查看日志。"
        : null;

    public void Start()
    {
        if (IsRunning) return;
        _child?.Dispose();
        _child = null;
        var startInfo = CreateStartInfo("src/server.mjs");
        startInfo.RedirectStandardInput = true;
        startInfo.RedirectStandardOutput = true;
        startInfo.StandardOutputEncoding = Encoding.UTF8;
        startInfo.Environment["REWARDS_TRAY_LAUNCHER"] = "1";

        var child = new Process { StartInfo = startInfo };
        child.OutputDataReceived += (_, args) => Log(args.Data);
        child.ErrorDataReceived += (_, args) => Log(args.Data);
        try
        {
            if (!child.Start()) throw new InvalidOperationException("无法启动 Node.js 后端。");
        }
        catch
        {
            child.Dispose();
            throw;
        }

        _child = child;
        Log($"启动进程 PID {child.Id}");
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();
    }

    public async Task StopAsync()
    {
        if (_child is not { HasExited: false } child) return;
        CloseInput(child);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        try
        {
            await child.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            Terminate(child);
            await child.WaitForExitAsync();
        }
        Log($"停止进程 PID {child.Id}（退出代码 {child.ExitCode}）");
    }

    public async Task<CheckResult> CheckDatabaseAsync()
    {
        using var probe = Process.Start(CreateStartInfo("deploy/windows/check-database.mjs"))!;
        Task<string> errorText = probe.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        try
        {
            await probe.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            Terminate(probe);
            return CheckResult.Fail("数据库查询超时，请检查 SQL Server 服务和 Windows 账号权限。");
        }

        string detail = (await errorText).Trim().Split('\n')[0].Trim();
        return probe.ExitCode == 0
            ? CheckResult.Pass($"{LauncherSettings.Database} 可连接并读取数据表")
            : CheckResult.Fail(detail.Length > 0 ? detail : "数据库查询失败");
    }

    public void Dispose()
    {
        if (_child is not { } child) return;
        _child = null;
        CloseInput(child);
        child.Dispose();
    }

    private ProcessStartInfo CreateStartInfo(string entry)
    {
        if (!File.Exists(settings.NodePath))
            throw new InvalidOperationException("找不到 Node.js，请重新运行安装脚本指定 node.exe。");

        var info = new ProcessStartInfo(settings.NodePath)
        {
            WorkingDirectory = settings.ProjectDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
        };
        info.ArgumentList.Add(entry);
        info.Environment.Remove("REWARDS_LAN_IP");
        info.Environment["REWARDS_SQL_DATABASE"] = LauncherSettings.Database;
        info.Environment["REWARDS_PORT"] = settings.BackendPort.ToString();
        info.Environment["REWARDS_PUBLIC_ORIGIN"] = settings.Origin.GetLeftPart(UriPartial.Authority);
        return info;
    }

    private static void CloseInput(Process child)
    {
        try { child.StandardInput.Close(); }
        catch (IOException) { }
    }

    private static void Terminate(Process child)
    {
        try { if (!child.HasExited) child.Kill(entireProcessTree: true); }
        catch (InvalidOperationException) when (child.HasExited) { }
    }

    private void Log(string? message)
    {
        if (string.IsNullOrWhiteSpace(message)) return;
        try
        {
            lock (_logLock)
                File.AppendAllText(settings.LogPath, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {message}{Environment.NewLine}");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
