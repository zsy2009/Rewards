using System.Diagnostics;

namespace RewardsLauncher;

internal sealed class DeviceForm : Form
{
    private sealed record Row(string Id, string Name, LocalDevice? Local, CloudDevice? Cloud);

    private readonly DeviceManagement _manager;
    private readonly TextBox _name = new() { Dock = DockStyle.Fill, MaxLength = 32, PlaceholderText = "例如 妈妈的手机", AccessibleName = "手机名称" };
    private readonly Label _summary = new() { AutoSize = true };
    private readonly Label _feedback = new() { AutoSize = true, MaximumSize = new Size(650, 0) };
    private readonly ListView _devices = new()
    {
        Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, MultiSelect = false,
        HeaderStyle = ColumnHeaderStyle.Nonclickable, AccessibleName = "开通记录", ShowItemToolTips = true,
    };
    private readonly Button _setup = Button("初次设置");
    private readonly Button _refresh = Button("刷新");
    private readonly Button _generate = Button("生成开通码");
    private readonly Button _retry = Button("重试开通");
    private readonly Button _open = Button("打开安装包位置");
    private readonly Button _copy = Button("复制开通码");
    private readonly Button _revoke = Button("撤销开通");
    private bool _busy;
    private bool _ready;

    public DeviceForm(LauncherSettings settings)
    {
        _manager = new DeviceManagement(settings);
        Text = "开通码管理";
        Font = new Font("Microsoft YaHei UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(740, 430);
        MinimumSize = new Size(700, 410);
        StartPosition = FormStartPosition.CenterParent;
        MinimizeBox = false;
        ShowInTaskbar = false;

        var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 6, Dock = DockStyle.Fill, Padding = new Padding(16) };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(_summary, 0, 0);
        layout.Controls.Add(Buttons(_setup, _refresh), 0, 1);

        var create = new TableLayoutPanel { AutoSize = true, ColumnCount = 3, Dock = DockStyle.Fill, Margin = new Padding(0, 5, 0, 5) };
        create.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        create.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        create.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        create.Controls.Add(new Label { Text = "手机名称", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 0);
        create.Controls.Add(_name, 1, 0);
        create.Controls.Add(_generate, 2, 0);
        layout.Controls.Add(create, 0, 2);

        _devices.Columns.Add("手机", 290);
        _devices.Columns.Add("状态", 155);
        _devices.Columns.Add("最近连接", 205);
        layout.Controls.Add(_devices, 0, 3);
        layout.Controls.Add(Buttons(_copy, _open, _retry, _revoke), 0, 4);
        layout.Controls.Add(_feedback, 0, 5);
        Controls.Add(layout);

        Shown += async (_, _) => await RefreshAsync();
        _refresh.Click += async (_, _) => await RefreshAsync();
        _setup.Click += async (_, _) => await RunAsync("正在准备设置命令…", async () =>
        {
            Clipboard.SetText(await _manager.PrepareSetupAsync());
            SetFeedback("设置命令已复制。请在阿里云命令助手运行一次。");
            MessageBox.Show(this, "在阿里云轻量应用服务器打开「命令助手 → 执行命令」，选择 Shell，粘贴刚复制的命令并运行。看到「开通码管理已就绪」后，回这里点「刷新」。",
                "初次设置", MessageBoxButtons.OK, MessageBoxIcon.Information);
        });
        _generate.Click += async (_, _) => await RunAsync("正在制作安装包，请稍候…", async () =>
        {
            var displayedNames = _devices.Items.Cast<ListViewItem>().Select(item => ((Row)item.Tag!).Name);
            LocalDevice device = _manager.Add(_name.Text.Trim(), displayedNames);
            _name.Clear();
            await EnableDeviceAsync(device);
        });
        _retry.Click += async (_, _) =>
        {
            if (Selected?.Local is { } device)
                await RunAsync("正在完成开通，请稍候…", () => EnableDeviceAsync(device));
        };
        _devices.SelectedIndexChanged += (_, _) => UpdateButtons();
        _name.TextChanged += (_, _) => UpdateButtons();
        _open.Click += async (_, _) => await RunAsync("正在打开文件夹…", () =>
        {
            if (Selected is { } row)
                Process.Start(new ProcessStartInfo(_manager.PackageDirectory(row.Id)) { UseShellExecute = true })?.Dispose();
            SetFeedback("把安装包发给这台手机，再私下发送对应的开通码。");
            return Task.CompletedTask;
        });
        _copy.Click += async (_, _) => await RunAsync("正在复制…", () =>
        {
            if (Selected is { } row)
                Clipboard.SetText(File.ReadAllText(Path.Combine(_manager.PackageDirectory(row.Id), "开通码.txt")));
            SetFeedback("开通码已复制。请私下发给这台手机的使用者。");
            return Task.CompletedTask;
        });
        _revoke.Click += async (_, _) =>
        {
            if (Selected is not { } row) return;
            string impact = row.Id == "legacy"
                ? "所有使用旧版开通包或手动导入旧连接文件的手机都会断开。需要继续使用的手机请先单独开通。"
                : $"「{row.Name}」会断开。要再次使用，需要生成新的开通码。";
            if (MessageBox.Show(this, impact, "确认撤销开通", MessageBoxButtons.OKCancel, MessageBoxIcon.Question,
                    MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
            await RunAsync("正在撤销…", async () =>
            {
                await _manager.RevokeAsync(row.Id);
                await LoadAsync(row.Id);
                SetFeedback(_ready ? "已撤销这项开通授权。" : "已撤销授权，请刷新列表查看连接状态。");
            });
        };

        FormClosing += (_, e) => { if (_busy && e.CloseReason == CloseReason.UserClosing) e.Cancel = true; };
        _summary.Text = "在这里给家人的安卓手机开通，也可以撤销不再使用的手机。";
        UpdateButtons();
    }

    private Row? Selected => _devices.SelectedItems.Count == 1 ? _devices.SelectedItems[0].Tag as Row : null;

    private Task RefreshAsync() => RunAsync("正在核对设备状态…", () => LoadAsync(Selected?.Id));

    private async Task EnableDeviceAsync(LocalDevice device)
    {
        try { await _manager.OpenDeviceAsync(device); }
        catch
        {
            await LoadAsync(device.Id);
            throw;
        }
        await LoadAsync(device.Id);
        SetFeedback(_ready
            ? $"「{Selected?.Name ?? device.Name}」的开通包已生成。先点「打开安装包位置」。"
            : "开通包已生成。请刷新列表后打开安装包位置并复制开通码。");
    }

    private async Task LoadAsync(string? selection)
    {
        _ready = false;
        var locals = _manager.ReadLocalDevices().ToDictionary(device => device.Id);
        DeviceSnapshot? cloud = null;
        string? error = null;
        if (_manager.HasControlKey)
        {
            try { cloud = await _manager.ReadCloudAsync(); }
            catch (IOException failure) { error = failure.Message; }
        }

        _ready = cloud is not null;
        var states = (cloud?.Devices ?? []).ToDictionary(device => device.Id);
        var ids = locals.Keys.Union(states.Keys);
        var rows = ids.Select(id =>
        {
            var local = locals.GetValueOrDefault(id);
            return new Row(id, local?.Name ?? (id == "legacy" ? DeviceManagement.LegacyName : "手机 " + id[..6]), local, states.GetValueOrDefault(id));
        }).OrderBy(row => row.Id != "legacy").ThenBy(row => row.Id, StringComparer.Ordinal).ToArray();

        var reservedNames = rows.Select(row => row.Name).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var displayedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int index = 0; index < rows.Length; index++)
        {
            var row = rows[index];
            if (!displayedNames.Add(row.Name))
                rows[index] = row with { Name = DeviceManagement.ReserveName(row.Name, reservedNames) };
        }

        _devices.BeginUpdate();
        try
        {
            _devices.Items.Clear();
            foreach (var row in rows.OrderByDescending(row => row.Cloud?.Connected == true).ThenBy(row => row.Name))
            {
                string last = row.Cloud?.LastUsed?.ToLocalTime().ToString("yyyy-MM-dd HH:mm")
                    ?? (cloud?.HistoryAvailable == true ? "尚无记录" : "暂不可查");
                var item = new ListViewItem([row.Name, Status(row), last]) { Tag = row, ToolTipText = row.Name };
                _devices.Items.Add(item);
                if (row.Id == selection) item.Selected = true;
            }
        }
        finally { _devices.EndUpdate(); }

        if (_ready)
        {
            int connected = states.Values.Count(device => device.Connected);
            int inactive = states.Values.Count(IsInactive);
            _summary.Text = $"正在连接 {connected} 项，超过 30 天未连接 {inactive} 项。";
            SetFeedback(rows.Length == 0 ? "填写手机名称后点「生成开通码」。" : "选中一项即可查看开通包或撤销。最近连接以服务器记录为准。");
        }
        else
        {
            _summary.Text = "设备状态尚未同步。";
            SetFeedback(error ?? "第一次使用请点「初次设置」。", error is not null);
        }
    }

    private string Status(Row row)
    {
        if (!_ready) return "待同步";
        if (row.Cloud is null) return "待完成开通";
        if (!row.Cloud.Enabled) return row.Cloud.Connected ? "待断开" : "已撤销";
        if (row.Cloud.Connected) return "正在连接";
        if (IsInactive(row.Cloud)) return "超过 30 天未连接";
        return row.Cloud.LastUsed is null ? "待首次连接" : "已开通";
    }

    private static bool IsInactive(CloudDevice device) => device.Enabled && !device.Connected
        && device.LastUsed is { } last && last < DateTimeOffset.UtcNow.AddDays(-30);

    private async Task RunAsync(string progress, Func<Task> work)
    {
        if (_busy) return;
        _busy = true;
        UpdateButtons();
        SetFeedback(progress);
        try { await work(); }
        catch (Exception error) { SetFeedback(error.Message, true); }
        finally
        {
            _busy = false;
            UpdateButtons();
        }
    }

    private void UpdateButtons()
    {
        var row = Selected;
        _setup.Enabled = _refresh.Enabled = !_busy;
        _name.Enabled = !_busy && _ready;
        _generate.Enabled = !_busy && _ready && _name.Text.Trim().Length > 0;
        _retry.Enabled = _ready && !_busy && row?.Cloud is null && row?.Local is not null;
        _copy.Enabled = _open.Enabled = _ready && !_busy && row?.Cloud?.Enabled == true && _manager.HasPackage(row.Id);
        _revoke.Enabled = _ready && !_busy && (row?.Cloud?.Enabled == true || row?.Cloud?.Connected == true);
    }

    private void SetFeedback(string message, bool error = false)
    {
        _feedback.ForeColor = error ? Color.Firebrick : SystemColors.ControlText;
        _feedback.Text = message;
    }

    private static Button Button(string text) => new() { Text = text, AutoSize = true };

    private static FlowLayoutPanel Buttons(params Button[] buttons)
    {
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 4, 0, 4) };
        panel.Controls.AddRange(buttons);
        return panel;
    }
}
