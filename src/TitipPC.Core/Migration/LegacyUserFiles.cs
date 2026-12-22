namespace TitipPC.Core.Migration;

/// <summary>
/// The per-user look (%LocalAppData%) of a 2.x install, copied once when this user has none yet. The old files stay.
/// The installer cannot do this: it does not run as the children.
/// </summary>
public static class LegacyUserFiles
{
    private static readonly string[] Files = ["widget.json", "ui.json"];

    public static void CopyOnce(string? localAppData = null)
    {
        var root = localAppData ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        foreach (var name in Files)
        {
            try
            {
                var source = Path.Combine(root, LegacyNames.UserFolder, name);
                var target = Path.Combine(root, ProductNames.UserFolder, name);
                if (File.Exists(target) || !File.Exists(source)) continue;
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(source, target, overwrite: false);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } // defaults are used
        }
    }
}
