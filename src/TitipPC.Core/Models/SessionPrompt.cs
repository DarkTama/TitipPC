namespace TitipPC.Core.Models;

public sealed class SessionPrompt
{
    public int Id { get; set; }
    public string UserSid { get; set; } = string.Empty;
    public string Username { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public string Urgency { get; set; } = "NORMAL";
    public int TargetDisplay { get; set; } = -1; // unused: the popup always opens on the monitor where the child works
    public string? CustomOptions { get; set; }
    public string Status { get; set; } = "PENDING"; // PENDING, ANSWERED, TIMEOUT, DISMISSED
    public string? Response { get; set; } // YES, NO, TIMEOUT
    public string? ResponseReason { get; set; }
    public int TurnaroundSeconds { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? AnsweredAt { get; set; }
    /// <summary>Id of the family chat message this prompt came from; null for a prompt made on this PC.</summary>
    public long? ChatMsgId { get; set; }
    /// <summary>After this moment the prompt is no longer shown. Null: the old 5 minute rule.</summary>
    public DateTime? ExpiresAt { get; set; }
    /// <summary>Since when a Penting is the popup on screen; null while it waits (and always for a Mendesak).</summary>
    public DateTime? ScreenAt { get; set; }
    public bool ShownReported { get; set; }
    public bool AnswerReported { get; set; }

    /// <summary>URGENT is a Mendesak (stays until answered, answer options, free text); anything else is a Penting.</summary>
    public bool IsMendesak => string.Equals(Urgency, "URGENT", StringComparison.OrdinalIgnoreCase);
}
