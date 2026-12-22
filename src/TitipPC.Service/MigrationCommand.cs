using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using TitipPC.Core;
using TitipPC.Core.Migration;

namespace TitipPC.Service;

/// <summary>
/// The commands the installer runs in TitipPC.Service.exe. They end the process before any host is built.
///   migrate-from-2x    [--from dir] [--to dir] [--log dir]
///   complete-migration [--to dir] [--log dir]
///   rollback-migration [--to dir] [--log dir]
///   prepare-data-folder [--to dir] [--log dir]
///   wait-healthy       [--timeout seconds] [--port n] [--log dir]
/// </summary>
public static class MigrationCommand
{
    public const string Migrate = "migrate-from-2x";
    public const string Complete = "complete-migration";
    public const string Rollback = "rollback-migration";
    public const string WaitHealthy = "wait-healthy";
    public const string PrepareData = "prepare-data-folder";

    public static bool IsCommand(string name) => name is Migrate or Complete or Rollback or WaitHealthy or PrepareData;

    public static int Run(string[] args)
    {
        var options = new Dictionary<string, string>();
        for (var i = 1; i + 1 < args.Length; i += 2) options[args[i]] = args[i + 1];
        var known = args[0] switch
        {
            Migrate => new[] { "--from", "--to", "--log" },
            WaitHealthy => ["--timeout", "--port", "--log"],
            _ => ["--to", "--log"],
        };
        if (args.Length % 2 != 1 || options.Keys.Any(k => !known.Contains(k)))
        {
            Console.Error.WriteLine("Unknown or incomplete option.");
            return (int)MigrationCode.BadArguments;
        }

        var log = Logger(options.GetValueOrDefault("--log"));
        var to = options.GetValueOrDefault("--to") ?? ProductNames.DataDirectory;
        try
        {
            return args[0] switch
            {
                Migrate => (int)new MigrationFrom2x { OldDir = options.GetValueOrDefault("--from") ?? LegacyNames.DataDirectory, NewDir = to, Log = log }.Run(),
                Complete => (int)MigrationFrom2x.Complete(to, log, DateTime.Now),
                Rollback => (int)MigrationFrom2x.Rollback(to, log),
                PrepareData => (int)MigrationFrom2x.PrepareDataFolder(to, log),
                _ => (int)Wait(options, log),
            };
        }
        catch (Exception e)
        {
            log($"{args[0]} FAILED: {e.GetType().Name}: {e.Message}");
            return (int)MigrationCode.Unexpected;
        }
    }

    private static MigrationCode Wait(Dictionary<string, string> options, Action<string> log)
    {
        var seconds = int.TryParse(options.GetValueOrDefault("--timeout"), NumberStyles.None, CultureInfo.InvariantCulture, out var s) ? s : 60;
        var port = WebAddress.Port(options.GetValueOrDefault("--port") ?? Environment.GetEnvironmentVariable("TITIPPC_WEB_PORT"));
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(3) };
        var clock = Stopwatch.StartNew();
        var last = "no answer";
        do
        {
            try
            {
                using var answer = JsonDocument.Parse(http.GetStringAsync($"http://127.0.0.1:{port}/api/health").GetAwaiter().GetResult());
                var app = answer.RootElement.GetProperty("app").GetString();
                var version = answer.RootElement.GetProperty("version").GetString();
                if (app == ProductNames.HealthName && version == AppVersion.Current)
                {
                    log($"wait-healthy: version {version} answers on port {port}.");
                    return MigrationCode.Ok;
                }
                last = "another program or version answers";
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException or KeyNotFoundException or InvalidOperationException)
            {
                last = e.Message;
            }
            Thread.Sleep(500);
        } while (clock.Elapsed < TimeSpan.FromSeconds(seconds));
        log($"wait-healthy FAILED: nothing healthy on port {port} after {seconds} s ({last}).");
        return MigrationCode.NotHealthy;
    }

    /// <summary>Appends to migration.log in the installer log folder; a log that cannot be written never stops a step.</summary>
    private static Action<string> Logger(string? folder)
    {
        var dir = folder ?? ProductNames.SetupLogDirectory;
        try
        {
            Directory.CreateDirectory(dir);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        var file = Path.Combine(dir, "migration.log");
        return line =>
        {
            Console.WriteLine(line);
            try { File.AppendAllText(file, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} {line}{Environment.NewLine}"); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        };
    }
}
