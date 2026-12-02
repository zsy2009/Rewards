using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;

namespace RewardsLauncher;

internal sealed class LauncherForm : Form
{
    private enum Component { Backend, Database, Lucky, Dns, Outbound, Inbound }

    private readonly LauncherSettings _settings;
    private readonly BackendProcess _backend;
    private readonly HealthChecks _checks;
    private readonly NotifyIcon _tray;
    private readonly ContextMenuStrip _menu = new();
    private readonly System.Windows.Forms.Timer _refreshTimer = new() { Interval = 30_000 };
    private readonly System.Windows.Forms.Timer _activationTimer = new() { Interval = 350 };
    private readonly Dictionary<Component, ListViewItem> _rows = new();
    private readonly ListView _status = new()
    {
        Dock = DockStyle.Fill,
        View = View.Details,
        FullRowSelect = true,
        MultiSelect = false,
        HeaderStyle = ColumnHeaderStyle.Nonclickable,
        ShowItemToolTips = true,
    };
    private readonly Label _lastCheck = new() { AutoSize = true, Margin = new Padding(0, 8, 0, 0) };
    private readonly Button _startButton = new() { Text = "启动后端", AutoSize = true };
    private readonly Button _stopButton = new() { Text = "停止后端", AutoSize = true };
    private readonly Button _inboundButton = new() { Text = "检查公网入站", AutoSize = true };
    private readonly ToolStripMenuItem _startItem = new("启动后端");
    private readonly ToolStripMenuItem _stopItem = new("停止后端");
    private readonly ToolStripMenuItem _quitItem = new("退出启动器");
    private Task _refreshTask = Task.CompletedTask;
    private bool _changing;
    private bool _exiting;
    private bool _backendHealthy;
    private bool _stopped;
    private string? _startError;
    private UpdateForm? _updatePanel;
    private DeviceForm? _devicePanel;

