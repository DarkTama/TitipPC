using System.Diagnostics;
using System.Text.Json;
using TitipPC.Core.Data;
using TitipPC.Core.Models;
using TitipPC.Tests.Phase4;

namespace TitipPC.Tests.Phase5;

/// <summary>Round 7 dashboard: the date-range schedule answer, the per-hour breakdown, the session lane events.</summary>
internal static class R7DashboardChecks
{
    private const string SidA = "S-1-5-21-999999999-999999999-999999999-7201";
    private const string SidB = "S-1-5-21-999999999-999999999-999999999-7202";

    public static void Run()
    {
        // The range parser: both or neither, yyyy-MM-dd, at most 42 days.
        Debug.Assert(DateRangeQuery.TryParse(null, "", out var none) == null && none == null, "No range is fine");
        Debug.Assert(DateRangeQuery.TryParse("2026-12-01", "2027-01-11", out var six) == null && six is { } w1 && w1.To.DayNumber - w1.From.DayNumber + 1 == 42, "42 days are allowed");
        Debug.Assert(DateRangeQuery.TryParse("2026-12-01", "2027-01-12", out _) != null, "43 days are refused");
        Debug.Assert(DateRangeQuery.TryParse("2026-12-01", null, out _) != null, "from without to is refused");
        Debug.Assert(DateRangeQuery.TryParse("2026-12-05", "2026-12-01", out _) != null, "to before from is refused");
        Debug.Assert(DateRangeQuery.TryParse("12/01/2026", "2026-12-05", out _) != null, "Other formats are refused");

        Phase4Host.Ensure();
        SettingsRepository.Set(SettingsRepository.KeyTotpEnabled, "false");
        UserRepository.DeleteBySid(SidA);
        UserRepository.DeleteBySid(SidB);
        var ann = UserRepository.Upsert(SidA, "R7Ann", true);
        var bob = UserRepository.Upsert(SidB, "R7Bob", true);
        var today = DateOnly.FromDateTime(DateTime.Now);
        JsonElement Get(string path)
        {
            var response = Phase4Host.Http.GetAsync(path).GetAwaiter().GetResult();
            return JsonDocument.Parse(response.Content.ReadAsStringAsync().GetAwaiter().GetResult()).RootElement.Clone();
        }
        int Status(string path) => (int)Phase4Host.Http.GetAsync(path).GetAwaiter().GetResult().StatusCode;

        try
        {
            // ── schedule: from/to returns the exceptions of those dates, past ones too; the old answer is unchanged ──
            ScheduleExceptionRepository.Upsert(new ScheduleException { UserId = ann.Id, ExceptionDate = today.AddDays(-3), DailyMinutes = 30, ScheduleStart = new TimeOnly(9, 0), ScheduleEnd = new TimeOnly(10, 0) });
            ScheduleExceptionRepository.Upsert(new ScheduleException { UserId = ann.Id, ExceptionDate = today.AddDays(2), DailyMinutes = 300, ScheduleStart = new TimeOnly(7, 0), ScheduleEnd = new TimeOnly(21, 0) });
            ScheduleExceptionRepository.Upsert(new ScheduleException { UserId = ann.Id, ExceptionDate = today.AddDays(60), DailyMinutes = 60, ScheduleStart = new TimeOnly(7, 0), ScheduleEnd = new TimeOnly(8, 0) });
            var plain = Get($"/api/admin/schedule?userId={ann.Id}");
            Debug.Assert(plain.GetProperty("upcomingExceptions").GetArrayLength() == 2, "Old answer: only upcoming exceptions");
            Debug.Assert(plain.GetProperty("exceptions").ValueKind == JsonValueKind.Null, "Old answer: no range, no exceptions list");
            Debug.Assert(plain.GetProperty("days").GetArrayLength() == 7, "Old answer: the seven standard days");
            var ranged = Get($"/api/admin/schedule?userId={ann.Id}&from={today.AddDays(-7):yyyy-MM-dd}&to={today.AddDays(13):yyyy-MM-dd}");
            var dates = ranged.GetProperty("exceptions").EnumerateArray().Select(e => e.GetProperty("date").GetString()).ToList();
            Debug.Assert(dates.SequenceEqual([today.AddDays(-3).ToString("yyyy-MM-dd"), today.AddDays(2).ToString("yyyy-MM-dd")]), "The range holds the past exception and the one in range, not the one 60 days away");
            Debug.Assert(ranged.GetProperty("exceptions")[0].GetProperty("dailyMinutes").GetInt32() == 30, "Range exceptions carry the rule");
            Debug.Assert(ranged.GetProperty("upcomingExceptions").GetArrayLength() == 2 && ranged.GetProperty("days").GetArrayLength() == 7, "Range answer keeps the old fields");
            Debug.Assert(Status($"/api/admin/schedule?userId={ann.Id}&from=2026-12-01&to=2027-01-12") == 400, "43 days: 400");
            Debug.Assert(Status($"/api/admin/schedule?userId={ann.Id}&from=2026-12-01") == 400, "from alone: 400");
            Debug.Assert(Status($"/api/admin/schedule?userId={ann.Id}&from=2026-12-01&to=2026-12-01") == 200, "One day: 200");

            // ── hourly breakdown: own processes out, one app under two process names is one part ──
            var day = today;
            AppUsageRepository.AddMinutes(ann.Id, day, "bravebrowser", "x", 19, hour: 9, displayName: "Brave");
            AppUsageRepository.AddMinutes(ann.Id, day, "brave_helper", "x", 4, hour: 9, displayName: "brave"); // same app, other case
            AppUsageRepository.AddMinutes(ann.Id, day, "Discord", "x", 6, hour: 9);
            AppUsageRepository.AddMinutes(ann.Id, day, "Discord", "x", 20, hour: 14);
            AppUsageRepository.AddMinutes(bob.Id, day, "Discord", "x", 12, hour: 9);
            using (var c = DatabaseManager.CreateConnection())
            {
                using var own = c.CreateCommand();
                own.CommandText = "INSERT INTO app_activity_hourly (user_id, date, hour, process_name, minutes) VALUES (@u, @d, 9, 'ParentalControl.Agent', 40), (@u, @d, 9, 'TitipPC.Agent', 40)";
                own.Parameters.AddWithValue("@u", ann.Id);
                own.Parameters.AddWithValue("@d", day.ToString("yyyy-MM-dd"));
                own.ExecuteNonQuery();
            }
            var apps = AppUsageRepository.GetHourlyBreakdown(ann.Id, day, day, byChild: false);
            Debug.Assert(apps.All(p => !p.Label.Contains("ParentalControl") && !p.Label.Contains("TitipPC")), "Own processes are not in the breakdown");
            Debug.Assert(apps.Count(p => p.Hour == 9) == 2, "Hour 9 has two parts (Brave merged, Discord): " + string.Join(";", apps.Where(p => p.Hour == 9).Select(p => $"{p.Label}={p.Minutes}")));
            var brave = apps.Single(p => p is { Hour: 9 } && p.Label.Equals("Brave", StringComparison.OrdinalIgnoreCase));
            Debug.Assert(brave.Minutes == 23, "Both process names of Brave are added up");
            Debug.Assert(apps.Where(p => p.Hour == 9).Sum(p => p.Minutes) == 29 && apps.Single(p => p.Hour == 14).Label == "Discord", "Totals per hour, own minutes excluded");
            Debug.Assert(apps.Where(p => p.Hour == 9).First().Minutes >= apps.Where(p => p.Hour == 9).Last().Minutes, "Biggest part first");
            var kids = AppUsageRepository.GetHourlyBreakdown(null, day, day, byChild: true).Where(p => p.UserId == ann.Id || p.UserId == bob.Id).ToList();
            Debug.Assert(kids.Count(p => p.Hour == 9) == 2 && kids.Single(p => p.Hour == 9 && p.UserId == bob.Id).Minutes == 12 && kids.Single(p => p.Hour == 9 && p.UserId == ann.Id).Minutes == 29, "All: one part per child");

            var dash = Get($"/api/admin/dashboard?user=R7Ann&date={day:yyyy-MM-dd}&range=day");
            Debug.Assert(dash.TryGetProperty("hourlyTimeline", out var timeline) && timeline.GetArrayLength() == 24, "hourlyTimeline stays");
            var hour9 = dash.GetProperty("hourlyBreakdown").EnumerateArray().Single(h => h.GetProperty("hour").GetInt32() == 9).GetProperty("parts");
            Debug.Assert(hour9.GetArrayLength() == 2 && hour9[0].GetProperty("label").GetString()!.Equals("Brave", StringComparison.OrdinalIgnoreCase) && hour9[0].GetProperty("minutes").GetInt32() == 23 && hour9[0].GetProperty("key").GetString() == "brave", "The dashboard answer carries key, label and minutes");
            var all = Get($"/api/admin/dashboard?user=all&date={day:yyyy-MM-dd}&range=day").GetProperty("hourlyBreakdown").EnumerateArray()
                .Single(h => h.GetProperty("hour").GetInt32() == 9).GetProperty("parts").EnumerateArray().Select(p => p.GetProperty("label").GetString()).ToList();
            Debug.Assert(all.Contains("R7Ann") && all.Contains("R7Bob"), "All: the parts are the children's names");

            // ── session lane: events of the day, and the state carried over from before midnight ──
            var dayStart = day.ToDateTime(TimeOnly.MinValue);
            using (var c = DatabaseManager.CreateConnection())
            {
                void Insert(string sid, DateTime at, string type, string details)
                {
                    using var cmd = c.CreateCommand();
                    cmd.CommandText = "INSERT INTO events (timestamp, user_sid, event_type, details) VALUES (@t, @s, @e, @d)";
                    cmd.Parameters.AddWithValue("@t", at.ToString("yyyy-MM-ddTHH:mm:ss.fff", System.Globalization.CultureInfo.InvariantCulture));
                    cmd.Parameters.AddWithValue("@s", sid);
                    cmd.Parameters.AddWithValue("@e", type);
                    cmd.Parameters.AddWithValue("@d", details);
                    cmd.ExecuteNonQuery();
                }
                Insert(SidA, dayStart.AddDays(-1).AddHours(23), "LOGIN", "");                  // started the day before
                Insert(SidA, dayStart.AddHours(1).AddMinutes(30), "LOGOUT", "");
                Insert(SidA, dayStart.AddHours(2), "LOGIN", "Web Admin granted +10m bonus");   // a grant is not a sign-in
                Insert(SidA, dayStart.AddHours(9).AddMinutes(46), "LOGIN", "");
                Insert(SidA, dayStart.AddHours(9).AddMinutes(50), "SESSION_LOCKED", "");
                Insert(SidA, dayStart.AddHours(9).AddMinutes(52), "SESSION_UNLOCKED", "");
                Insert(SidA, dayStart.AddHours(9).AddMinutes(53), "LOGOUT", "");
                Insert(SidA, dayStart.AddHours(10), "SECURITY_ALERT", "x");                    // not a lane event
                Insert(SidB, dayStart.AddDays(-2).AddHours(8), "LOGIN", "");
                Insert(SidB, dayStart.AddDays(-2).AddHours(9), "LOGIN", "Grace granted 5m");
            }
            var lane = Get($"/api/admin/session-lane?date={day:yyyy-MM-dd}&user=R7Ann");
            var a = lane.GetProperty("children").EnumerateArray().Single();
            Debug.Assert(a.GetProperty("username").GetString() == "R7Ann" && a.GetProperty("carry").GetString() == "login", "Carry: signed in the day before");
            var kinds = a.GetProperty("events").EnumerateArray().Select(e => e.GetProperty("kind").GetString()).ToList();
            Debug.Assert(kinds.SequenceEqual(["logout", "login", "session_locked", "session_unlocked", "logout"]), "Events are oldest first, only sign-in, sign-out, lock and unlock: " + string.Join(",", kinds));
            Debug.Assert(a.GetProperty("events")[1].GetProperty("time").GetString() == "09:46:00", "Times carry seconds");
            Debug.Assert(lane.GetProperty("now").GetString()!.Length == 19 && lane.GetProperty("date").GetString() == day.ToString("yyyy-MM-dd"), "The PC's clock and the date come with the answer");
            var b = Get($"/api/admin/session-lane?date={day:yyyy-MM-dd}&user=R7Bob").GetProperty("children").EnumerateArray().Single();
            Debug.Assert(b.GetProperty("carry").GetString() == "login" && b.GetProperty("events").GetArrayLength() == 0, "A sign-in two days ago is still open; a grant after it does not close or reopen anything");
            Debug.Assert(Status("/api/admin/session-lane?date=nope") == 400, "Bad date: 400");
            Debug.Assert(Get($"/api/admin/session-lane?date={day:yyyy-MM-dd}&user=nobody").GetProperty("children").GetArrayLength() == 0, "An unknown name gets no one's events");
        }
        finally
        {
            UserRepository.DeleteBySid(SidA);
            UserRepository.DeleteBySid(SidB);
        }
        Console.WriteLine("✅ Round 7 Dashboard Checks Passed.");
    }
}
