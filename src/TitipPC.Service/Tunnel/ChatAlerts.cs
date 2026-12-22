using System.Text.Json;
using ParentalControl.Core.Data;
using ParentalControl.Core.Models;
using ParentalControl.Core.Platform;

namespace ParentalControl.Service.Tunnel;

/// <summary>
/// Penting and Mendesak messages from the family chat. The VPS calls <c>chat.alert</c>; this turns it into a session prompt for the child
/// (a Penting only if the child is signed in, a Mendesak is held for an hour), and tells the VPS what happened with
/// <c>chat.alert.update</c> (shown, not_on_pc, answered{text}). The popup itself is the agent's PromptDialogWindow.
/// </summary>
public static class ChatAlerts
{
    public const string OpAlert = "chat.alert";
    public const string OpUpdate = "chat.alert.update";
    public const string OpPost = "chat.alert.post";
    public const string OpPresets = "chat.alert.presets";

    public const string Shown = "shown";
    public const string NotOnPc = "not_on_pc";
    public const string Answered = "answered";

    /// <summary>The Windows session the child is signed in on, or null. A seam for the checks.</summary>
    public static Func<string, int?> SessionOf { get; set; } = sid =>
        SessionManager.GetConnectedSessions().Where(s => s.Sid == sid).Select(s => (int?)s.SessionId).FirstOrDefault();

    /// <summary>Starts the agent in that session if it is not running (set by the web host, which owns the session tracker).</summary>
    public static Action<int> WakeAgent { get; set; } = _ => { };

    /// <summary>The tunnel to the VPS, null when there is none. A seam for the checks.</summary>
    public static Func<ITunnelRpc?> Rpc { get; set; } = () => TunnelWorker.Current;

    /// <summary>True when the chat is on and the VPS is reachable: only then do the popups offer "Buka chat" and Telegram messages get a chat copy.</summary>
    public static bool ChatAvailable() => SettingsRepository.Get("chat_enabled", "true") == "true" && Rpc() is { Connected: true };

    /// <summary>Handles one <c>chat.alert</c>. Always true: the op is known whatever the content.</summary>
    public static async Task<bool> HandleAlertAsync(JsonElement a, Serilog.ILogger logger)
    {
        if (a.ValueKind != JsonValueKind.Object) return true;
        var msgId = a.TryGetProperty("msgId", out var mi) && mi.TryGetInt64(out var id) ? id : 0;
        var sid = Str(a, "childSid");
        var level = Str(a, "level");
        var text = Str(a, "text").Trim();
        if (msgId <= 0 || sid.Length == 0 || text.Length == 0 || level is not ("important" or "urgent")) return true;
        var user = UserRepository.GetBySid(sid);
        if (user == null) return true;

        // The VPS sends a Mendesak again when the tunnel reconnects: an alert this PC already has is not shown twice,
        // it only gets its current state reported again (the earlier report may have been lost).
        if (SessionPromptRepository.GetByChatMsgId(msgId) is { } known)
        {
            await ReportAsync(msgId, StateOf(known), known.Response == "ANSWER" ? known.ResponseReason : null, logger);
            return true;
        }

        var urgent = level == "urgent";
        var session = SessionOf(sid);
        if (!urgent && session == null)
        {
            // A Penting is not held for a child who is away.
            await ReportAsync(msgId, NotOnPc, null, logger);
            return true;
        }

        var options = new List<string>();
        if (a.TryGetProperty("options", out var ops) && ops.ValueKind == JsonValueKind.Array)
            foreach (var o in ops.EnumerateArray())
                if (o.ValueKind == JsonValueKind.String && o.GetString()?.Trim() is { Length: > 0 } s && !s.Contains('|')) options.Add(s);
        var createdAt = a.TryGetProperty("createdAt", out var ca) && ca.TryGetInt64(out var unix) && unix > 0
            ? DateTimeOffset.FromUnixTimeSeconds(unix).LocalDateTime : (DateTime?)null;
        var promptId = SessionPromptRepository.Create(sid, user.Username, text, urgent ? "URGENT" : "NORMAL",
            urgent && options.Count > 0 ? string.Join('|', options) : null, msgId, createdAt);
        EventRepository.LogEvent(sid, EventType.PROMPT_SENT, $"Pesan {(urgent ? "mendesak" : "penting")} dari chat dikirim ke {user.Username}: \"{text}\"");

        if (session is { } sessionId)
        {
            WakeAgent(sessionId);
            SessionPromptRepository.MarkShownReported(promptId);
            await ReportAsync(msgId, Shown, null, logger);
        }
        else
        {
            await ReportAsync(msgId, NotOnPc, null, logger); // a Mendesak waits; the agent shows it when the child signs in
        }
        return true;
    }

    private static string StateOf(SessionPrompt p)
    {
        if (p.Response == "ANSWER") return Answered;
        return p.ShownReported || p.Status != "PENDING" ? Shown : NotOnPc;
    }

    /// <summary>The agent is about to show a chat prompt that was waiting for the child: tell the VPS once.</summary>
    public static async Task OnServedAsync(SessionPrompt p, Serilog.ILogger logger)
    {
        if (p.ChatMsgId is not { } msgId || p.ShownReported) return;
        SessionPromptRepository.MarkShownReported(p.Id);
        await ReportAsync(msgId, Shown, null, logger);
    }

    /// <summary>The child answered a Mendesak: the answer goes into the chat as the child's reply. Kept for the next connect if the VPS cannot be reached now.</summary>
    public static async Task ReportAnswerAsync(SessionPrompt p, string answer, Serilog.ILogger logger)
    {
        if (p.ChatMsgId is not { } msgId || string.IsNullOrWhiteSpace(answer)) return;
        if (await ReportAsync(msgId, Answered, answer, logger)) SessionPromptRepository.MarkAnswerReported(p.Id);
    }

    /// <summary>Sends the VPS what it has not got yet: the default answer options and answers it missed while it was unreachable.</summary>
    public static async Task OnConnectedAsync(ITunnelRpc rpc, Serilog.ILogger logger)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await rpc.CallAsync(OpPresets, new { presets = SettingsRepository.GetPromptResponsePresets().Take(6).ToArray() }, cts.Token);
            foreach (var p in SessionPromptRepository.GetUnreportedChatAnswers())
                await ReportAnswerAsync(p, p.ResponseReason ?? "", logger);
        }
        catch (Exception e) { logger.Debug(e, "Chat alert sync after connect failed"); }
    }

    /// <summary>The Telegram mirror: a message sent from Telegram also appears in the chat as an admin message at level Penting.</summary>
    public static async Task MirrorAsync(string childSid, string text, bool shown, Serilog.ILogger logger)
    {
        if (!ChatAvailable() || Rpc() is not { } rpc) return;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await rpc.CallAsync(OpPost, new { childSid, text, level = "important", status = shown ? Shown : NotOnPc }, cts.Token);
        }
        catch (Exception e) { logger.Debug(e, "Chat copy of a Telegram message failed"); }
    }

    /// <summary>Tells the VPS what happened to an alert. False when it could not be reached.</summary>
    public static async Task<bool> ReportAsync(long msgId, string status, string? text, Serilog.ILogger logger)
    {
        if (Rpc() is not { Connected: true } rpc) return false;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await rpc.CallAsync(OpUpdate, new { msgId, status, text }, cts.Token);
            return true;
        }
        catch (Exception e)
        {
            logger.Debug(e, "Chat alert report failed");
            return false;
        }
    }

    private static string Str(JsonElement a, string name) =>
        a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
}
