using System.Security.Cryptography;
using System.Text.Json;

namespace RewardsLauncher;

internal sealed class AdminEntryForm : Form
{
    private readonly AdminEntryPassword _settings;
    private readonly TextBox _current = new()
    {
        Dock = DockStyle.Fill, UseSystemPasswordChar = true, ReadOnly = true, AccessibleName = "当前管理入口密码",
    };
    private readonly TextBox _password = PasswordField("新密码");
    private readonly TextBox _confirm = PasswordField("再输入一次");
    private readonly Label _feedback = new() { AutoSize = true, MaximumSize = new Size(425, 0) };

    public AdminEntryForm(string projectDirectory)
    {
        _settings = new AdminEntryPassword(projectDirectory);
        Text = "管理入口密码";
        Font = new Font("Microsoft YaHei UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(465, 365);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MinimizeBox = false;
        MaximizeBox = false;
        ShowInTaskbar = false;

        var layout = new TableLayoutPanel { ColumnCount = 1, Dock = DockStyle.Fill, Padding = new Padding(18) };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.Controls.Add(new Label { Text = "当前管理入口密码", AutoSize = true });
        layout.Controls.Add(_current);
        var reveal = new CheckBox { Text = "显示密码", AutoSize = true, Margin = new Padding(3, 0, 3, 14) };
        reveal.CheckedChanged += (_, _) => _current.UseSystemPasswordChar = !reveal.Checked;
        layout.Controls.Add(reveal);
        layout.Controls.Add(new Label { Text = "新密码（12 至 128 个字符）", AutoSize = true });
        layout.Controls.Add(_password);
        layout.Controls.Add(new Label { Text = "再输入一次", AutoSize = true });
        layout.Controls.Add(_confirm);
        layout.Controls.Add(_feedback);

        var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 8, 0, 0) };
        var save = new Button { Text = "保存新密码", AutoSize = true };
        var close = new Button { Text = "关闭", AutoSize = true, DialogResult = DialogResult.Cancel };
        save.Click += (_, _) => SavePassword();
        actions.Controls.Add(save);
        actions.Controls.Add(close);
        layout.Controls.Add(actions);
        Controls.Add(layout);
        CancelButton = close;
        AcceptButton = save;

        try { _current.Text = _settings.LoadOrCreate(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException or FormatException or JsonException)
        {
            _feedback.Text = "当前 Windows 账号无法读取入口密码。可以在这里设置新密码。";
        }
    }

    private static TextBox PasswordField(string label) => new()
    {
        Dock = DockStyle.Fill, UseSystemPasswordChar = true, MaxLength = AdminEntryPassword.MaxLength, AccessibleName = label,
    };

    private void SavePassword()
    {
        if (_password.Text != _confirm.Text)
        {
            _feedback.Text = "两次输入的密码不一样，请再确认。";
            _confirm.Focus();
            return;
        }
        try
        {
            _settings.Change(_password.Text);
            _current.Text = _password.Text;
            _password.Clear();
            _confirm.Clear();
            _feedback.Text = "新密码已保存。下次进入管理时请用新密码。";
        }
        catch (ArgumentException error) { _feedback.Text = error.Message; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException)
        {
            _feedback.Text = "无法保存密码，请检查 Windows 当前账号对项目数据目录的写入权限。";
        }
    }
}
