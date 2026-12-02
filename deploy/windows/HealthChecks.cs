using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;

namespace RewardsLauncher;

internal enum CheckState { Waiting, Normal, Failed }

internal readonly record struct CheckResult(CheckState State, string Detail)
{
    public bool Ok => State == CheckState.Normal;
    public static CheckResult Wait(string detail) => new(CheckState.Waiting, detail);
    public static CheckResult Pass(string detail) => new(CheckState.Normal, detail);
    public static CheckResult Fail(string detail) => new(CheckState.Failed, detail);
}

internal sealed class HealthChecks(LauncherSettings settings) : IDisposable
{
    private const string Globalping = "https://api.globalping.io/v1/measurements";
    private readonly HttpClient _direct = CreateClient();
    private readonly HttpClient _lucky = CreateClient(IPAddress.IPv6Loopback);
    private readonly HttpClient _ipv6 = CreateClient(IPAddress.Parse("2400:3200::1"));
    private Uri DnsUrl => new($"https://dns.alidns.com/resolve?name={Uri.EscapeDataString(settings.Origin.IdnHost)}&type=AAAA");

    public Task<CheckResult> BackendAsync() => RunAsync(async () =>
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{settings.BackendPort}/healthz");
        request.Headers.Host = settings.Origin.Authority;
        request.Headers.Add("X-Forwarded-Proto", "https");
        return await GetHealthAsync(_direct, request, $"127.0.0.1:{settings.BackendPort} 响应正常");
    });

    public Task<CheckResult> LuckyAsync() => RunAsync(async () =>
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(settings.Origin, "/healthz"));
        return await GetHealthAsync(_lucky, request, $"本机 IPv6 端口 {settings.Origin.Port}，证书与转发正常");
    });

    public Task<CheckResult> DnsAsync() => RunAsync(async () =>
    {
        using var response = await _direct.GetFromJsonAsync<JsonDocument>(DnsUrl);
        var dns = response!.RootElement;
        if (dns.GetProperty("Status").GetInt32() != 0)
            return CheckResult.Fail("公共 DNS 返回解析错误");
        if (!dns.TryGetProperty("Answer", out var answers))
            return CheckResult.Fail("公网没有 AAAA 记录");

        var addresses = answers.EnumerateArray()
            .Where(answer => answer.GetProperty("type").GetInt32() == 28)
            .Select(answer => IPAddress.Parse(answer.GetProperty("data").GetString()!))
            .Distinct()
            .ToArray();
        if (addresses.Length == 0) return CheckResult.Fail("公网没有 AAAA 记录");
        var local = NetworkInterface.GetAllNetworkInterfaces()
            .Where(adapter => adapter.OperationalStatus == OperationalStatus.Up)
            .SelectMany(adapter => adapter.GetIPProperties().UnicastAddresses)
            .Select(unicast => unicast.Address)
            .ToHashSet();
        string detail = string.Join(", ", addresses.AsEnumerable());
        return addresses.All(local.Contains)
            ? CheckResult.Pass($"AAAA 与本机一致 · {detail}")
            : CheckResult.Fail($"AAAA 与本机地址不一致 · {detail}");
    });

    public Task<CheckResult> OutboundAsync() => RunAsync(async () =>
    {
        var watch = Stopwatch.StartNew();
        using var response = await _ipv6.GetAsync(DnsUrl);
        return response.IsSuccessStatusCode
            ? CheckResult.Pass($"可经 IPv6 访问阿里公共 DNS · {watch.ElapsedMilliseconds} 毫秒")
            : CheckResult.Fail($"IPv6 已连接，探测返回 HTTP {(int)response.StatusCode}");
    });

    public Task<CheckResult> InboundAsync() => RunAsync(async () =>
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(18));
        var request = new
        {
            type = "http",
            target = settings.Origin.IdnHost,
            limit = 1,
            locations = new[] { new { magic = "China" } },
            measurementOptions = new
            {
                ipVersion = 6,
                protocol = "HTTPS",
                port = settings.Origin.Port,
                request = new { path = "/healthz", method = "GET" },
            },
        };
        using var posted = await _direct.PostAsJsonAsync(Globalping, request, timeout.Token);
        if (!posted.IsSuccessStatusCode)
            return CheckResult.Wait($"外部探测暂不可用（HTTP {(int)posted.StatusCode}）");
        using var reading = await posted.Content.ReadFromJsonAsync<JsonDocument>(cancellationToken: timeout.Token);
        string id = Uri.EscapeDataString(reading!.RootElement.GetProperty("id").GetString()!);

        while (true)
        {
            await Task.Delay(750, timeout.Token);
            using var report = await _direct.GetFromJsonAsync<JsonDocument>($"{Globalping}/{id}", timeout.Token);
            var measurement = report!.RootElement;
            if (measurement.GetProperty("status").GetString() != "finished") continue;
            return ReadInboundResult(measurement);
        }
    });

    public void Dispose()
    {
        _direct.Dispose();
        _lucky.Dispose();
        _ipv6.Dispose();
    }

    public static async Task<CheckResult> RunAsync(Func<Task<CheckResult>> check)
    {
        try { return await check(); }
        catch (OperationCanceledException) { return CheckResult.Fail("检测超时"); }
        catch (HttpRequestException error)
        {
            return CheckResult.Fail(error.HttpRequestError switch
            {
                HttpRequestError.ConnectionError => "无法建立连接",
                HttpRequestError.NameResolutionError => "无法解析域名",
                HttpRequestError.SecureConnectionError => "HTTPS 握手失败，请检查证书和系统时间。",
                _ => error.Message,
            });
        }
        catch (Exception error) { return CheckResult.Fail(error.Message); }
    }

    private static async Task<CheckResult> GetHealthAsync(HttpClient client, HttpRequestMessage request, string detail)
    {
        using var response = await client.SendAsync(request);
        if (!response.IsSuccessStatusCode) return CheckResult.Fail($"健康检查返回 HTTP {(int)response.StatusCode}");
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        return body!.RootElement.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True
            ? CheckResult.Pass(detail)
            : CheckResult.Fail("健康检查响应格式有误");
    }

    private static CheckResult ReadInboundResult(JsonElement measurement)
    {
        var entry = measurement.GetProperty("results")[0];
        string city = entry.GetProperty("probe").GetProperty("city").GetString() ?? "外部探测节点";
        var result = entry.GetProperty("result");
        if (!result.TryGetProperty("resolvedAddress", out var resolved) ||
            !IPAddress.TryParse(resolved.GetString(), out var address) || address.AddressFamily != AddressFamily.InterNetworkV6)
            return CheckResult.Fail($"{city} 未解析到 IPv6 地址");
        if (!result.TryGetProperty("tls", out var tls) || tls.ValueKind != JsonValueKind.Object ||
            !tls.TryGetProperty("authorized", out var authorized) || authorized.ValueKind != JsonValueKind.True)
            return CheckResult.Fail($"{city} 未能建立可信的 IPv6 HTTPS 连接");
        return CheckResult.Pass($"{city} 可连接公网 IPv6，证书有效 · {DateTime.Now:HH:mm:ss}");
    }

    private static HttpClient CreateClient(IPAddress? address = null)
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            AllowAutoRedirect = false,
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
        };
        if (address is not null)
        {
            handler.ConnectCallback = async (context, cancellationToken) =>
            {
                var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
                try
                {
                    await socket.ConnectAsync(address, context.DnsEndPoint.Port, cancellationToken);
                    return new NetworkStream(socket, ownsSocket: true);
                }
                catch
                {
                    socket.Dispose();
                    throw;
                }
            };
        }
        return new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(6) };
    }
}
