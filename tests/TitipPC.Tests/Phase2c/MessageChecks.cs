using System.Diagnostics;
using System.Text.RegularExpressions;
using ParentalControl.Core;
using ParentalControl.Core.Data;
using ParentalControl.Core.Models;
using ParentalControl.Core.Platform;

namespace ParentalControl.Tests.Phase2c;

internal static class MessageChecks
{
    public static void Run()
    {
        SettingsRepository.ApplyLanguagePreset("id");
        SettingsRepository.Set(SettingsRepository.KeyMsgLimitWarn, "custom warn {minutes}");
        SettingsRepository.Set(SettingsRepository.KeyMsgRemoteLock, "");
        Debug.Assert(SettingsRepository.GetMessage(SettingsRepository.KeyMsgRemoteLock) == SettingsRepository.DefaultMessages("id")[SettingsRepository.KeyMsgRemoteLock], "Blank falls back");
        Debug.Assert(SettingsRepository.Get(SettingsRepository.KeyMsgLimitWarn) == "custom warn {minutes}", "Fallback must not rewrite other messages");
        Debug.Assert(SettingsRepository.Get(SettingsRepository.KeyMsgRemoteLock) == "", "Fallback writes nothing");
        Debug.Assert(SettingsRepository.GetMessage("msg_nope") == "", "Unknown key");
        Debug.Assert(SettingsInput.MessageNames.Count == 8 && SettingsRepository.DefaultMessages("en").Count == 8, "Eight messages");

        bool Apply(string json) { using var d = System.Text.Json.JsonDocument.Parse(json); return SettingsInput.TryApply(d.RootElement, out _); }
        Debug.Assert(Apply("""{"messages":{"remoteLock":"  Istirahat dulu  "}}""") && SettingsRepository.Get(SettingsRepository.KeyMsgRemoteLock) == "Istirahat dulu", "Saved trimmed");
        foreach (var bad in new[] { """{"messages":{"nope":"x"}}""", """{"messages":{"remoteLock":5}}""", """{"messages":[]}""",
            "{\"messages\":{\"remoteLock\":\"ok\",\"limitWarn\":\"" + new string('a', 501) + "\"}}" })
            Debug.Assert(!Apply(bad), $"Should reject {bad[..Math.Min(60, bad.Length)]}");
        Debug.Assert(SettingsRepository.Get(SettingsRepository.KeyMsgRemoteLock) == "Istirahat dulu", "Rejected payload changes nothing");
        Debug.Assert(Apply("""{"languagePreset":"en","messages":{"remoteLock":"mine"}}""") && SettingsRepository.Get(SettingsRepository.KeyMsgRemoteLock) == "mine", "Language first, then messages");

        // Popup titles, logon banner and lock countdown follow the child language
        Debug.Assert(PopupText.Language() == "en", "Preset is read");
        var end = new TimeOnly(17, 30);
        Debug.Assert(PopupText.SignInCard("en", "Ari", 90 * 60, end) == "Hi, Ari · 1 h 30 min left, until 17:30", "English sign-in card");
        Debug.Assert(PopupText.SignInCard("id", "Ari", 90 * 60, end) == "Halo, Ari · sisa 1 jam 30 menit sampai 17.30", "Indonesian sign-in card");
        Debug.Assert(PopupText.SignInCard("id", "Ari", 29 * 60 + 3, new TimeOnly(19, 19)) == "Halo, Ari · sisa 29 menit sampai 19.19", "Minutes only");
        Debug.Assert(PopupText.SignInCard("en", "Ari", 3600, end) == "Hi, Ari · 1 h left, until 17:30", "Whole hours");
        Debug.Assert(PopupText.SignInCard("en", "Ari", 40, end) == "Hi, Ari · under 1 min left, until 17:30", "Under a minute");
        Debug.Assert(PopupText.LockCountdown("en", "Break", 15) == "Break\n\n(The screen will lock automatically in 15 seconds)", "English countdown");
        Debug.Assert(PopupText.LockCountdown("id", "Rehat", 15) == "Rehat\n\n(Layar akan otomatis dikunci dalam 15 detik)", "Indonesian countdown");
        foreach (var title in Enum.GetValues<PopupTitle>())
            Debug.Assert(PopupText.Title(title, "id") != PopupText.Title(title, "en") && PopupText.Title(title, "id").StartsWith("Parental Control"), $"Title {title} in both languages");
        Debug.Assert(PopupText.Title(PopupTitle.SessionActive, "") == PopupText.Title(PopupTitle.SessionActive, "id"), "Blank preset means Indonesian");
        Debug.Assert(PopupText.Until(" (boleh sampai 21:00)", "en") == " (allowed until 21:00)" && PopupText.Until(" (boleh sampai 21:00)", "id") == " (boleh sampai 21:00)", "Window extension note");
        SettingsRepository.ApplyLanguagePreset("id");

        Debug.Assert(WebAddress.Port(null) == 5050 && WebAddress.Port("0") == 5050 && WebAddress.Port("8080") == 8080, "Port rule");
        Debug.Assert(WebAddress.PickLanAddress([new("127.0.0.1", false, false), new("169.254.3.4", true, false), new("172.20.0.1", false, true), new("192.168.1.7", true, false)]) == "192.168.1.7", "LAN address");
        Debug.Assert(WebAddress.PickLanAddress([new("10.0.0.2", true, true), new("192.168.1.9", false, false)]) == "192.168.1.9", "Physical beats a virtual gateway");
        Debug.Assert(WebAddress.PickLanAddress([new("127.0.0.1", false, false)]) == null, "No network");
        Debug.Assert(WebAddress.AdminUrl("localhost", 5050) == "http://localhost:5050/admin", "URL");
        var host = File.ReadAllText(Path.Combine(TestPaths.RepoRoot(), "src/ParentalControl.Service/Web/WebServerHost.cs"));
        Debug.Assert(Regex.Matches(host, @"language = SettingsRepository\.Get\(SettingsRepository\.KeyLanguagePreset").Count >= 2, "Agent status carries the language");
        Console.WriteLine("✅ Child Messages & Web Address Passed.");
    }
}
