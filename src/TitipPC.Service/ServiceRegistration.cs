using Microsoft.Extensions.DependencyInjection;
using TitipPC.Core.Services;
using TitipPC.Service.Web;

namespace TitipPC.Service;

/// <summary>The service's DI registrations, shared by Program.cs and the test that validates them.</summary>
public static class ServiceRegistration
{
    public static IServiceCollection AddTitipPC(this IServiceCollection services, Serilog.ILogger logger)
    {
        services.AddSingleton(logger);
        services.AddSingleton<TelegramBotService>();
        services.AddSingleton<SessionTracker>();
        services.AddHostedService<UsageMonitorWorker>();
        services.AddHostedService<TurnWorker>();
        services.AddHostedService<TelegramWorker>();
        services.AddHostedService<TitipPC.Service.Tunnel.TunnelWorker>();
        // Factory: the monitor also has a test constructor, and the default activator refuses two candidates.
        services.AddHostedService(sp => new TitipPC.Service.Tunnel.VpsHealthMonitor(
            sp.GetRequiredService<TelegramBotService>(), sp.GetRequiredService<Serilog.ILogger>()));
        services.AddHostedService<WebServerHost>();
        return services;
    }
}
