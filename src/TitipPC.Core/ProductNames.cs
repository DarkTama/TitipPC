namespace TitipPC.Core;

/// <summary>
/// Every name under which the product is installed on a PC. Code that points at installed state uses these, never a literal.
/// The installer script cannot read them and repeats them.
/// </summary>
public static class ProductNames
{
    public const string Service = "TitipPC.Service";
    public const string AgentProcess = "TitipPC.Agent";
    public const string AdminProcess = "TitipPC.Admin";
    public const string ServiceProcess = Service;

    public const string DataDirectory = @"C:\ProgramData\TitipPC";
    public const string InstallDirectory = @"C:\Program Files\TitipPC";
    /// <summary>Folder name under %LocalAppData% (and under %TEMP% when the data folder cannot be written).</summary>
    public const string UserFolder = "TitipPC";

    /// <summary>
    /// Where the installer and the migration commands write their logs (no secrets in them). Under C:\Windows, where a
    /// standard user can make neither a folder nor a link for SYSTEM to write through.
    /// </summary>
    public static readonly string SetupLogDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Logs", "TitipPC");
    /// <summary>DPAPI entropy of the stored VPS secret.</summary>
    public const string VpsSecretEntropy = "TitipPC.Vps.v1";
    /// <summary>The name /api/health answers with.</summary>
    public const string HealthName = "TitipPC";

    public const string RunValue = "TitipPCAgent";
    public const string FirewallRule = "TitipPC Web";
    /// <summary>The Agent's single-instance mutex; the user name follows.</summary>
    public const string AgentMutexPrefix = @"Global\TitipPCAgent_";

    public const string GitHubRepo = "DarkTama/TitipPC";
    public const string UpdaterUserAgent = "TitipPC-Updater";
    public const string UpdateTempFolder = "TitipPCUpdate";
    public const string UpdateInstallerFile = "TitipPCSetup_Update.exe";
}
