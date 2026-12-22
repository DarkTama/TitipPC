using TitipPC.Core.Data;
using TitipPC.Core.Models;

namespace TitipPC.Core.Migration;

public enum CleanupResult
{
    /// <summary>Nothing was moved, or the old folder is already gone.</summary>
    NothingToDo,
    NotYet,
    Refused,
    Deleted,
}

/// <summary>
/// The old data folder is the backup of the move. It is deleted 30 days after the move, once the service has started
/// on at least 7 different days since. Called once per start of the installed service.
/// </summary>
public static class LegacyCleanup
{
    public const int MinDays = 30;
    public const int MinStartDays = 7;

    public static CleanupResult OnServiceStart(string newDir, DateTime now, Func<bool> oldServiceInstalled,
        Action<string> log, string legacyDir = LegacyNames.DataDirectory)
    {
        var marker = MigrationMarker.Read(newDir);
        if (marker is not { State: MigrationMarker.Complete, CompletedAt: { } completed }) return CleanupResult.NothingToDo;
        if (!Directory.Exists(legacyDir)) return CleanupResult.NothingToDo;

        var today = now.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        if (now.Date >= completed.Date && !marker.StartDays.Contains(today) && marker.StartDays.Count < MinStartDays)
        {
            marker.StartDays.Add(today);
            marker.Write(newDir);
        }
        if (now - completed < TimeSpan.FromDays(MinDays) || marker.StartDays.Distinct().Count() < MinStartDays)
            return CleanupResult.NotYet;

        if (!SamePath(marker.Source, legacyDir)) { log("Old data kept: the move was not made from " + legacyDir); return CleanupResult.Refused; }
        if (SafeDelete.IsReparsePoint(legacyDir)) { log("Old data kept: the old folder is a link."); return CleanupResult.Refused; }
        // Someone installed the old version again: its data is in use.
        if (oldServiceInstalled()) { log("Old data kept: the old service is installed."); return CleanupResult.Refused; }

        SafeDelete.Folder(legacyDir);
        log("The old data folder was deleted: " + legacyDir);
        return CleanupResult.Deleted;
    }

    /// <summary>The line the admin sees in the activity list.</summary>
    public static void Record() => EventRepository.LogEvent("SYSTEM", EventType.LEGACY_DATA_REMOVED);

    private static bool SamePath(string a, string b) =>
        a.Length > 0 && string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
}
