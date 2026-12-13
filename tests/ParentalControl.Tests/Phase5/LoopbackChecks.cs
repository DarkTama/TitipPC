using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using ParentalControl.Service.Web;
using ParentalControl.Tests.Phase2c;
using ParentalControl.Tests.Phase4;

namespace ParentalControl.Tests.Phase5;

/// <summary>A test host must not listen on the LAN (Windows Firewall asks once per exe path, so once per worktree).
/// Fails when ListenAnyIP is reachable while PARENTAL_CONTROL_WEB_LOOPBACK=1.</summary>
internal static class LoopbackChecks
{
    public static void Run()
    {
        Debug.Assert(Environment.GetEnvironmentVariable("PARENTAL_CONTROL_WEB_LOOPBACK") == "1", "The test harness sets PARENTAL_CONTROL_WEB_LOOPBACK=1");
        Debug.Assert(WebServerHost.LoopbackOnly, "WebServerHost reads the loopback switch");

        // ListenAnyIP may only sit in the else branch of the switch
        var src = File.ReadAllText(Path.Combine(TestPaths.RepoRoot(), "src/ParentalControl.Service/Web/WebServerHost.cs"));
        Debug.Assert(src.Split("ListenAnyIP").Length == 2, "WebServerHost has exactly one ListenAnyIP");
        var idx = src.IndexOf("ListenAnyIP", StringComparison.Ordinal);
        var before = src[Math.Max(0, idx - 120)..idx];
        Debug.Assert(before.Contains("if (LoopbackOnly)") && before.Contains("else"), "ListenAnyIP is reached only when the loopback switch is off");

        // The live test host answers on loopback and refuses on every other local address
        Phase4Host.Ensure();
        var reached = false;
        foreach (var ip in NetworkInterface.GetAllNetworkInterfaces()
                     .SelectMany(n => n.GetIPProperties().UnicastAddresses)
                     .Select(a => a.Address)
                     .Where(a => a.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a)))
        {
            try
            {
                using var c = new TcpClient();
                reached |= c.ConnectAsync(ip, Phase4Host.Port).Wait(1500) && c.Connected;
            }
            catch { }
        }
        Debug.Assert(!reached, "The test host is not reachable on a non-loopback address");
        Console.WriteLine("✅ Loopback Only Checks Passed.");
    }
}
