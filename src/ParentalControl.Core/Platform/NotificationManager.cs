using ParentalControl.Core.Data;
using ParentalControl.Core.Models;
namespace ParentalControl.Core.Platform;

public static class NotificationManager
{
    /// <summary>Every popup for a child goes through here: a quiet card in the Agent, the Windows message box only when the Agent cannot be reached.</summary>
    public static bool SendMessage(int sessionId, string title, string message, bool isWarning = false, int timeoutSeconds = 20, bool wait = false, bool sticky = false) =>
        NoticeRouter.Send(sessionId, title, message, isWarning, timeoutSeconds, wait, sticky);

    /// <summary>
    /// The Windows message box (WTSSendMessage). Only <see cref="NoticeRouter"/> calls this, and only for a notice that a logoff or lock
    /// follows when the Agent never came for it (a check fails on any other caller).
    /// </summary>
    public static bool SendNative(int sessionId, string title, string message, bool isWarning = false, int timeoutSeconds = 20, bool wait = false)
    {
        try
        {
            var style = isWarning
                ? NativeMethods.MB_ICONWARNING | NativeMethods.MB_OK
                : NativeMethods.MB_ICONINFORMATION | NativeMethods.MB_OK;

            var titleBytes = (title ?? string.Empty).Length * 2;
            var messageBytes = (message ?? string.Empty).Length * 2;

            return NativeMethods.WTSSendMessageW(
                NativeMethods.WTS_CURRENT_SERVER_HANDLE,
                sessionId,
                title ?? string.Empty,
                titleBytes,
                message ?? string.Empty,
                messageBytes,
                style,
                timeoutSeconds,
                out _,
                wait);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// The small info card at sign-in: "Halo, Dreitama · sisa 29 menit sampai 19.19". The number is the one the widget shows
    /// (<see cref="EffectiveRemaining"/>). Nothing for a child without a limit. Returns the text it queued, or null.
    /// </summary>
    public static string? SendSignInCard(int sessionId, string username, int allowanceRemainingMinutes, LimitConfig? limit, DateTime now)
    {
        if (limit == null) return null;
        var seconds = EffectiveRemaining.Seconds(allowanceRemainingMinutes, 0, limit, now.TimeOfDay);
        if (seconds <= 0) return null;
        var windowSeconds = EffectiveRemaining.WindowSeconds(limit, now.TimeOfDay);
        // Window-limited: the end of the window itself; allowance-limited: when the allowance runs out.
        var endsAt = seconds >= windowSeconds ? limit.ScheduleEnd : TimeOnly.FromDateTime(now.AddSeconds(seconds));
        var text = PopupText.SignInCard(PopupText.Language(), username, seconds, endsAt);
        SendMessage(sessionId, "", text, isWarning: false, timeoutSeconds: 6);
        return text;
    }

    public static void SendWarning(int sessionId, int minutesRemaining)
    {
        var title = PopupText.Title(PopupTitle.TimeWarning, PopupText.Language());
        var msg = SettingsRepository.GetMessage(SettingsRepository.KeyMsgLimitWarn, new Dictionary<string, string>
        {
            ["minutes"] = minutesRemaining.ToString()
        });

        SendMessage(sessionId, title, msg, isWarning: true, timeoutSeconds: 30, sticky: minutesRemaining <= 1);
    }

    public static void SendCurfewWarning(int sessionId, int minutesRemaining, TimeOnly curfewTime)
    {
        var title = PopupText.Title(PopupTitle.CurfewWarning, PopupText.Language());
        var msg = SettingsRepository.GetMessage(SettingsRepository.KeyMsgCurfewWarn, new Dictionary<string, string>
        {
            ["minutes"] = minutesRemaining.ToString(),
            ["curfew_end"] = curfewTime.ToString("HH:mm")
        });

        SendMessage(sessionId, title, msg, isWarning: true, timeoutSeconds: 30, sticky: minutesRemaining <= 1);
    }
}
