using Microsoft.Extensions.Hosting.WindowsServices;
using TitipPC.Service.Web;
using TitipPC.Core.Services;
using TitipPC.Core.Data;
using TitipPC.Core.Logging;
using TitipPC.Service;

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

host.Run();
