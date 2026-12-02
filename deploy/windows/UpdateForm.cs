using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RewardsLauncher;

internal sealed class UpdateForm : Form
{
    private const int MaxApkSize = 128 * 1024 * 1024;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private sealed record Release(int VersionCode, string VersionName, int Size, string Sha256)
    {
        public override string ToString() => $"{VersionName} · 版本编号 {VersionCode}";
    }

    private sealed record Notice(int VersionCode, string Notes, DateTimeOffset PublishedAt);

    private readonly string _directory;
    private readonly string _noticeFile;
    private readonly ComboBox _versions = new() { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList, AccessibleName = "安卓版本" };
    private readonly TextBox _notes = new() { Dock = DockStyle.Fill, Multiline = true, ScrollBars = ScrollBars.Vertical, MaxLength = 500, AccessibleName = "升级说明" };
    private readonly Label _current = new() { AutoSize = true, Margin = new Padding(3, 6, 3, 14) };
    private readonly Label _feedback = new() { AutoSize = true, MaximumSize = new Size(520, 0) };
    private readonly Button _publish = new() { Text = "推送升级通知", AutoSize = true };
    private readonly Button _withdraw = new() { Text = "撤回通知", AutoSize = true };
    private Notice? _notice;

    public UpdateForm(string projectDirectory)
    {
        _directory = Path.Combine(projectDirectory, "data", "app-updates");
        _noticeFile = Path.Combine(_directory, "notice.json");
        Text = "更新控制面板";
        Font = new Font("Microsoft YaHei UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(575, 358);
        MinimumSize = new Size(525, 365);
        StartPosition = FormStartPosition.CenterParent;
        MinimizeBox = false;
        MaximizeBox = false;
        ShowInTaskbar = false;

        var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 7, Dock = DockStyle.Fill, Padding = new Padding(18) };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(new Label { Text = "安卓 App 升级", AutoSize = true, Font = new Font(Font, FontStyle.Bold) }, 0, 0);
        layout.Controls.Add(_current, 0, 1);
        layout.Controls.Add(new Label { Text = "选择已归档的版本", AutoSize = true }, 0, 2);

        var chooser = new TableLayoutPanel { AutoSize = true, ColumnCount = 2, Dock = DockStyle.Fill, Margin = new Padding(0, 2, 0, 4) };
        chooser.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        chooser.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        chooser.Controls.Add(_versions, 0, 0);
        var refresh = new Button { Text = "刷新版本", AutoSize = true };
        chooser.Controls.Add(refresh, 1, 0);
        layout.Controls.Add(chooser, 0, 3);

        var notes = new GroupBox { Text = "升级说明（选填）", Dock = DockStyle.Fill, Padding = new Padding(8) };
        notes.Controls.Add(_notes);
        layout.Controls.Add(notes, 0, 4);
        layout.Controls.Add(_feedback, 0, 5);
        var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 8, 0, 0) };
        actions.Controls.Add(_publish);
        actions.Controls.Add(_withdraw);
        var close = new Button { Text = "关闭", AutoSize = true, DialogResult = DialogResult.Cancel };
        actions.Controls.Add(close);
        layout.Controls.Add(actions, 0, 6);
        CancelButton = close;
        Controls.Add(layout);

        refresh.Click += (_, _) => RefreshVersions();
        _publish.Click += (_, _) => Publish();
        _withdraw.Click += (_, _) => Withdraw();
        _versions.SelectedIndexChanged += (_, _) => ApplySelection();
        RefreshVersions();
    }

    private string ApkPath(Release release) =>
        Path.Combine(_directory, "releases", release.VersionCode.ToString(CultureInfo.InvariantCulture), "rewards.apk");

    private Release? ReadRelease(string folder)
    {
        try
        {
            var release = JsonSerializer.Deserialize<Release>(File.ReadAllText(Path.Combine(folder, "release.json")), JsonOptions);
            if (release is null || release.VersionCode < 1
                || Path.GetFileName(folder) != release.VersionCode.ToString(CultureInfo.InvariantCulture)
                || !Regex.IsMatch(release.VersionName ?? "", @"\A[0-9][A-Za-z0-9.+_-]{0,63}\z")
                || !Regex.IsMatch(release.Sha256 ?? "", @"\A[0-9a-f]{64}\z")
                || release.Size is < 1 or > MaxApkSize || new FileInfo(ApkPath(release)).Length != release.Size)
                return null;
            return release;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or JsonException)
        {
            return null;
        }
    }

    private void RefreshVersions(string? message = null)
    {
        int? previous = (_versions.SelectedItem as Release)?.VersionCode;
        _versions.Items.Clear();
        _notice = null;
        _withdraw.Enabled = File.Exists(_noticeFile);
        _current.Text = _withdraw.Enabled ? "当前通知无法读取" : "当前没有升级通知";
        try
        {
            string catalog = Path.Combine(_directory, "releases");
            if (Directory.Exists(catalog))
            {
                var releases = Directory.EnumerateDirectories(catalog).Select(ReadRelease)
                    .OfType<Release>().OrderByDescending(release => release.VersionCode).ToArray();
                _versions.Items.AddRange(releases);
            }
            if (_withdraw.Enabled)
            {
                _notice = JsonSerializer.Deserialize<Notice>(File.ReadAllText(_noticeFile), JsonOptions);
                if (_notice is null || _notice.VersionCode < 1 || _notice.Notes is null || _notice.Notes.Length > 500)
                {
                    _notice = null;
                    throw new JsonException("升级通知数据有误。");
                }
                var release = _versions.Items.OfType<Release>().FirstOrDefault(release => release.VersionCode == _notice.VersionCode);
                _current.Text = release is null
                    ? $"当前通知对应的版本编号 {_notice.VersionCode} 缺少可用安装包"
                    : $"当前通知  {release.VersionName} · {_notice.PublishedAt.ToLocalTime():yyyy-MM-dd HH:mm}";
            }
            SetFeedback(message ?? (_versions.Items.Count == 0
                ? "暂时没有已归档的 APK。用 Build-Apk.ps1 -PrepareRelease 归档版本。"
                : "支持检查更新的旧版 App 会在下次启动时收到提醒。"));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            SetFeedback($"无法读取更新目录。{error.Message}", failed: true);
        }
        _versions.SelectedItem = _versions.Items.OfType<Release>().FirstOrDefault(release => release.VersionCode == (previous ?? _notice?.VersionCode));
        if (_versions.SelectedIndex < 0 && _versions.Items.Count > 0) _versions.SelectedIndex = 0;
        ApplySelection();
    }

    private void ApplySelection()
    {
        var release = _versions.SelectedItem as Release;
        _publish.Enabled = _notes.Enabled = release is not null;
        _notes.Text = _notice is not null && release?.VersionCode == _notice.VersionCode ? _notice.Notes : "";
    }

    private void Publish()
    {
        if (_versions.SelectedItem is not Release release) return;
        string temp = Path.Combine(_directory, $".{Guid.NewGuid():N}.tmp");
        try
        {
            using (var apk = File.OpenRead(ApkPath(release)))
            {
                if (apk.Length != release.Size || !Convert.ToHexString(SHA256.HashData(apk)).Equals(release.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("归档的安装包校验失败，请先恢复原 APK。");
            }
            var notice = new Notice(release.VersionCode, _notes.Text.Trim(), DateTimeOffset.UtcNow);
            try
            {
                File.WriteAllText(temp, JsonSerializer.Serialize(notice, JsonOptions));
                File.Move(temp, _noticeFile, overwrite: true);
            }
            finally
            {
                File.Delete(temp);
            }
            RefreshVersions($"已推送 {release.VersionName} 的升级通知。");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            SetFeedback($"推送失败。{error.Message}", failed: true);
        }
    }

    private void Withdraw()
    {
        try
        {
            File.Delete(_noticeFile);
            RefreshVersions("已撤回升级通知。");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            SetFeedback($"撤回失败。{error.Message}", failed: true);
        }
    }

    private void SetFeedback(string message, bool failed = false)
    {
        _feedback.ForeColor = failed ? Color.Firebrick : SystemColors.ControlText;
        _feedback.Text = message;
    }
}
