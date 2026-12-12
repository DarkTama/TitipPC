using System.Globalization;
using Microsoft.Data.Sqlite;
using ParentalControl.Core.Models;

namespace ParentalControl.Core.Data;

public static class SessionPromptRepository
{
    /// <summary>A Penting closes by itself after this long (the popup counts 60 s; the rest is slack for the agent's poll).</summary>
    public static readonly TimeSpan PentingLifetime = TimeSpan.FromSeconds(90);
    /// <summary>A Mendesak waits this long for a child who is not signed in.</summary>
    public static readonly TimeSpan MendesakHold = TimeSpan.FromHours(1);

    /// <summary>Test seam for the clock.</summary>
    public static Func<DateTime> Now { get; set; } = () => DateTime.Now;

    private const string Cols = "id, user_sid, username, message, urgency, target_display, custom_options, status, response, response_reason, turnaround_seconds, created_at, answered_at, chat_msg_id, expires_at, shown_reported, answer_reported";

    private static string Stamp(DateTime t) => t.ToString("yyyy-MM-ddTHH:mm:ss.fff", CultureInfo.InvariantCulture);

    /// <summary>Makes a prompt. urgency URGENT is a Mendesak, anything else a Penting. createdAt is when the message was
    /// written (a chat message that waited on the VPS keeps its own clock); the prompt stops being shown once its lifetime ran out.</summary>
    public static int Create(string userSid, string username, string message, string urgency = "NORMAL", string? customOptions = null, long? chatMsgId = null, DateTime? createdAt = null)
    {
        var created = createdAt ?? Now();
        var expires = created + (string.Equals(urgency, "URGENT", StringComparison.OrdinalIgnoreCase) ? MendesakHold : PentingLifetime);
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
    /// the next one appears once the one in front is answered); otherwise the newest Penting.</summary>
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
        return live.Where(p => p.IsMendesak).OrderBy(p => p.Id).FirstOrDefault() ?? live.OrderByDescending(p => p.Id).FirstOrDefault();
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
            AnswerReported = !reader.IsDBNull(16) && reader.GetInt32(16) != 0
        };
    }
}
