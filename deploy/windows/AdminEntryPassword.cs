using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RewardsLauncher;

internal sealed class AdminEntryPassword(string projectDirectory)
{
    public const int MinLength = 12;
    public const int MaxLength = 128;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly string _file = Path.Combine(projectDirectory, "data", "admin-entry.json");

    private sealed record Settings(string Salt, string Hash, string ProtectedPassword);

    public void Initialize()
    {
        if (File.Exists(_file)) return;
        try { LoadOrCreate(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException
            or FormatException or JsonException)
        {
            // The password panel can report configuration problems while the family service starts.
        }
    }

    public string LoadOrCreate()
    {
        try { return Load(); }
        catch (FileNotFoundException) { }
        catch (DirectoryNotFoundException) { }

        const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        string password = new(Enumerable.Range(0, 16).Select(_ => alphabet[RandomNumberGenerator.GetInt32(alphabet.Length)]).ToArray());
        try { Save(password, overwrite: false); }
        catch (IOException) when (File.Exists(_file)) { return Load(); }
        return password;
    }

    private string Load()
    {
        using var stream = new FileStream(_file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        var settings = JsonSerializer.Deserialize<Settings>(stream, JsonOptions);
        if (string.IsNullOrEmpty(settings?.ProtectedPassword))
            throw new InvalidDataException("管理入口密码文件有误。");

        byte[] clear = ProtectedData.Unprotect(Convert.FromBase64String(settings.ProtectedPassword), null, DataProtectionScope.CurrentUser);
        try { return Encoding.UTF8.GetString(clear); }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }

    public void Change(string password)
    {
        if (password.Length is < MinLength or > MaxLength || string.IsNullOrWhiteSpace(password) || password.Any(char.IsControl))
            throw new ArgumentException("请填写 12 至 128 个字符的密码。");
        Save(password, overwrite: true);
    }

    private void Save(string password, bool overwrite)
    {
        byte[] clear = Encoding.UTF8.GetBytes(password);
        Settings settings;
        try
        {
            byte[] salt = RandomNumberGenerator.GetBytes(16);
            byte[] hash = Rfc2898DeriveBytes.Pbkdf2(clear, salt, 600_000, HashAlgorithmName.SHA256, 32);
            byte[] encrypted = ProtectedData.Protect(clear, null, DataProtectionScope.CurrentUser);
            settings = new(Convert.ToHexStringLower(salt), Convert.ToHexStringLower(hash), Convert.ToBase64String(encrypted));
        }
        finally { CryptographicOperations.ZeroMemory(clear); }

        Directory.CreateDirectory(Path.GetDirectoryName(_file)!);
        string pending = _file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(pending, JsonSerializer.Serialize(settings, JsonOptions));
            File.Move(pending, _file, overwrite);
        }
        finally { File.Delete(pending); }
    }
}
