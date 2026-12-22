using System.Text.Json;
using TitipPC.Core.Data;
using TitipPC.Core.Models;
using TitipPC.Core.Services;

namespace TitipPC.Service.Tunnel;

/// <summary>What the PC does when the VPS tells it something happened (calls VPS to PC).</summary>
public static class VpsNotices
{
    public const string DeviceLinked = "device.linked";
    public const string DeviceRevoked = "device.revoked";
    public const string AdminSessionStarted = "admin.session.started";
    public const string ChatCleared = "chat.cleared";

    /// <summary>Handles one call. Returns false for an op this PC does not know.</summary>
    public static async Task<bool> HandleAsync(string op, JsonElement? args, TelegramBotService telegram, Serilog.ILogger logger)
    {
        var a = args is { ValueKind: JsonValueKind.Object } obj ? obj : default;
        switch (op)
        {
            case DeviceLinked:
            {
                var sid = Text(a, "childSid");
                var child = Text(a, "childName") is { Length: > 0 } n ? n : UserRepository.GetBySid(sid)?.Username ?? "?";
                var device = Text(a, "deviceName");
                var pending = a.ValueKind == JsonValueKind.Object && a.TryGetProperty("pending", out var p) && p.ValueKind == JsonValueKind.True;
                EventRepository.LogEvent(sid, EventType.DEVICE_LINKED, Clean(device));
                // A phone that is waiting for approval does not link the child yet.
                if (!pending) LinkEnforcement.OnLinked(sid);
                await NotifyAsync(telegram, SettingsText(
                    $"HP baru terhubung ke akun {Clean(child)}: {Clean(device)}{(pending ? " (menunggu persetujuan)" : "")}",
                    $"New phone linked to {Clean(child)}'s account: {Clean(device)}{(pending ? " (waiting for approval)" : "")}"), logger);
                return true;
            }
            case DeviceRevoked:
                EventRepository.LogEvent(Text(a, "childSid"), EventType.DEVICE_REVOKED, Clean(Text(a, "deviceName")));
                // Ask the VPS who is still linked, without holding up the notice. A failure is retried by the next tick.
                var revokedSid = Text(a, "childSid"); // read now: the notice's JSON is gone once this returns
                _ = Task.Run(async () =>
                {
                    try
                    {
                        if (!await LinkEnforcement.OnRevokedAsync(revokedSid))
                            logger.Warning("Phone list check after a revoke failed; the next tick tries again");
                    }
                    catch (Exception e) { logger.Warning(e, "Phone list check after a revoke failed"); }
                });
                return true;
            case AdminSessionStarted:
                EventRepository.LogEvent("", EventType.ADMIN_VPS_SESSION,
                    $"remember={(a.ValueKind == JsonValueKind.Object && a.TryGetProperty("remember", out var r) && r.ValueKind == JsonValueKind.True)}");
                if (SettingsRepository.IsVpsNotifyNewSessionEnabled())
                    await NotifyAsync(telegram, SettingsText(
                        "Sesi admin baru dibuka lewat VPS. Jika bukan Anda, putuskan VPS di PC.",
                        "A new admin session was opened through the VPS. If this was not you, disconnect the VPS on the PC."), logger);
                return true;
            case ChatCleared:
                LogCleared(a);
                return true;
            case ChatAlerts.OpAlert: return await ChatAlerts.HandleAlertAsync(a, logger);
            case ChatNotices.OpNotice: return ChatNotices.Handle(a, out _);
            default:
                return false;
        }
    }

    /// <summary>The admin cleared chat history on the VPS: one line in Aktivitas, at the time it was done. The details are
    /// data (who, what, which chat, how much; never a message), and the dashboard writes them in its language.</summary>
    private static void LogCleared(JsonElement a)
    {
        var at = Number(a, "at");
        if (at <= 0) return;
        var details = JsonSerializer.Serialize(new
        {
            id = Number(a, "id"), at, by = Clean(Text(a, "by")), what = Text(a, "what") == "photos" ? "photos" : "all",
            range = Text(a, "range") is "1w" or "1m" or "3m" ? Text(a, "range") : "all",
            all = Flag(a, "all"), group = Flag(a, "group"), chat = Clean(Text(a, "chat")),
            msgs = Number(a, "msgs"), imgs = Number(a, "imgs")
        });
        EventRepository.LogOnce("", EventType.CHAT_CLEARED, details, DateTimeOffset.FromUnixTimeSeconds(at).LocalDateTime);
    }

    private static long Number(JsonElement a, string name) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n) ? n : 0;

    private static bool Flag(JsonElement a, string name) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    /// <summary>Strip what Markdown would read as formatting and what a name should not carry.</summary>
    private static string Clean(string s)
    {
        var t = new string(s.Where(c => !char.IsControl(c) && c is not ('*' or '_' or '`' or '[' or ']')).ToArray());
        return t.Length > 60 ? t[..60] : t;
    }

    private static string SettingsText(string id, string en) =>
        SettingsRepository.Get(SettingsRepository.KeyLanguagePreset, "id") == "en" ? en : id;

    private static string Text(JsonElement a, string name) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    /// <summary>Sends to Telegram, or keeps the message for the next time the internet is back.</summary>
    private static async Task NotifyAsync(TelegramBotService telegram, string text, Serilog.ILogger logger)
    {
        var chatId = SettingsRepository.Get(SettingsRepository.KeyTelegramChatId);
        var sent = false;
        try
        {
            sent = !string.IsNullOrWhiteSpace(chatId) && await TelegramBotService.CheckConnectivityAsync() && await telegram.SendTextMessageAsync(chatId, text);
        }
        catch (Exception e)
        {
            logger.Warning(e, "VPS notice could not be sent");
        }
        // No Telegram set up: nothing to deliver now or later.
        if (!sent && !string.IsNullOrWhiteSpace(chatId)) PendingNotificationRepository.Enqueue("VPS_NOTICE", JsonSerializer.Serialize(new { text }), DateTime.Now);
    }
}
