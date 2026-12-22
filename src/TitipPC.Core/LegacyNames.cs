namespace TitipPC.Core;

/// <summary>
/// MIGRATION ONLY: the names of the 2.x install (ParentalControl). Nothing new is created under them. They are read to move
/// an installed PC over and to keep its old usage rows hidden. The counterparts are in <see cref="ProductNames"/>.
/// </summary>
public static class LegacyNames
{
    public const string Service = "ParentalControl.Service";
    /// <summary>The product name 2.x showed, in shortcuts and messages.</summary>
    public const string DisplayName = "Parental Control";
    public const string AgentProcess = "ParentalControl.Agent";
    public const string AdminProcess = "ParentalControl.Admin";
    public const string ServiceProcess = Service;

    public const string DataDirectory = @"C:\ProgramData\ParentalControl";
    public const string InstallDirectory = @"C:\Program Files\ParentalControl";
    public const string UserFolder = "ParentalControl";

    public const string RunValue = "ParentalControlAgent";
    public const string FirewallRule = "Parental Control Web";
    public const string AgentMutexPrefix = @"Global\ParentalControlAgent_";

    public const string GitHubRepo = "DarkTama/WindowsParentalControl";
    public const string UpdaterUserAgent = "WindowsParentalControl-Updater";
    public const string UpdateTempFolder = "ParentalControlUpdate";
    public const string UpdateInstallerFile = "ParentalControlSetup_Update.exe";

    /// <summary>DPAPI entropy 2.x saved the VPS secret with. The migration re-encrypts it.</summary>
    public const string VpsSecretEntropy = "ParentalControl.Vps.v1";
}
