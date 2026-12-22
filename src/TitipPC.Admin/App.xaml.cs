using System.Windows;
using TitipPC.Admin.Services;
using TitipPC.Admin.ViewModels;
using TitipPC.Core.Data;
using TitipPC.Core.Setup;
using TitipPC.Shared;

namespace TitipPC.Admin;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        TitipPC.Core.Migration.LegacyUserFiles.CopyOnce(); // before the theme reads ui.json
        DatabaseManager.Initialize();
        ThemeManager.Init(this);
        // The admin's name defaults to this Windows account (set once; changed later in the settings).
        try { AdminNameDetector.SeedIfEmpty(); } catch { /* the name stays empty and falls back to "admin" */ }
        L.Load(this, SettingsRepository.Get(SettingsRepository.KeyLanguagePreset, "id"), SettingsRepository.GetAdminName());

        string? loadError = null;
        try
        {
            UserSync.Apply(UserDiscovery.GetAccounts());
        }
        catch (Exception ex)
        {
            loadError = L.T("admin.children.load_failed", ex.Message);
        }

        var model = new MainViewModel { LoadError = loadError };
        new MainWindow { DataContext = model }.Show();
        model.Start();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        ThemeManager.Shutdown();
        base.OnExit(e);
    }
}
