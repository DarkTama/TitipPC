namespace TitipPC.Core.Migration;

/// <summary>Folder deletion for code that runs as SYSTEM: a junction is removed as a link, never followed.</summary>
internal static class SafeDelete
{
    public static bool IsReparsePoint(string path) => (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;

    public static void Folder(string path)
    {
        if (!Directory.Exists(path)) return;
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                // Recursive delete removes junctions inside the tree without entering them.
                Directory.Delete(path, recursive: !IsReparsePoint(path));
                return;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException && attempt < 10)
            {
                Thread.Sleep(300); // a just-stopped process can hold a file for a moment
            }
        }
    }
}
