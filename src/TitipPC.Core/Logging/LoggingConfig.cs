using Serilog;

namespace TitipPC.Core.Logging;

public static class LoggingConfig
{
    // Follows TITIPPC_DATA_DIR like the database, so test and scratch hosts keep their logs to themselves.
    private static string DefaultLogDirectory => Path.Combine(
        Environment.GetEnvironmentVariable("TITIPPC_DATA_DIR") ?? ProductNames.DataDirectory, "logs");

    public static ILogger CreateLogger(string componentName, string? customLogDirectory = null)
    {
        var logDir = customLogDirectory ?? DefaultLogDirectory;
        try
        {
            Directory.CreateDirectory(logDir);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException || ex is IOException)
        {
            logDir = Path.Combine(Path.GetTempPath(), ProductNames.UserFolder, "logs");
            Directory.CreateDirectory(logDir);
        }
        return new LoggerConfiguration()
            .MinimumLevel.Information()
            .WriteTo.File(
                path: Path.Combine(logDir, $"{componentName}-.log"),
                rollingInterval: RollingInterval.Day,
                retainedFileCountLimit: 30,
                outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss.fff} [{Level:u3}] {Message:lj}{NewLine}{Exception}")
            .CreateLogger();
    }
}
