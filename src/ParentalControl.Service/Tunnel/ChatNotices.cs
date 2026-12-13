using System.Text.Json;
using ParentalControl.Core.Data;
using ParentalControl.Core.Platform;

namespace ParentalControl.Service.Tunnel;

/// <summary>
/// A normal chat message for a child who reads the chat on this PC. The VPS calls <c>chat.notice</c> (msgId, convId, from, text, sid);
/// this turns it into an info card in that child's Windows session if they are signed in, otherwise the notice is dropped
/// (the message is in the chat). Penting and Mendesak never come here: they keep <c>chat.alert</c>.
/// </summary>
public static class ChatNotices
{
    public const string OpNotice = "chat.notice";
    public const string ActionChat = "chat";
    public const int TextMax = 120;

    /// <summary>Handles one <c>chat.notice</c>. Always true: the op is known whatever the content. Returns what it did through <paramref name="shown"/>.</summary>
    public static bool Handle(JsonElement a, out bool shown)
    {
        shown = false;
        if (a.ValueKind != JsonValueKind.Object) return true;
        var sid = Str(a, "sid");
        var from = Str(a, "from").Trim();
        var text = Str(a, "text").Trim();
        var msgId = Long(a, "msgId");
        var convId = Long(a, "convId");
        if (sid.Length == 0 || text.Length == 0 || msgId <= 0 || convId <= 0) return true;
        if (!ChatAlerts.ChatAvailable() || UserRepository.GetBySid(sid) == null) return true;
        if (ChatAlerts.SessionOf(sid) is not { } session || !NoticeRouter.AgentUp(session)) return true; // not signed in, or no Agent: dropped, the message is in the chat
        if (text.Length > TextMax) text = text[..TextMax];
        if (from.Length > 60) from = from[..60];

        NoticeRouter.Enqueue(session, new AgentNotice(Guid.NewGuid().ToString("N"), NoticeKinds.Info, from, text, ActionChat, convId, msgId, from, Bool(a, "mute")));
        shown = true;
        return true;
    }

    private static string Str(JsonElement a, string name) =>
        a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    private static bool Bool(JsonElement a, string name) =>
        a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    private static long Long(JsonElement a, string name) =>
        a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n) ? n : 0;
}
