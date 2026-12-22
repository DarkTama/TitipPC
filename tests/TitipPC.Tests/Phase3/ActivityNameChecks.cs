using System.Diagnostics;
using TitipPC.Core.Data;
using TitipPC.Core.Models;

namespace TitipPC.Tests.Phase3;

/// <summary>Round 6 G: our own windows are not usage, apps show a readable name, and the sign-in detail is the widget's number.</summary>
internal static class ActivityNameChecks
{
    public static void Run()
    {
        const string sid = "S-1-5-21-999999999-999999999-999999999-7003";
        UserRepository.DeleteBySid(sid);
        var kid = UserRepository.Upsert(sid, "NameKid", true);
        var today = DateOnly.FromDateTime(DateTime.Now);

        // Own processes: not recorded, and rows already stored are hidden from every query (kept in the table).
        Debug.Assert(ActivityNames.IsOwnProcess("ParentalControl.Agent") && ActivityNames.IsOwnProcess("parentalcontrol.admin.exe"), "Own processes of a 2.x install");
        Debug.Assert(ActivityNames.IsOwnProcess("TitipPC.Agent") && ActivityNames.IsOwnProcess("titippc.admin.exe") && ActivityNames.IsOwnProcess("TitipPC.Service"), "Own processes");
        Debug.Assert(!ActivityNames.IsOwnProcess("msedge") && !ActivityNames.IsOwnProcess(""), "Others are not own");
        AppUsageRepository.AddMinutes(kid.Id, today, "ParentalControl.Agent", "Pesan penting dari DarkTama", 23);
        AppUsageRepository.AddSeconds(kid.Id, today, "ParentalControl.Admin", "Admin", 120);
        AppUsageRepository.AddMinutes(kid.Id, today, "TitipPC.Agent", "Pesan penting dari DarkTama", 23);
        AppUsageRepository.AddSeconds(kid.Id, today, "TitipPC.Admin", "Admin", 120);
        using (var c = DatabaseManager.CreateConnection())
        {
            using var legacy = c.CreateCommand();
            legacy.CommandText = "INSERT INTO app_usage (user_id, date, process_name, window_title, minutes) VALUES (@u, @d, 'ParentalControl.Agent', 'old', 30)";
            legacy.Parameters.AddWithValue("@u", kid.Id);
            legacy.Parameters.AddWithValue("@d", today.AddDays(-1).ToString("yyyy-MM-dd"));
            legacy.ExecuteNonQuery();
            using var legacyHour = c.CreateCommand();
            legacyHour.CommandText = "INSERT INTO app_activity_hourly (user_id, date, hour, process_name, minutes) VALUES (@u, @d, 10, 'ParentalControl.Agent', 30)";
            legacyHour.Parameters.AddWithValue("@u", kid.Id);
            legacyHour.Parameters.AddWithValue("@d", today.AddDays(-1).ToString("yyyy-MM-dd"));
            legacyHour.ExecuteNonQuery();
            using var count = c.CreateCommand();
            count.CommandText = "SELECT COUNT(*) FROM app_usage WHERE user_id = @u AND (process_name LIKE 'ParentalControl.%' OR process_name LIKE 'TitipPC.%')";
            count.Parameters.AddWithValue("@u", kid.Id);
            Debug.Assert(Convert.ToInt32(count.ExecuteScalar()) == 1, "New own samples are not stored; the legacy row stays in the table");
        }
        AppUsageRepository.AddMinutes(kid.Id, today, "RobloxPlayerBeta", "Roblox", 10, displayName: "Roblox Game Client");
        Debug.Assert(AppUsageRepository.GetUsageForRange(kid.Id, today.AddDays(-7), today).All(r => !ActivityNames.IsOwnProcess(r.ProcessName)), "Range hides own rows");
        Debug.Assert(AppUsageRepository.GetRanking(kid.Id, today).All(r => !ActivityNames.IsOwnProcess(r.ProcessName)), "Ranking hides own rows");
        Debug.Assert(AppUsageRepository.GetForUserAndDate(kid.Id, today.AddDays(-1)).Count == 0, "Day list hides own rows");
        Debug.Assert(AppUsageRepository.GetHourlyDistribution(kid.Id, today.AddDays(-1), today.AddDays(-1)).Sum() == 0, "Hourly timeline hides own rows");

        // Display names: stored name, readable fallback for known programs, process name otherwise; one app is one row.
        Debug.Assert(ActivityNames.Display("", "msedge") == "Microsoft Edge", "Fallback: msedge");
        Debug.Assert(ActivityNames.Display("", "explorer") == "File Explorer", "Fallback: explorer");
        Debug.Assert(ActivityNames.Display("", "RobloxPlayerBeta") == "Roblox", "Fallback: Roblox");
        Debug.Assert(ActivityNames.Display("Cool Game", "coolgame") == "Cool Game", "Stored name for an unknown program");
        Debug.Assert(ActivityNames.Display("", "coolgame") == "coolgame", "Process name when nothing else is known");
        Debug.Assert(ActivityNames.Display("", ActivityNames.FamilyChatProcess) == "Chat Keluarga", "The chat window");
        Debug.Assert(ActivityNames.IsChatWindow("msedge", "Keluarga - Microsoft Edge") && !ActivityNames.IsChatWindow("msedge", "YouTube - Microsoft Edge") && !ActivityNames.IsChatWindow("notepad", "Keluarga"), "Chat window detection");

        // A 3.x VPS sends "TitipPC", which is also in other titles: only a window titled exactly that is the chat.
        foreach (var chat in new[] { "TitipPC", "(3) TitipPC", "TitipPC - TitipPC", "TitipPC - (2) TitipPC", "TitipPC - Microsoft\u200B Edge",
                     "(99+) TitipPC - Personal - Microsoft\u200B Edge", "TitipPC and 2 more pages - Profile 1 - Microsoft Edge", "TitipPC - Google Chrome", "TitipPC — Mozilla Firefox",
                     "Keluarga", "Keluarga - (1) Keluarga" })
            Debug.Assert(ActivityNames.IsChatWindow("msedge", chat), "Chat window: " + chat);
        foreach (var page in new[] { "TitipPC — Web Admin - Microsoft Edge", "TitipPC · Setup", "Widget TitipPC", "Minta waktu · TitipPC - Google Chrome",
                     "[12:00] TitipPC - Microsoft Edge", "DarkTama/TitipPC: screen time for the family PC - Google Chrome", "TitipPC - GitHub - Google Chrome", "Cara memasang TitipPC" })
            Debug.Assert(!ActivityNames.IsChatWindow("msedge", page), "Not the chat: " + page);
        Debug.Assert(!ActivityNames.IsChatWindow("TitipPC.Admin", "TitipPC") && !ActivityNames.IsChatWindow("TitipPC.Agent", "TitipPC"), "Our own windows are not the chat");

        AppUsageRepository.AddMinutes(kid.Id, today, "msedge", "Docs", 20, displayName: "Microsoft Edge");
        AppUsageRepository.AddMinutes(kid.Id, today, "msedge_proxy", "Proxy", 5, displayName: "Microsoft Edge");
        AppUsageRepository.AddMinutes(kid.Id, today, ActivityNames.FamilyChatProcess, "Keluarga", 7, displayName: ActivityNames.FamilyChatName);
        var range = AppUsageRepository.GetUsageForRange(kid.Id, today, today);
        Debug.Assert(range.Count(r => r.DisplayName == "Microsoft Edge") == 1 && range.First(r => r.DisplayName == "Microsoft Edge").Minutes == 25, "msedge and its helper are one app");
        Debug.Assert(range.Any(r => r.DisplayName == "Roblox" && r.ProcessName == "RobloxPlayerBeta" && r.Minutes == 10), "Roblox keeps its process name as secondary text");
        Debug.Assert(range.Any(r => r.DisplayName == "Chat Keluarga" && r.Minutes == 7), "Chat is its own app, not msedge");
        var ranks = AppUsageRepository.GetRanking(kid.Id, today);
        Debug.Assert(ranks.Count(r => r.DisplayName == "Microsoft Edge") == 1, "Ranking merges by display name");

        // Sign-in detail: the widget's number, capped by the window end.
        var limit = new LimitConfig { DailyMinutes = 300, ScheduleStart = new TimeOnly(8, 0), ScheduleEnd = new TimeOnly(19, 19) };
        var detail = SignInDetail.Build(4 * 60 + 26, limit, new TimeSpan(18, 50, 0));
        Debug.Assert(detail == "remaining:1740" && SignInDetail.Parse(detail) == 1740, "29 minutes, not 4h 26m");
        Debug.Assert(SignInDetail.Build(30, limit, new TimeSpan(10, 0, 0)) == "remaining:1800", "Allowance smaller than the window");
        Debug.Assert(SignInDetail.Build(30, null, new TimeSpan(10, 0, 0)) == "", "No limit, no detail");
        Debug.Assert(SignInDetail.Parse("Remaining: 4h 26m") == (4 * 60 + 26) * 60 && SignInDetail.Parse("Web Admin granted") == null, "Older events still parse");

        UserRepository.DeleteBySid(sid);
        Console.WriteLine("✅ Activity names and sign-in detail Passed.");
    }
}
