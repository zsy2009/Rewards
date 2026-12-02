using System.ComponentModel;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RewardsLauncher;

internal sealed record LocalDevice(string Id, string Name);
internal sealed record CloudDevice(string Id, bool Enabled, bool Connected, DateTimeOffset? LastUsed);
internal sealed record DeviceSnapshot(bool Ok, CloudDevice[]? Devices, bool HistoryAvailable, string? Error);

internal sealed class DeviceManagement(LauncherSettings settings)
{
    public const string LegacyName = "旧版共享开通";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly UTF8Encoding Utf8 = new(false);
    private static readonly Regex DeviceId = new(@"\A[0-9a-f]{16}\z");
    private static readonly Regex PublicKeyBlob = new(@"\A[A-Za-z0-9+/=]{1,512}\z");
    private string RelayDirectory => Path.Combine(settings.ProjectDirectory, "data", "relay");
    private string AdminDirectory => Path.Combine(RelayDirectory, "activation-admin");
    private string KnownHosts => Path.Combine(RelayDirectory, "known_hosts");
    private string ControlKey => Path.Combine(AdminDirectory, "control_ed25519");
    public bool HasControlKey => File.Exists(ControlKey);

    public IEnumerable<LocalDevice> ReadLocalDevices()
    {
        if (!Directory.Exists(AdminDirectory)) yield break;
        foreach (string directory in Directory.EnumerateDirectories(AdminDirectory))
        {
            string id = Path.GetFileName(directory);
            if (!DeviceId.IsMatch(id)) continue;
            string path = Path.Combine(directory, "device.json");
            if (!File.Exists(path)) continue;
            var device = JsonSerializer.Deserialize<LocalDevice>(File.ReadAllText(path), JsonOptions);
            if (device is not null && device.Id == id) yield return device;
        }
    }

    public string PackageDirectory(string id)
    {
        RequireDeviceId(id);
        return Path.Combine(RelayDirectory, "开通版-" + id);
    }

    public bool HasPackage(string id) => id != "legacy"
        && File.Exists(Path.Combine(PackageDirectory(id), "家庭积分-开通版.apk"))
        && File.Exists(Path.Combine(PackageDirectory(id), "开通码.txt"));

    public async Task<string> PrepareSetupAsync()
    {
        _ = ReadRelayHost();
        ProtectAdminDirectory();
        await PrepareKeyAsync(ControlKey, "ssh-ed25519");
        string key = ReadPublicKey(ControlKey, "ssh-ed25519");
        string helper = ReadUnixText("device-manager.py").TrimEnd();
        string installer = ReadUnixText("Install-DeviceManager.sh").Replace("@DEVICE_MANAGER_PY@", helper).TrimEnd();
        return $"bash -s -- '{key}' <<'REWARDS_DEVICE_SETUP'\n{installer}\nREWARDS_DEVICE_SETUP\n";
    }

    public async Task<DeviceSnapshot> ReadCloudAsync()
    {
        var result = await SendAsync(new { action = "list" });
        if (result.Devices is null || result.Devices.Any(d => d.Id != "legacy" && !DeviceId.IsMatch(d.Id)))
            throw new IOException("阿里云没有返回有效的设备列表，请重新执行初次设置。");
        return result;
    }

    public LocalDevice Add(string name, IEnumerable<string> displayedNames)
    {
        if (string.IsNullOrWhiteSpace(name) || name.Length > 32 || name.Any(char.IsControl))
            throw new ArgumentException("请填写 32 字以内的手机名称。");
        ProtectAdminDirectory();
        var usedNames = ReadLocalDevices().Select(device => device.Name).Concat(displayedNames)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        usedNames.Add(LegacyName);
        var device = new LocalDevice(Guid.NewGuid().ToString("N")[..16], ReserveName(name.Trim(), usedNames));
        string folder = Path.Combine(AdminDirectory, device.Id);
        Directory.CreateDirectory(folder);
        string pending = Path.Combine(folder, "device.tmp");
        File.WriteAllText(pending, JsonSerializer.Serialize(device, JsonOptions), Utf8);
        File.Move(pending, Path.Combine(folder, "device.json"));
        return device;
    }

    public static string ReserveName(string name, HashSet<string> usedNames)
    {
        string candidate = name;
        for (int number = 2; !usedNames.Add(candidate); number++)
            candidate = $"{name}（{number}）";
        return candidate;
    }

