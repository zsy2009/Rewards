using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RewardsLauncher;

internal sealed record LauncherSettings(string ProjectDirectory, string NodePath, string PublicOrigin, int BackendPort)
{
    public const string Database = "FamilyRewards";
    public Uri Origin => new(PublicOrigin);
    public string LogPath => Path.Combine(ProjectDirectory, "data", "launcher-backend.log");

    public static LauncherSettings Load()
    {
        string file = Path.Combine(AppContext.BaseDirectory, "settings.json");
        var settings = JsonSerializer.Deserialize<LauncherSettings>(File.ReadAllText(file));
        if (settings is null || !File.Exists(Path.Combine(settings.ProjectDirectory, "src", "server.mjs")))
            throw new InvalidOperationException("找不到家庭积分的项目目录，请重新安装启动器。");

        if (!Uri.TryCreate(settings.PublicOrigin, UriKind.Absolute, out var origin) || origin.Scheme != "https" ||
            origin.HostNameType != UriHostNameType.Dns || origin.UserInfo.Length != 0 || origin.PathAndQuery != "/" ||
            origin.Fragment.Length != 0 || settings.BackendPort is < 1024 or > 65535)
            throw new InvalidOperationException("启动器的 HTTPS 入口或后端端口配置有误。");

        return settings;
    }
}

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        try
        {
            var settings = LauncherSettings.Load();
            string identity = Path.GetFullPath(settings.ProjectDirectory).ToUpperInvariant();
            string name = "Local\\FamilyRewards-" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(identity)));
            using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-Activate");
            using var instance = new Mutex(true, name, out bool firstInstance);
            if (!firstInstance)
            {
                activate.Set();
                return;
            }

            new AdminEntryPassword(settings.ProjectDirectory).Initialize();
            using var form = new LauncherForm(settings, activate);
            Application.Run(form);
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "家庭积分启动器", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
