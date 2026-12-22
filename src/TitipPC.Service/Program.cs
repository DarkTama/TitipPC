using Microsoft.Extensions.Hosting.WindowsServices;
using TitipPC.Service.Web;
using TitipPC.Core.Services;
using TitipPC.Core.Data;
using TitipPC.Core.Logging;
using TitipPC.Service;
using TitipPC.Core;
using TitipPC.Core.Migration;

// Installer commands come first: they must not create or open the data folder the way a start does.
if (args.Length > 0 && MigrationCommand.IsCommand(args[0])) return MigrationCommand.Run(args);

DatabaseManager.Initialize();
// Children must not read the database or the VPS secret. A no-op when TITIPPC_DATA_DIR is set.
TitipPC.Core.Setup.DataDirAcl.Apply(Path.GetDirectoryName(DatabaseManager.DatabasePath)!);
AdminSessions.PruneExpired();
var logger = LoggingConfig.CreateLogger("Service");
logger.Information("TitipPC Service starting");

var builder = Host.CreateApplicationBuilder(args);

builder.Services.AddTitipPC(logger);
if (WindowsServiceHelpers.IsWindowsService())
{
    builder.Services.AddSingleton<IHostLifetime>(sp =>
{
    var env = sp.GetRequiredService<IHostEnvironment>();
    var appLifetime = sp.GetRequiredService<IHostApplicationLifetime>();
    var loggerFactory = sp.GetRequiredService<ILoggerFactory>();
    var hostOptions = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<HostOptions>>();
    var serviceOptions = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<WindowsServiceLifetimeOptions>>();
    var sessionTracker = sp.GetRequiredService<SessionTracker>();
    var serilogLogger = sp.GetRequiredService<Serilog.ILogger>();

        return new TitipPCServiceLifetime(
            env, appLifetime, loggerFactory, hostOptions, serviceOptions, sessionTracker, serilogLogger);
    });
}

var host = builder.Build();

var sessionTracker = host.Services.GetRequiredService<SessionTracker>();
sessionTracker.Initialize();

// Only the installed service may delete the old data folder; a scratch or console host never does.
if (WindowsServiceHelpers.IsWindowsService())
{
    host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStarted.Register(() => Task.Run(() =>
    {
        try
        {
            var result = LegacyCleanup.OnServiceStart(ProductNames.DataDirectory, DateTime.Now,
                () => System.ServiceProcess.ServiceController.GetServices().Any(s => s.ServiceName == LegacyNames.Service),
                line => logger.Information("{Line}", line));
            if (result == CleanupResult.Deleted) LegacyCleanup.Record();
        }
        catch (Exception ex)
        {
            logger.Warning(ex, "Could not clean up the old data folder");
        }
    }));
}

host.Run();
return 0;