    public LauncherForm(LauncherSettings settings, EventWaitHandle activation)
    {
        _settings = settings;
        _backend = new BackendProcess(settings);
        _checks = new HealthChecks(settings);

        Text = "家庭积分启动器";
        Icon = SystemIcons.Application;
        Font = new Font("Microsoft YaHei UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(797, 395);
        MinimumSize = new Size(755, 410);
        StartPosition = FormStartPosition.CenterScreen;

        var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 4, Dock = DockStyle.Fill, Padding = new Padding(16) };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(new Label { AutoSize = true, Text = $"公网入口  {_settings.Origin.GetLeftPart(UriPartial.Authority)}" }, 0, 0);

        var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 6, 0, 6) };
        actions.Controls.Add(MakeButton("打开家庭积分", OpenWebsite));
        actions.Controls.Add(MakeButton("立即检查", RefreshAsync));
        actions.Controls.Add(_inboundButton);
        actions.Controls.Add(_startButton);
        actions.Controls.Add(_stopButton);
        actions.Controls.Add(MakeButton("打开日志", OpenLog));
        actions.Controls.Add(MakeButton("更新控制面板", OpenUpdatePanel));
        actions.Controls.Add(MakeButton("开通码管理", OpenDevicePanel));
        actions.Controls.Add(MakeButton("管理入口密码", OpenAdminEntryPanel));
        layout.Controls.Add(actions, 0, 1);

        _status.Columns.Add("组件", 145);
        _status.Columns.Add("状态", 86);
        _status.Columns.Add("详情", 475);
        _status.SizeChanged += (_, _) => _status.Columns[2].Width = Math.Max(160, _status.ClientSize.Width - _status.Columns[0].Width - _status.Columns[1].Width - 20);
        AddRow(Component.Backend, "Rewards 后端");
        AddRow(Component.Database, "SQL Server");
        AddRow(Component.Lucky, "万吉 HTTPS");
        AddRow(Component.Dns, "公网 DNS");
        AddRow(Component.Outbound, "IPv6 出网");
        AddRow(Component.Inbound, "公网 IPv6 入站");
        SetRow(Component.Inbound, CheckResult.Wait("点击“检查公网入站”使用境内节点测试"));
        layout.Controls.Add(_status, 0, 2);
        _lastCheck.Text = "每 30 秒检测一次。关闭或最小化窗口后继续在托盘运行。";
        layout.Controls.Add(_lastCheck, 0, 3);
        Controls.Add(layout);

        _menu.Items.Add("查看状态", null, (_, _) => ShowStatus());
        _menu.Items.Add("打开家庭积分", null, (_, _) => OpenWebsite());
        _menu.Items.Add("更新控制面板", null, (_, _) => { ShowStatus(); OpenUpdatePanel(); });
        _menu.Items.Add("开通码管理", null, (_, _) => { ShowStatus(); OpenDevicePanel(); });
        _menu.Items.Add("管理入口密码", null, (_, _) => { ShowStatus(); OpenAdminEntryPanel(); });
        _menu.Items.Add("立即检查", null, async (_, _) => await RefreshAsync());
        _menu.Items.Add("检查公网入站", null, async (_, _) => { ShowStatus(); await CheckInboundAsync(); });
        _menu.Items.Add(new ToolStripSeparator());
        _menu.Items.AddRange([_startItem, _stopItem, _quitItem]);
        _tray = new NotifyIcon { Icon = Icon, ContextMenuStrip = _menu, Text = Text, Visible = true };
        _tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) ShowStatus(); };

        _startButton.Click += async (_, _) => await StartBackendAsync();
        _stopButton.Click += async (_, _) => await StopBackendAsync();
        _inboundButton.Click += async (_, _) => await CheckInboundAsync();
        _startItem.Click += async (_, _) => await StartBackendAsync();
        _stopItem.Click += async (_, _) => await StopBackendAsync();
        _quitItem.Click += async (_, _) => await QuitAsync();

        _refreshTimer.Tick += async (_, _) => await RefreshAsync();
        _activationTimer.Tick += async (_, _) =>
        {
            if (!activation.WaitOne(0)) return;
            ShowStatus();
            await StartBackendAsync();
        };
        Shown += async (_, _) => await StartBackendAsync();
        Resize += (_, _) => { if (WindowState == FormWindowState.Minimized) Hide(); };
        FormClosing += (_, e) =>
        {
            if (_exiting || e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            Hide();
        };
        _refreshTimer.Start();
        _activationTimer.Start();
        UpdateActions();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed)
        {
            _exiting = true;
            _refreshTimer.Dispose();
            _activationTimer.Dispose();
            _tray.Dispose();
            _menu.Dispose();
            _backend.Dispose();
            _checks.Dispose();
        }
        base.Dispose(disposing);
    }

    private async Task StartBackendAsync()
    {
        if (_changing || _exiting || _backend.IsRunning) return;
        _changing = true;
        _stopped = false;
        _startError = null;
        UpdateActions();
        SetRow(Component.Backend, CheckResult.Wait("正在启动或检测现有服务"));
        try
        {
            await _refreshTask;
            if ((await _checks.BackendAsync()).Ok || _exiting) return;
            if (LoopbackPortInUse())
            {
                _startError = $"端口 {_settings.BackendPort} 已被占用，请检查现有后端。";
                return;
            }
            _backend.Start();
            var wait = Stopwatch.StartNew();
            while (_backend.IsRunning && !_exiting && wait.Elapsed < TimeSpan.FromSeconds(15))
            {
                if ((await _checks.BackendAsync()).Ok) break;
                await Task.Delay(350);
            }
        }
        catch (Exception error) { _startError = error.Message; }
        finally
        {
            _changing = false;
            if (!_exiting)
            {
                UpdateActions();
                await RefreshAsync();
            }
        }
    }

    private async Task StopBackendAsync()
    {
        if (_changing || _exiting || !_backend.IsRunning) return;
        _changing = true;
        UpdateActions();
        SetRow(Component.Backend, CheckResult.Wait("正在停止后端"));
        try
        {
            await _refreshTask;
            if (_exiting) return;
            await _backend.StopAsync();
            _stopped = true;
        }
        catch (Exception error) { _startError = error.Message; }
        finally
        {
            _changing = false;
            if (!_exiting)
            {
                UpdateActions();
                await RefreshAsync();
            }
        }
    }

    private Task RefreshAsync()
    {
        if (_exiting || _changing || !_refreshTask.IsCompleted) return _refreshTask;
        _refreshTask = ReadStatusAsync();
        return _refreshTask;
    }

    private async Task ReadStatusAsync()
    {
        var results = await Task.WhenAll(_checks.BackendAsync(), HealthChecks.RunAsync(_backend.CheckDatabaseAsync),
            _checks.LuckyAsync(), _checks.DnsAsync(), _checks.OutboundAsync());
        if (_exiting || _changing) return;

        _backendHealthy = results[0].Ok;
        var backend = _backendHealthy
            ? CheckResult.Pass($"{results[0].Detail} · {(_backend.IsRunning ? "由启动器管理" : "由其他方式启动")}")
            : _stopped ? CheckResult.Wait("已停止，点击“启动后端”可恢复")
            : CheckResult.Fail(_startError ?? _backend.ExitDetail ?? results[0].Detail);
        SetRow(Component.Backend, backend);
        SetRow(Component.Database, results[1]);
        SetRow(Component.Lucky, results[2]);
        SetRow(Component.Dns, results[3]);
        SetRow(Component.Outbound, results[4]);
        bool healthy = results.All(result => result.Ok);
        _tray.Icon = healthy || _stopped ? Icon : SystemIcons.Warning;
        _tray.Text = $"家庭积分 · {(healthy ? "服务正常" : _stopped ? "后端已停止" : "请查看状态")}";
        _lastCheck.Text = $"上次检测  {DateTime.Now:HH:mm:ss}    每 30 秒更新 · 关闭窗口可收进托盘";
        UpdateActions();
    }

    private async Task CheckInboundAsync()
    {
        if (!_inboundButton.Enabled || _exiting) return;
        _inboundButton.Enabled = false;
        SetRow(Component.Inbound, CheckResult.Wait("正在由境内节点连接 HTTPS 入口"));
        var result = await _checks.InboundAsync();
        if (_exiting) return;
        SetRow(Component.Inbound, result);
        _inboundButton.Enabled = true;
    }

    private async Task QuitAsync()
    {
        if (_changing || _exiting) return;
        _exiting = true;
        UpdateActions();
        try { await _backend.StopAsync(); }
        catch (Exception error)
        {
            _exiting = false;
            UpdateActions();
            ShowStatus();
            MessageBox.Show(this, error.Message, "无法停止后端", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        Close();
    }

    private void UpdateActions()
    {
        bool owned = _backend.IsRunning;
        _startButton.Enabled = _startItem.Enabled = !_changing && !_exiting && !owned && !_backendHealthy;
        _stopButton.Enabled = _stopItem.Enabled = !_changing && !_exiting && owned;
        _quitItem.Enabled = !_changing && !_exiting;
        _quitItem.Text = owned ? "停止后端并退出" : "退出启动器";
    }

    private bool LoopbackPortInUse() => IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(listener =>
        listener.Port == _settings.BackendPort && (listener.Address.Equals(IPAddress.Loopback) || listener.Address.Equals(IPAddress.Any)));

    private void ShowStatus()
    {
        if (_exiting) return;
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Show();
        Activate();
    }

    private void OpenWebsite() => Open(_settings.Origin.AbsoluteUri);

    private void OpenAdminEntryPanel()
    {
        using var panel = new AdminEntryForm(_settings.ProjectDirectory);
        panel.ShowDialog(this);
    }

    private void OpenUpdatePanel()
    {
        if (_updatePanel is not null)
        {
            _updatePanel.Activate();
            return;
        }
        using var panel = new UpdateForm(_settings.ProjectDirectory);
        _updatePanel = panel;
        try { panel.ShowDialog(this); }
        finally { _updatePanel = null; }
    }

    private void OpenDevicePanel()
    {
        if (_devicePanel is not null)
        {
            _devicePanel.Activate();
            return;
        }
        using var panel = new DeviceForm(_settings);
        _devicePanel = panel;
        try { panel.ShowDialog(this); }
        finally { _devicePanel = null; }
    }

    private void OpenLog()
    {
        if (File.Exists(_settings.LogPath)) Open(_settings.LogPath);
        else MessageBox.Show(this, "启动器启动后端后会生成日志。", Text);
    }

    private void Open(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true })?.Dispose(); }
        catch (Exception error) { MessageBox.Show(this, error.Message, Text); }
    }

    private void AddRow(Component component, string label)
    {
        var row = new ListViewItem([label, "待检测", ""]);
        _rows.Add(component, row);
        _status.Items.Add(row);
    }

    private void SetRow(Component component, CheckResult result)
    {
        var row = _rows[component];
        row.UseItemStyleForSubItems = false;
        row.SubItems[1].Text = result.State switch
        {
            CheckState.Normal => "正常",
            CheckState.Failed => "异常",
            _ => "待检测",
        };
        row.SubItems[1].ForeColor = result.State switch
        {
            CheckState.Normal => Color.DarkGreen,
            CheckState.Failed => Color.Firebrick,
            _ => SystemColors.GrayText,
        };
        row.SubItems[2].Text = result.Detail;
        row.ToolTipText = result.Detail;
    }

    private static Button MakeButton(string text, Action execute)
    {
        var button = new Button { Text = text, AutoSize = true };
        button.Click += (_, _) => execute();
        return button;
    }

    private static Button MakeButton(string text, Func<Task> execute)
    {
        var button = new Button { Text = text, AutoSize = true };
        button.Click += async (_, _) => await execute();
        return button;
    }
}
