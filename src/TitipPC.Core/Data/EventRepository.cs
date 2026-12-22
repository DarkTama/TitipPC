using System.Globalization;
using Microsoft.Data.Sqlite;
using TitipPC.Core.Models;

namespace TitipPC.Core.Data;

public static class EventRepository
{
    public static void LogEvent(string userSid, EventType eventType, string details = "")
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = """
            INSERT INTO events (timestamp, user_sid, event_type, details)
            VALUES (@timestamp, @userSid, @eventType, @details)
            """;
        cmd.Parameters.AddWithValue("@timestamp", DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture));
        cmd.Parameters.AddWithValue("@userSid", userSid);
        cmd.Parameters.AddWithValue("@eventType", eventType.ToString());
        cmd.Parameters.AddWithValue("@details", details);
        cmd.ExecuteNonQuery();
    }

    /// <summary>Writes an event with the time it happened, unless exactly this one is there already (the VPS sends it
    /// again when our answer got lost).</summary>
    public static void LogOnce(string userSid, EventType eventType, string details, DateTime at)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = """
            INSERT INTO events (timestamp, user_sid, event_type, details)
            SELECT @timestamp, @userSid, @eventType, @details
            WHERE NOT EXISTS (SELECT 1 FROM events WHERE event_type = @eventType AND details = @details)
            """;
        cmd.Parameters.AddWithValue("@timestamp", at.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture));
        cmd.Parameters.AddWithValue("@userSid", userSid);
        cmd.Parameters.AddWithValue("@eventType", eventType.ToString());
        cmd.Parameters.AddWithValue("@details", details);
        cmd.ExecuteNonQuery();
    }

    public static List<EventRecord> GetEvents(DateTime? from = null, DateTime? to = null, string? userSid = null)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();

        var conditions = new List<string>();
        if (from.HasValue)
        {
            conditions.Add("timestamp >= @from");
            cmd.Parameters.AddWithValue("@from", from.Value.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture));
        }
        if (to.HasValue)
        {
            conditions.Add("timestamp <= @to");
            cmd.Parameters.AddWithValue("@to", to.Value.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture));
        }
        if (!string.IsNullOrEmpty(userSid))
        {
            conditions.Add("user_sid = @userSid");
            cmd.Parameters.AddWithValue("@userSid", userSid);
        }

        var whereClause = conditions.Count > 0
            ? "WHERE " + string.Join(" AND ", conditions)
            : "";

        cmd.CommandText = $"SELECT timestamp, user_sid, event_type, details FROM events {whereClause} ORDER BY timestamp DESC LIMIT 10000";

        var events = new List<EventRecord>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            if (!Enum.TryParse<EventType>(reader.GetString(2), out var eventType))
                continue;

            events.Add(new EventRecord
            {
                Timestamp = DateTime.Parse(reader.GetString(0), CultureInfo.InvariantCulture),
                UserSid = reader.GetString(1),
                EventType = eventType,
                Details = reader.GetString(3)
            });
        }
        return events;
    }

    /// <summary>The newest events (newest first) of the given types that happened before <paramref name="before"/>.</summary>
    public static List<EventRecord> GetRecentBefore(string userSid, DateTime before, int limit, params EventType[] types)
    {
        var list = new List<EventRecord>();
        if (types.Length == 0) return list;
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        var names = types.Select((_, i) => $"@t{i}").ToArray();
        cmd.CommandText = $"""
            SELECT timestamp, user_sid, event_type, details FROM events
            WHERE user_sid = @sid AND timestamp < @before AND event_type IN ({string.Join(", ", names)})
            ORDER BY timestamp DESC LIMIT @limit
            """;
        cmd.Parameters.AddWithValue("@sid", userSid);
        cmd.Parameters.AddWithValue("@before", before.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture));
        cmd.Parameters.AddWithValue("@limit", limit);
        for (var i = 0; i < types.Length; i++) cmd.Parameters.AddWithValue(names[i], types[i].ToString());
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            if (!Enum.TryParse<EventType>(reader.GetString(2), out var type)) continue;
            list.Add(new EventRecord
            {
                Timestamp = DateTime.Parse(reader.GetString(0), CultureInfo.InvariantCulture),
                UserSid = reader.GetString(1), EventType = type, Details = reader.GetString(3)
            });
        }
        return list;
    }

    /// <summary>Keeps only the newest <paramref name="keep"/> events; returns rows deleted.</summary>
    public static int TrimToNewest(int keep = 50_000)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT @keep)";
        cmd.Parameters.AddWithValue("@keep", keep);
        return cmd.ExecuteNonQuery();
    }

    public static int DeleteOlderThan(DateTime cutoff)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "DELETE FROM events WHERE timestamp < @cutoff";
        cmd.Parameters.AddWithValue("@cutoff", cutoff.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture));
        return cmd.ExecuteNonQuery();
    }
}
