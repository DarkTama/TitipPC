using Microsoft.Data.Sqlite;
using ParentalControl.Core.Models;

namespace ParentalControl.Core.Data;

/// <summary>An app in the frequently-used list: minutes over the last 7 and 30 days.</summary>
public sealed record AppRank(string ProcessName, string WindowTitle, int Minutes7, int Minutes30, DateOnly LastUsed, string DisplayName = "");

public static class AppUsageRepository
{
    private sealed class ActivityAccumulator
    {
        public int Seconds;
        public DateOnly LastDate;
    }

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<(int UserId, string ProcessName), ActivityAccumulator> _accumulators = new();

    public static void ResetAccumulators()
    {
        _accumulators.Clear();
    }

    public static void AddSeconds(int userId, DateOnly date, string processName, string windowTitle, int seconds, int hour = -1, string displayName = "")
    {
        if (string.IsNullOrWhiteSpace(processName) || seconds <= 0 || ActivityNames.IsOwnProcess(processName)) return;

        var key = (userId, processName.ToLowerInvariant());
        var acc = _accumulators.GetOrAdd(key, _ => new ActivityAccumulator());
        int minutesToAdd = 0;
        lock (acc)
        {
            if (acc.LastDate != date)
            {
                acc.LastDate = date;
                acc.Seconds = 0;
            }

            acc.Seconds += seconds;
            if (acc.Seconds >= 60)
            {
                minutesToAdd = acc.Seconds / 60;
                acc.Seconds %= 60;
            }
        }

        if (minutesToAdd > 0)
        {
            AddMinutes(userId, date, processName, windowTitle, minutesToAdd, hour, displayName);
        }
    }

    public static void AddMinutes(int userId, DateOnly date, string processName, string windowTitle, int minutes, int hour = -1, string displayName = "")
    {
        // Our own windows (Agent, Admin) are never the child's usage.
        if (string.IsNullOrWhiteSpace(processName) || minutes <= 0 || ActivityNames.IsOwnProcess(processName)) return;
        if (hour < 0 || hour > 23) hour = DateTime.Now.Hour;

        using var connection = DatabaseManager.CreateConnection();
        using var transaction = connection.BeginTransaction();

        using (var cmd = connection.CreateCommand())
        {
            cmd.Transaction = transaction;
            cmd.CommandText = """
                INSERT INTO app_usage (user_id, date, process_name, window_title, minutes, display_name)
                VALUES (@userId, @date, @process, @title, @minutes, @display)
                ON CONFLICT(user_id, date, process_name) DO UPDATE SET
                    minutes = minutes + @minutes,
                    window_title = @title,
                    display_name = CASE WHEN @display <> '' THEN @display ELSE display_name END
                """;
            cmd.Parameters.AddWithValue("@userId", userId);
            cmd.Parameters.AddWithValue("@date", date.ToString("yyyy-MM-dd"));
            cmd.Parameters.AddWithValue("@process", processName);
            cmd.Parameters.AddWithValue("@title", windowTitle ?? string.Empty);
            cmd.Parameters.AddWithValue("@minutes", minutes);
            cmd.Parameters.AddWithValue("@display", displayName?.Trim() ?? string.Empty);
            cmd.ExecuteNonQuery();
        }

        using (var hourlyCmd = connection.CreateCommand())
        {
            hourlyCmd.Transaction = transaction;
            hourlyCmd.CommandText = """
                INSERT INTO app_activity_hourly (user_id, date, hour, process_name, minutes)
                VALUES (@userId, @date, @hour, @process, @minutes)
                ON CONFLICT(user_id, date, hour, process_name) DO UPDATE SET
                    minutes = minutes + @minutes
                """;
            hourlyCmd.Parameters.AddWithValue("@userId", userId);
            hourlyCmd.Parameters.AddWithValue("@date", date.ToString("yyyy-MM-dd"));
            hourlyCmd.Parameters.AddWithValue("@hour", hour);
            hourlyCmd.Parameters.AddWithValue("@process", processName);
            hourlyCmd.Parameters.AddWithValue("@minutes", minutes);
            hourlyCmd.ExecuteNonQuery();
        }

        transaction.Commit();
    }

