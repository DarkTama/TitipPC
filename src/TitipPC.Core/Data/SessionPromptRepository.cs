using System.Globalization;
using Microsoft.Data.Sqlite;
using TitipPC.Core.Models;

namespace TitipPC.Core.Data;

public static class SessionPromptRepository
{
    /// <summary>A Penting closes by itself this long after it came on screen (the popup counts 60 s; the rest is slack for the agent's poll).</summary>
    public static readonly TimeSpan PentingLifetime = TimeSpan.FromSeconds(90);
    /// <summary>A Penting that has not come on screen yet (a Mendesak is in front, the Agent is not up) waits at most this long.</summary>
    public static readonly TimeSpan PentingHold = TimeSpan.FromHours(1);
    /// <summary>A Mendesak waits this long for a child who is not signed in.</summary>
    public static readonly TimeSpan MendesakHold = TimeSpan.FromHours(1);

    /// <summary>Test seam for the clock.</summary>
    public static Func<DateTime> Now { get; set; } = () => DateTime.Now;

    private const string Cols = "id, user_sid, username, message, urgency, target_display, custom_options, status, response, response_reason, turnaround_seconds, created_at, answered_at, chat_msg_id, expires_at, shown_reported, answer_reported, screen_at";

    private static string Stamp(DateTime t) => t.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture);

    /// <summary>Makes a prompt. urgency URGENT is a Mendesak, anything else a Penting. createdAt is when the message was
    /// written (a chat message that waited on the VPS keeps its own clock); a prompt that is not shown within an hour of it is dropped.
    /// A Penting gets its lifetime only when it comes on screen (<see cref="GetActivePrompt"/>).</summary>
    public static int Create(string userSid, string username, string message, string urgency = "NORMAL", string? customOptions = null, long? chatMsgId = null, DateTime? createdAt = null)
    {
        var created = createdAt ?? Now();
        var expires = created + (string.Equals(urgency, "URGENT", StringComparison.OrdinalIgnoreCase) ? MendesakHold : PentingHold);
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = """
            INSERT INTO session_prompts (user_sid, username, message, urgency, target_display, custom_options, status, turnaround_seconds, created_at, chat_msg_id, expires_at)
            VALUES (@userSid, @username, @message, @urgency, -1, @customOptions, 'PENDING', 0, @createdAt, @chatMsgId, @expiresAt);
            SELECT last_insert_rowid();
            """;
        cmd.Parameters.AddWithValue("@userSid", userSid);
        cmd.Parameters.AddWithValue("@username", username);
        cmd.Parameters.AddWithValue("@message", message);
        cmd.Parameters.AddWithValue("@urgency", urgency);
        cmd.Parameters.AddWithValue("@customOptions", (object?)customOptions ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@createdAt", Stamp(created));
        cmd.Parameters.AddWithValue("@chatMsgId", (object?)chatMsgId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@expiresAt", Stamp(expires));

        return Convert.ToInt32(cmd.ExecuteScalar());
    }

    public static SessionPrompt? GetById(int id)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {Cols} FROM session_prompts WHERE id = @id";
        cmd.Parameters.AddWithValue("@id", id);

        using var reader = cmd.ExecuteReader();
        return reader.Read() ? ReadPrompt(reader) : null;
    }

    public static SessionPrompt? GetByChatMsgId(long chatMsgId)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {Cols} FROM session_prompts WHERE chat_msg_id = @m ORDER BY id DESC LIMIT 1";
        cmd.Parameters.AddWithValue("@m", chatMsgId);
        using var reader = cmd.ExecuteReader();
        return reader.Read() ? ReadPrompt(reader) : null;
    }

    /// <summary>The prompt the agent should show now. A Mendesak goes first, the oldest first (they queue behind each other:
    /// the next one appears once the one in front is answered); otherwise the newest Penting. Asking is showing: the time of a
    /// Penting starts when it first comes to the front, and one that had to make room waits again with a full time.</summary>
    public static SessionPrompt? GetActivePrompt(string username)
    {
        var pending = new List<SessionPrompt>();
        using (var connection = DatabaseManager.CreateConnection())
        using (var cmd = connection.CreateCommand())
        {
            cmd.CommandText = $"SELECT {Cols} FROM session_prompts WHERE username = @username AND status = 'PENDING' ORDER BY id";
            cmd.Parameters.AddWithValue("@username", username);
            using var reader = cmd.ExecuteReader();
            while (reader.Read()) pending.Add(ReadPrompt(reader));
        }

        var now = Now();
        var live = new List<SessionPrompt>();
        foreach (var p in pending)
        {
            // A row with an expiry follows it; an older row keeps the 5 minute rule.
            var expired = p.ExpiresAt is { } at ? now > at : (now - p.CreatedAt).TotalMinutes > 5;
            if (expired) ResolvePrompt(p.Id, "TIMEOUT", "Prompt expired", (int)Math.Max(0, (now - p.CreatedAt).TotalSeconds));
            else live.Add(p);
        }
        var front = live.Where(p => p.IsMendesak).OrderBy(p => p.Id).FirstOrDefault() ?? live.OrderByDescending(p => p.Id).FirstOrDefault();
        foreach (var p in live.Where(p => !p.IsMendesak))
        {
            if (p == front && p.ScreenAt == null) SetScreenTime(p, now, now + PentingLifetime);
            else if (p != front && p.ScreenAt != null) SetScreenTime(p, null, now + PentingHold);
        }
        return front;
    }

    private static void SetScreenTime(SessionPrompt p, DateTime? screenAt, DateTime expiresAt)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "UPDATE session_prompts SET screen_at = @screen, expires_at = @expires WHERE id = @id AND status = 'PENDING'";
        cmd.Parameters.AddWithValue("@screen", screenAt is { } at ? Stamp(at) : DBNull.Value);
        cmd.Parameters.AddWithValue("@expires", Stamp(expiresAt));
        cmd.Parameters.AddWithValue("@id", p.Id);
        cmd.ExecuteNonQuery();
        (p.ScreenAt, p.ExpiresAt) = (screenAt, expiresAt);
    }

    public static bool ResolvePrompt(int id, string response, string? responseReason, int turnaroundSeconds)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = """
            UPDATE session_prompts
            SET status = @status, response = @response, response_reason = @reason, turnaround_seconds = @turnaround, answered_at = @answeredAt
            WHERE id = @id AND status = 'PENDING'
            """;
        var status = response.Equals("TIMEOUT", StringComparison.OrdinalIgnoreCase) ? "TIMEOUT" : "ANSWERED";
        cmd.Parameters.AddWithValue("@status", status);
        cmd.Parameters.AddWithValue("@response", response);
        cmd.Parameters.AddWithValue("@reason", (object?)responseReason ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@turnaround", turnaroundSeconds);
        cmd.Parameters.AddWithValue("@answeredAt", Stamp(Now()));
        cmd.Parameters.AddWithValue("@id", id);

        return cmd.ExecuteNonQuery() > 0;
    }

    /// <summary>Remembers that the VPS was told this chat prompt is up on the screen.</summary>
    public static void MarkShownReported(int id)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "UPDATE session_prompts SET shown_reported = 1 WHERE id = @id";
        cmd.Parameters.AddWithValue("@id", id);
        cmd.ExecuteNonQuery();
    }

    /// <summary>Remembers that the VPS has the child's answer to this chat prompt.</summary>
    public static void MarkAnswerReported(int id)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "UPDATE session_prompts SET answer_reported = 1 WHERE id = @id";
        cmd.Parameters.AddWithValue("@id", id);
        cmd.ExecuteNonQuery();
    }

    /// <summary>Answers to chat prompts the VPS has not confirmed yet (it was unreachable), newest day only.</summary>
    public static List<SessionPrompt> GetUnreportedChatAnswers()
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {Cols} FROM session_prompts WHERE chat_msg_id IS NOT NULL AND response = 'ANSWER' AND answer_reported = 0 AND answered_at > @since ORDER BY id";
        cmd.Parameters.AddWithValue("@since", Stamp(Now().AddDays(-1)));
        var list = new List<SessionPrompt>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read()) list.Add(ReadPrompt(reader));
        return list;
    }

    public static bool DismissPrompt(int id)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "UPDATE session_prompts SET status = 'DISMISSED' WHERE id = @id AND status = 'PENDING'";
        cmd.Parameters.AddWithValue("@id", id);
        return cmd.ExecuteNonQuery() > 0;
    }

    public static List<SessionPrompt> GetHistory(int limit = 50)
    {
        using var connection = DatabaseManager.CreateConnection();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {Cols} FROM session_prompts ORDER BY id DESC LIMIT @limit";
        cmd.Parameters.AddWithValue("@limit", limit);

        var list = new List<SessionPrompt>();
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            list.Add(ReadPrompt(reader));
        }
        return list;
    }

    private static DateTime ParseStamp(string s) => DateTime.Parse(s, CultureInfo.InvariantCulture);

    private static SessionPrompt ReadPrompt(SqliteDataReader reader)
    {
        return new SessionPrompt
        {
            Id = reader.GetInt32(0),
            UserSid = reader.GetString(1),
            Username = reader.GetString(2),
            Message = reader.GetString(3),
            Urgency = reader.GetString(4),
            TargetDisplay = reader.GetInt32(5),
            CustomOptions = reader.IsDBNull(6) ? null : reader.GetString(6),
            Status = reader.GetString(7),
            Response = reader.IsDBNull(8) ? null : reader.GetString(8),
            ResponseReason = reader.IsDBNull(9) ? null : reader.GetString(9),
            TurnaroundSeconds = reader.GetInt32(10),
            CreatedAt = ParseStamp(reader.GetString(11)),
            AnsweredAt = reader.IsDBNull(12) ? null : ParseStamp(reader.GetString(12)),
            ChatMsgId = reader.IsDBNull(13) ? null : reader.GetInt64(13),
            ExpiresAt = reader.IsDBNull(14) ? null : ParseStamp(reader.GetString(14)),
            ShownReported = !reader.IsDBNull(15) && reader.GetInt32(15) != 0,
            AnswerReported = !reader.IsDBNull(16) && reader.GetInt32(16) != 0,
            ScreenAt = reader.IsDBNull(17) ? null : ParseStamp(reader.GetString(17))
        };
    }
}
