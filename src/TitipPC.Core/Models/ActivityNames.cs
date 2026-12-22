using TitipPC.Core.Platform;

namespace TitipPC.Core.Models;

/// <summary>
/// What the activity record calls an app: which processes are ours (never counted as the child's usage), the family chat
/// window, and a readable name for rows that were stored without one.
/// </summary>
public static class ActivityNames
{
    /// <summary>The process key stored for the family chat window; the dashboard shows it as "Chat Keluarga" / "Family chat".</summary>
    public const string FamilyChatProcess = "family-chat";
    public const string FamilyChatName = "Chat Keluarga";

    /// <summary>Window title part that marks the family chat app window of a 2.x VPS (the page sets it).</summary>
    public static readonly string[] ChatWindowNames = ["Keluarga"];

    /// <summary>The chat app of a 3.x VPS. It is the product's name, so only a window titled exactly this is the chat.</summary>
    public static readonly string[] ChatWindowTitles = ["TitipPC"];

    /// <summary>Our own programs. Their windows are not something the child used.</summary>
    public static readonly string[] OwnProcesses = 
    [
        ProductNames.AgentProcess, ProductNames.AdminProcess, ProductNames.ServiceProcess,
        // Rows recorded by a 2.x install stay hidden.
        LegacyNames.AgentProcess, LegacyNames.AdminProcess, LegacyNames.ServiceProcess
    ];

    private static readonly Dictionary<string, string> Known = new(StringComparer.OrdinalIgnoreCase)
    {
        ["msedge"] = "Microsoft Edge",
        ["chrome"] = "Google Chrome",
        ["firefox"] = "Mozilla Firefox",
        ["brave"] = "Brave",
        ["explorer"] = "File Explorer",
        ["RobloxPlayerBeta"] = "Roblox",
        ["RobloxStudioBeta"] = "Roblox Studio",
        ["notepad"] = "Notepad",
        ["WINWORD"] = "Microsoft Word",
        ["EXCEL"] = "Microsoft Excel",
        ["POWERPNT"] = "Microsoft PowerPoint",
        ["Spotify"] = "Spotify",
        ["Discord"] = "Discord",
        ["javaw"] = "Minecraft (Java)",
        ["Taskmgr"] = "Task Manager",
        ["SystemSettings"] = "Settings",
        ["mspaint"] = "Paint"
    };

    private static string Bare(string? processName)
    {
        var p = (processName ?? "").Trim();
        return p.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? p[..^4] : p;
    }

    public static bool IsOwnProcess(string? processName)
    {
        var p = Bare(processName);
        return p.Length > 0 && OwnProcesses.Any(o => o.Equals(p, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>True for a browser window of the family chat app (an Edge/Chrome app window whose title names the chat).</summary>
    public static bool IsChatWindow(string? processName, string? windowTitle) =>
        NoticeRules.ChatInForeground(processName, windowTitle, ChatWindowNames, ChatWindowTitles);

    /// <summary>
    /// The name to show: the family chat, a readable name for well-known programs (so "explorer" is "File Explorer" whatever the
    /// exe calls itself), else the stored display name, else the process name.
    /// </summary>
    public static string Display(string? displayName, string? processName)
    {
        var p = Bare(processName);
        if (p.Equals(FamilyChatProcess, StringComparison.OrdinalIgnoreCase)) return FamilyChatName;
        if (Known.TryGetValue(p, out var known)) return known;
        return !string.IsNullOrWhiteSpace(displayName) ? displayName.Trim() : p;
    }

    /// <summary>SQL predicate (on a column holding the process name) that keeps our own programs out of every usage query.</summary>
    public static string SqlNotOwn(string column) =>
        $"LOWER({column}) NOT IN ({string.Join(", ", OwnProcesses.SelectMany(o => new[] { $"'{o.ToLowerInvariant()}'", $"'{o.ToLowerInvariant()}.exe'" }))})";
}