    public static List<AppUsageRecord> GetForUserAndDate(int userId, DateOnly date)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"""
            SELECT id, user_id, date, process_name, window_title, minutes, display_name
            FROM app_usage
            WHERE user_id = @userId AND date = @date AND {ActivityNames.SqlNotOwn("process_name")}
            ORDER BY minutes DESC
            """;
        cmd.Parameters.AddWithValue("@userId", userId);
        cmd.Parameters.AddWithValue("@date", date.ToString("yyyy-MM-dd"));

        var list = new List<AppUsageRecord>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            list.Add(new AppUsageRecord
            {
                Id = reader.GetInt32(0),
                UserId = reader.GetInt32(1),
                Date = DateOnly.Parse(reader.GetString(2)),
                ProcessName = reader.GetString(3),
                WindowTitle = reader.GetString(4),
                Minutes = reader.GetInt32(5),
                DisplayName = ActivityNames.Display(reader.GetString(6), reader.GetString(3))
            });
        }
        return list;
    }

    public static List<AppUsageRecord> GetUsageForRange(int? userId, DateOnly from, DateOnly to)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();

        if (userId.HasValue)
        {
            cmd.CommandText = $"""
                SELECT user_id, process_name, MAX(window_title), SUM(minutes) as total_minutes, MAX(display_name)
                FROM app_usage
                WHERE user_id = @userId AND date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
                GROUP BY user_id, process_name
                ORDER BY total_minutes DESC
                """;
            cmd.Parameters.AddWithValue("@userId", userId.Value);
        }
        else
        {
            cmd.CommandText = $"""
                SELECT user_id, process_name, MAX(window_title), SUM(minutes) as total_minutes, MAX(display_name)
                FROM app_usage
                WHERE date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
                GROUP BY user_id, process_name
                ORDER BY total_minutes DESC
                """;
        }

        cmd.Parameters.AddWithValue("@from", from.ToString("yyyy-MM-dd"));
        cmd.Parameters.AddWithValue("@to", to.ToString("yyyy-MM-dd"));

        var list = new List<AppUsageRecord>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            list.Add(new AppUsageRecord
            {
                UserId = reader.GetInt32(0),
                ProcessName = reader.GetString(1),
                WindowTitle = reader.IsDBNull(2) ? "" : reader.GetString(2),
                Minutes = Convert.ToInt32(reader.GetInt64(3)),
                Date = to,
                DisplayName = reader.IsDBNull(4) ? "" : reader.GetString(4)
            });
        }
        return MergeByDisplayName(list);
    }

    /// <summary>
    /// One row per child and app: rows of the same display name (msedge and a renamed helper, "Chrome" and "chrome") are added up.
    /// The process name and title come from the row with the most minutes; the result is sorted by minutes.
    /// </summary>
    public static List<AppUsageRecord> MergeByDisplayName(IEnumerable<AppUsageRecord> rows)
    {
        var groups = new Dictionary<(int, string), List<AppUsageRecord>>();
        foreach (var r in rows)
        {
            var name = ActivityNames.Display(r.DisplayName, r.ProcessName);
            var key = (r.UserId, name.ToLowerInvariant());
            if (!groups.TryGetValue(key, out var list)) groups[key] = list = [];
            list.Add(new AppUsageRecord
            {
                Id = r.Id, UserId = r.UserId, Date = r.Date, ProcessName = r.ProcessName, WindowTitle = r.WindowTitle,
                Minutes = r.Minutes, DisplayName = name
            });
        }
        return groups.Values.Select(list =>
        {
            var main = list.OrderByDescending(r => r.Minutes).First();
            return new AppUsageRecord
            {
                Id = main.Id, UserId = main.UserId, Date = main.Date, ProcessName = main.ProcessName, WindowTitle = main.WindowTitle,
                DisplayName = main.DisplayName, Minutes = list.Sum(r => r.Minutes)
            };
        }).OrderByDescending(r => r.Minutes).ToList();
    }

    public static int[] GetHourlyDistribution(int? userId, DateOnly from, DateOnly to)
    {
        var distribution = new int[24];
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();

        if (userId.HasValue)
        {
            cmd.CommandText = $"""
                SELECT hour, SUM(minutes)
                FROM app_activity_hourly
                WHERE user_id = @userId AND date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
                GROUP BY hour
                """;
            cmd.Parameters.AddWithValue("@userId", userId.Value);
        }
        else
        {
            cmd.CommandText = $"""
                SELECT hour, SUM(minutes)
                FROM app_activity_hourly
                WHERE date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
                GROUP BY hour
                """;
        }

        cmd.Parameters.AddWithValue("@from", from.ToString("yyyy-MM-dd"));
        cmd.Parameters.AddWithValue("@to", to.ToString("yyyy-MM-dd"));

        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            var h = reader.GetInt32(0);
            var m = Convert.ToInt32(reader.GetInt64(1));
            if (h >= 0 && h < 24)
            {
                var maxForSlot = Math.Max(60, (to.DayNumber - from.DayNumber + 1) * 60);
                distribution[h] = Math.Clamp(m, 0, maxForSlot);
            }
        }
        return distribution;
    }

    /// <summary>One slice of an hour: who or what used <see cref="Minutes"/> minutes in <see cref="Hour"/>.</summary>
    public sealed record HourlyPart(int Hour, int UserId, string Label, int Minutes);

    /// <summary>
    /// The hourly minutes split by child (<paramref name="byChild"/>, the label is empty: the caller names the child) or by app
    /// (rows of one child; the label is the display name, merged without case like the app list). Own processes are left out.
    /// Hours are 0-23; the sum of a day's hour is not clamped here (several days add up).
    /// </summary>
    public static List<HourlyPart> GetHourlyBreakdown(int? userId, DateOnly from, DateOnly to, bool byChild)
    {
        using var connection = DatabaseManager.CreateConnection();
        var names = new Dictionary<(int, string), string>(); // (user, process) -> stored display name
        using (var nameCmd = connection.CreateCommand())
        {
            nameCmd.CommandText = $"""
                SELECT user_id, process_name, MAX(display_name) FROM app_usage
                WHERE date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
                GROUP BY user_id, process_name
                """;
            nameCmd.Parameters.AddWithValue("@from", from.ToString("yyyy-MM-dd"));
            nameCmd.Parameters.AddWithValue("@to", to.ToString("yyyy-MM-dd"));
            using var r = nameCmd.ExecuteReader();
            while (r.Read()) names[(r.GetInt32(0), r.GetString(1).ToLowerInvariant())] = r.IsDBNull(2) ? "" : r.GetString(2);
        }

        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"""
            SELECT hour, user_id, process_name, SUM(minutes)
            FROM app_activity_hourly
            WHERE date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
              {(userId.HasValue ? "AND user_id = @userId" : "")}
            GROUP BY hour, user_id, process_name
            """;
        if (userId.HasValue) cmd.Parameters.AddWithValue("@userId", userId.Value);
        cmd.Parameters.AddWithValue("@from", from.ToString("yyyy-MM-dd"));
        cmd.Parameters.AddWithValue("@to", to.ToString("yyyy-MM-dd"));

        var sums = new Dictionary<(int Hour, int User, string Key), (string Label, int Minutes)>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            var hour = reader.GetInt32(0);
            if (hour < 0 || hour > 23) continue;
            var user = reader.GetInt32(1);
            var process = reader.GetString(2);
            var minutes = Math.Max(0, Convert.ToInt32(reader.GetInt64(3)));
            var label = byChild ? "" : ActivityNames.Display(names.GetValueOrDefault((user, process.ToLowerInvariant()), ""), process);
            var key = (hour, byChild ? user : 0, byChild ? "" : $"{user}|{label.ToLowerInvariant()}");
            sums[key] = sums.TryGetValue(key, out var old) ? (old.Label, old.Minutes + minutes) : (label, minutes);
        }
        return sums
            .Where(kv => kv.Value.Minutes > 0)
            .Select(kv => new HourlyPart(kv.Key.Hour, byChild ? kv.Key.User : int.Parse(kv.Key.Key.Split('|')[0]), kv.Value.Label, kv.Value.Minutes))
            .OrderBy(p => p.Hour).ThenByDescending(p => p.Minutes).ThenBy(p => p.Label, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public static List<AppUsageRecord> GetTopApps(int userId, DateOnly from, DateOnly to, int limit = 10)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"""
            SELECT user_id, process_name, MAX(window_title), SUM(minutes) as total_minutes, MAX(display_name)
            FROM app_usage
            WHERE user_id = @userId AND date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
            GROUP BY user_id, process_name
            ORDER BY total_minutes DESC
            """;
        cmd.Parameters.AddWithValue("@userId", userId);
        cmd.Parameters.AddWithValue("@from", from.ToString("yyyy-MM-dd"));
        cmd.Parameters.AddWithValue("@to", to.ToString("yyyy-MM-dd"));

        var list = new List<AppUsageRecord>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            list.Add(new AppUsageRecord
            {
                UserId = reader.GetInt32(0),
                ProcessName = reader.GetString(1),
                WindowTitle = reader.IsDBNull(2) ? "" : reader.GetString(2),
                Minutes = Convert.ToInt32(reader.GetInt64(3)),
                Date = to,
                DisplayName = reader.IsDBNull(4) ? "" : reader.GetString(4)
            });
        }
        return MergeByDisplayName(list).Take(limit).ToList();
    }

    /// <summary>
    /// One child's apps over the last 30 days (today−29..today), merged by display name without case.
    /// The name and window title come from the newest row; Minutes7 covers today−6..today.
    /// </summary>
    public static List<AppRank> GetRanking(int userId, DateOnly today)
    {
        var from7 = today.AddDays(-6);
        var from30 = today.AddDays(-29);

        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"""
            SELECT process_name, window_title, date, minutes, display_name
            FROM app_usage
            WHERE user_id = @userId AND date >= @from AND date <= @to AND {ActivityNames.SqlNotOwn("process_name")}
            ORDER BY date DESC, id DESC
            """;
        cmd.Parameters.AddWithValue("@userId", userId);
        cmd.Parameters.AddWithValue("@from", from30.ToString("yyyy-MM-dd"));
        cmd.Parameters.AddWithValue("@to", today.ToString("yyyy-MM-dd"));

        var groups = new Dictionary<string, RankAccumulator>(StringComparer.Ordinal);
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            var processName = reader.GetString(0);
            var display = ActivityNames.Display(reader.GetString(4), processName);
            var key = display.ToLowerInvariant();
            var date = DateOnly.Parse(reader.GetString(2));
            var minutes = reader.GetInt32(3);

            // Rows arrive newest first, so the first row seen for a key supplies the name, title and last use.
            if (!groups.TryGetValue(key, out var group))
            {
                group = new RankAccumulator
                {
                    ProcessName = processName,
                    DisplayName = display,
                    WindowTitle = reader.GetString(1),
                    LastUsed = date
                };
                groups[key] = group;
            }

            group.Minutes30 += minutes;
            if (date >= from7) group.Minutes7 += minutes;
        }

        return groups.Values
            .OrderByDescending(g => g.Minutes30)
            .ThenBy(g => g.ProcessName, StringComparer.OrdinalIgnoreCase)
            .Select(g => new AppRank(g.ProcessName, g.WindowTitle, g.Minutes7, g.Minutes30, g.LastUsed, g.DisplayName))
            .ToList();
    }

    private sealed class RankAccumulator
    {
        public string ProcessName = string.Empty;
        public string DisplayName = string.Empty;
        public string WindowTitle = string.Empty;
        public int Minutes7;
        public int Minutes30;
        public DateOnly LastUsed;
    }

    public static int DeleteOlderThan(DateOnly cutoff)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var transaction = connection.BeginTransaction();

        using var cmd1 = connection.CreateCommand();
        cmd1.Transaction = transaction;
        cmd1.CommandText = "DELETE FROM app_usage WHERE date < @cutoff";
        cmd1.Parameters.AddWithValue("@cutoff", cutoff.ToString("yyyy-MM-dd"));
        var count = cmd1.ExecuteNonQuery();

        using var cmd2 = connection.CreateCommand();
        cmd2.Transaction = transaction;
        cmd2.CommandText = "DELETE FROM app_activity_hourly WHERE date < @cutoff";
        cmd2.Parameters.AddWithValue("@cutoff", cutoff.ToString("yyyy-MM-dd"));
        cmd2.ExecuteNonQuery();

        transaction.Commit();
        return count;
    }
}