    public async Task OpenDeviceAsync(LocalDevice device)
    {
        RequireDeviceId(device.Id);
        var (host, hostKey) = ReadRelayHost();
        string folder = Path.Combine(AdminDirectory, device.Id);
        string keyPath = Path.Combine(folder, "phone_ecdsa");
        await PrepareKeyAsync(keyPath, "ecdsa-sha2-nistp256");
        if (!HasPackage(device.Id))
        {
            string profilePath = Path.Combine(folder, "connection.json");
            var profile = new
            {
                version = 1, server = host, user = "rewards-dev-" + device.Id,
                origin = settings.Origin.GetLeftPart(UriPartial.Authority), knownHost = hostKey,
                privateKey = File.ReadAllText(keyPath),
            };
            File.WriteAllText(profilePath, JsonSerializer.Serialize(profile, JsonOptions), Utf8);
            string build = Path.Combine(settings.ProjectDirectory, "android", "Build-Apk.ps1");
            var result = await RunAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", build,
                "-RelayProfile", profilePath, "-ActivationId", device.Id], TimeSpan.FromMinutes(5));
            if (result.ExitCode != 0 || !HasPackage(device.Id))
                throw new IOException("安装包制作失败。请检查本机的安卓构建工具，再点「重试开通」。");
        }

        string key = ReadPublicKey(keyPath, "ecdsa-sha2-nistp256");
        await SendAsync(new { action = "authorize", id = device.Id, publicKey = key });
    }

    public async Task RevokeAsync(string id)
    {
        if (id != "legacy") RequireDeviceId(id);
        await SendAsync(new { action = "revoke", id });
    }

    private async Task<DeviceSnapshot> SendAsync(object request)
    {
        if (!HasControlKey) throw new IOException("请先点「初次设置」，连接阿里云。");
        var (host, _) = ReadRelayHost();
        string known = KnownHosts.Replace('\\', '/');
        var response = await RunAsync("ssh.exe", ["-F", "NUL", "-T", "-i", ControlKey,
            "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "HostKeyAlgorithms=ecdsa-sha2-nistp256", "-o", "GlobalKnownHostsFile=NUL",
            "-o", $"UserKnownHostsFile=\"{known}\"", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=6",
            "rewards-control@" + host, "device-manager"], TimeSpan.FromSeconds(20), JsonSerializer.Serialize(request, JsonOptions));
        if (response.ExitCode != 0)
            throw new IOException("无法连接开通管理。请确认已完成「初次设置」，然后点「刷新」。");
        DeviceSnapshot? result;
        try { result = JsonSerializer.Deserialize<DeviceSnapshot>(response.Output.Trim(), JsonOptions); }
        catch (JsonException) { throw new IOException("阿里云未返回设备状态，请检查「初次设置」是否成功。"); }
        if (result is null || !result.Ok)
            throw new IOException("阿里云未完成操作，请刷新列表后重试。" + (result?.Error is { } detail ? $"\n{detail}" : ""));
        return result;
    }

    private (string Host, string Key) ReadRelayHost()
    {
        if (!File.Exists(KnownHosts)) throw new IOException("请先按操作说明接通阿里云中转。");
        string line = File.ReadAllText(KnownHosts).Trim();
        string[] fields = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (fields.Length != 3 || fields[1] != "ecdsa-sha2-nistp256" || !PublicKeyBlob.IsMatch(fields[2])
            || !IPAddress.TryParse(fields[0], out var ip) || ip.AddressFamily != AddressFamily.InterNetwork
            || ip.ToString() != fields[0])
            throw new IOException("中转服务器的地址或身份校验配置有误，请检查原中转设置。");
        return (fields[0], string.Join(' ', fields));
    }

    private string ReadUnixText(string name) => File.ReadAllText(Path.Combine(settings.ProjectDirectory, "deploy", "aliyun", name)).Replace("\r\n", "\n");

    private void ProtectAdminDirectory()
    {
        var folder = Directory.CreateDirectory(AdminDirectory);
        if ((folder.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("开通管理目录不能使用链接。");
        using var identity = WindowsIdentity.GetCurrent();
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);
        foreach (var sid in new[] { identity.User!, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null) })
            security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        folder.SetAccessControl(security);
    }

    private async Task PrepareKeyAsync(string path, string type)
    {
        if (File.Exists(path))
        {
            if (!File.Exists(path + ".pub"))
            {
                var derived = await RunAsync("ssh-keygen.exe", ["-y", "-f", path], TimeSpan.FromSeconds(12));
                if (derived.ExitCode != 0) throw new IOException("现有设备授权文件无法读取。");
                File.WriteAllText(path + ".pub", derived.Output, Utf8);
            }
            _ = ReadPublicKey(path, type);
            return;
        }
        var arguments = new List<string> { "-q", "-N", "", "-f", path, "-C", "family-rewards" };
        arguments.AddRange(type == "ssh-ed25519" ? ["-t", "ed25519"] : ["-t", "ecdsa", "-b", "256", "-m", "PEM"]);
        var result = await RunAsync("ssh-keygen.exe", arguments, TimeSpan.FromSeconds(12));
        if (result.ExitCode != 0) throw new IOException("无法生成新的设备授权，请检查 Windows 的 OpenSSH 工具。");
    }

    private static string ReadPublicKey(string path, string type)
    {
        string[] fields = File.ReadAllText(path + ".pub").Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (fields.Length < 2 || fields[0] != type || !PublicKeyBlob.IsMatch(fields[1]))
            throw new IOException("设备的公开凭据文件格式有误。");
        return fields[0] + " " + fields[1];
    }

    private static void RequireDeviceId(string id)
    {
        if (!DeviceId.IsMatch(id)) throw new ArgumentException("设备编号有误。");
    }

    private async Task<(int ExitCode, string Output)> RunAsync(string executable, IEnumerable<string> args, TimeSpan duration, string? input = null)
    {
        var start = new ProcessStartInfo(executable)
        {
            WorkingDirectory = settings.ProjectDirectory, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = Utf8, StandardOutputEncoding = Utf8, StandardErrorEncoding = Utf8,
        };
        foreach (string argument in args) start.ArgumentList.Add(argument);
        start.Environment["Path"] = Path.GetDirectoryName(settings.NodePath) + Path.PathSeparator + start.Environment["Path"];
        using var process = Process.Start(start) ?? throw new Win32Exception("无法启动本机管理工具。");
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(duration);
        try
        {
            if (input is not null) await process.StandardInput.WriteAsync(input.AsMemory(), timeout.Token);
            process.StandardInput.Close();
            await process.WaitForExitAsync(timeout.Token);
            await error;
            return (process.ExitCode, await output);
        }
        catch (OperationCanceledException)
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
            throw new IOException("操作超时，请刷新确认结果后再试。");
        }
    }
}
