using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Logging;
using ParentalControl.Service.Tunnel;
using ParentalControl.Service.Web;

namespace ParentalControl.Tests.Phase5;

/// <summary>POST /api/admin/devices/decline: needs the admin, relays the id and the trimmed reason as devices.decline.</summary>
internal static class VpsDeclineChecks
{
    private sealed class FakeRpc : ITunnelRpc
    {
        public bool Connected { get; set; } = true;
        public List<(string Op, string Args)> Calls { get; } = [];
        public Task<JsonElement?> CallAsync(string op, object? args, CancellationToken ct)
        {
            Calls.Add((op, JsonSerializer.Serialize(args)));
            return Task.FromResult<JsonElement?>(null);
        }
    }

    public static void Run()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        var rpc = new FakeRpc();
        var signedIn = false;
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
        builder.Logging.ClearProviders();
        var app = builder.Build();
        app.MapVpsEndpoints(_ => signedIn, () => rpc);
        app.StartAsync().GetAwaiter().GetResult();
        try
        {
            using var http = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}") };
            int Post(string body)
            {
                using var content = new StringContent(body, Encoding.UTF8, "application/json");
                return (int)http.PostAsync("/api/admin/devices/decline", content).GetAwaiter().GetResult().StatusCode;
            }

            Debug.Assert(Post("""{"id":"d1","reason":"nope"}""") == 401 && rpc.Calls.Count == 0, "Decline needs the admin");
            signedIn = true;
            Debug.Assert(Post("""{"id":"d1","reason":"  bukan HP kamu "}""") == 200, "Decline answers 200");
            Debug.Assert(rpc.Calls.Count == 1 && rpc.Calls[0].Op == "devices.decline"
                && rpc.Calls[0].Args == """{"id":"d1","reason":"bukan HP kamu"}""", "Decline relays the id and the trimmed reason: " + rpc.Calls.ElementAtOrDefault(0).Args);
            Post("""{"id":"d2"}""");
            Debug.Assert(rpc.Calls[1].Args == """{"id":"d2","reason":""}""", "The reason is optional");
            Post($$"""{"id":"d3","reason":"{{new string('x', 300)}}"}""");
            Debug.Assert(JsonDocument.Parse(rpc.Calls[2].Args).RootElement.GetProperty("reason").GetString()!.Length == 200, "The reason is cut at 200 characters");
            Debug.Assert(Post("""{"reason":"x"}""") == 400 && Post("not json") == 400 && rpc.Calls.Count == 3, "No id is a bad request and nothing is relayed");
            rpc.Connected = false;
            Debug.Assert(Post("""{"id":"d1"}""") == 503, "Offline tunnel is 503");
        }
        finally
        {
            app.StopAsync().GetAwaiter().GetResult();
            app.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
        Console.WriteLine("   ✓ VpsDeclineChecks");
    }
}
