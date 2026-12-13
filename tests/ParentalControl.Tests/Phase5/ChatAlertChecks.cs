using System.Diagnostics;
using System.Text.Json;
using ParentalControl.Core.Data;
using ParentalControl.Core.Vps;
using ParentalControl.Service.Tunnel;
using ParentalControl.Tests.Phase4;

namespace ParentalControl.Tests.Phase5;

/// <summary>Penting and Mendesak from the family chat: chat.alert becomes a prompt for the child, and what happens to it goes back to the VPS.</summary>
internal static class ChatAlertChecks
{
    private sealed class FakeRpc : ITunnelRpc
    {
        public bool Connected { get; set; } = true;
        public List<(string Op, JsonElement Args)> Calls { get; } = [];

        public Task<JsonElement?> CallAsync(string op, object? args, CancellationToken ct)
        {
            if (!Connected) throw new VpsCallException(VpsCallException.Offline);
            Calls.Add((op, JsonSerializer.SerializeToElement(args, VpsProtocol.Json)));
            return Task.FromResult<JsonElement?>(null);
        }

        public List<JsonElement> Updates(string status) =>
            Calls.Where(c => c.Op == ChatAlerts.OpUpdate && c.Args.GetProperty("status").GetString() == status).Select(c => c.Args).ToList();
    }

    private static JsonElement Alert(long msgId, string sid, string level, string text, string[]? options = null, DateTime? created = null) =>
        JsonSerializer.SerializeToElement(new
        {
            msgId, childSid = sid, level, text, options, adminName = "Eka",
            createdAt = new DateTimeOffset(created ?? DateTime.Now).ToUnixTimeSeconds()
        });

    public static void Run()
    {
        var logger = Phase4Host.Logger;
        var (oldSession, oldWake, oldRpc, oldNow) = (ChatAlerts.SessionOf, ChatAlerts.WakeAgent, ChatAlerts.Rpc, SessionPromptRepository.Now);
        var kid = UserRepository.Upsert("S-1-5-21-999999999-999999999-999999999-9801", "AlertKid", true);
        var rpc = new FakeRpc();
        var woken = new List<int>();
        int? signedIn = 7;
        var now = DateTime.Now;
        ChatAlerts.Rpc = () => rpc;
        ChatAlerts.SessionOf = _ => signedIn;
        ChatAlerts.WakeAgent = id => woken.Add(id);
        SessionPromptRepository.Now = () => now;
        void Handle(JsonElement a) => ChatAlerts.HandleAlertAsync(a, logger).GetAwaiter().GetResult();

        try
        {
            // Penting, child at the PC: a prompt that is not a Mendesak, no options, closes by itself; the VPS hears "shown".
            Handle(Alert(101, kid.Sid, "important", "Makan dulu"));
            var penting = SessionPromptRepository.GetByChatMsgId(101)!;
            Debug.Assert(penting != null && penting.ChatMsgId == 101 && !penting.IsMendesak && penting.Message == "Makan dulu", "Penting becomes a prompt");
            Debug.Assert(penting.CustomOptions == null && penting.ShownReported, "A Penting has no answer options");
            Debug.Assert(woken.SequenceEqual([7]), "The agent is started in the child's session");
            Debug.Assert(rpc.Updates(ChatAlerts.Shown).Count == 1 && rpc.Updates(ChatAlerts.Shown)[0].GetProperty("msgId").GetInt64() == 101, "The VPS is told it is up");
            Debug.Assert(SessionPromptRepository.GetActivePrompt(kid.Username)!.Id == penting.Id, "The agent finds it");

            // It closes by itself: past its lifetime it is no longer offered and counts as a timeout.
            now += TimeSpan.FromSeconds(95);
            Debug.Assert(SessionPromptRepository.GetActivePrompt(kid.Username) == null, "A Penting is gone after about 60 s");
            Debug.Assert(SessionPromptRepository.GetById(penting.Id)!.Status == "TIMEOUT", "...and marked as timed out");
            now = DateTime.Now;

            // Penting, child away: not held, not even stored.
            signedIn = null;
            rpc.Calls.Clear();
            Handle(Alert(102, kid.Sid, "important", "Halo"));
            Debug.Assert(SessionPromptRepository.GetByChatMsgId(102) == null, "A Penting is not held for an absent child");
            Debug.Assert(rpc.Updates(ChatAlerts.NotOnPc).Count == 1, "The VPS hears not_on_pc");

            // Mendesak, child away: held. It shows when the child signs in, and the VPS is told then.
            rpc.Calls.Clear();
            Handle(Alert(103, kid.Sid, "urgent", "Matikan PC", ["Oke", "Nanti"]));
            var mend = SessionPromptRepository.GetByChatMsgId(103)!;
            Debug.Assert(mend.IsMendesak && mend.CustomOptions == "Oke|Nanti" && !mend.ShownReported, "A Mendesak is stored for later");
            Debug.Assert(rpc.Updates(ChatAlerts.NotOnPc).Count == 1 && rpc.Updates(ChatAlerts.Shown).Count == 0, "Away: not_on_pc");
            now += TimeSpan.FromMinutes(59);
            var served = SessionPromptRepository.GetActivePrompt(kid.Username);
            Debug.Assert(served?.Id == mend.Id, "Still held after 59 minutes");
            ChatAlerts.OnServedAsync(served!, logger).GetAwaiter().GetResult();
            ChatAlerts.OnServedAsync(SessionPromptRepository.GetById(mend.Id)!, logger).GetAwaiter().GetResult();
            Debug.Assert(rpc.Updates(ChatAlerts.Shown).Count == 1, "Shown is reported once, when the agent gets it");

            // After the hour it is not shown any more.
            now = DateTime.Now;
            Handle(Alert(104, kid.Sid, "urgent", "Terlambat", null, now));
            now += TimeSpan.FromMinutes(61);
            Debug.Assert(SessionPromptRepository.GetActivePrompt(kid.Username) == null, "A Mendesak older than an hour is dropped");
            Debug.Assert(SessionPromptRepository.GetById(mend.Id)!.Status == "TIMEOUT", "The held one expired too");
            now = DateTime.Now;

            // Re-delivery after a reconnect: the same message makes no second prompt, it only reports its state again.
            signedIn = 7;
            rpc.Calls.Clear();
            Handle(Alert(105, kid.Sid, "urgent", "Sekali saja"));
            Handle(Alert(105, kid.Sid, "urgent", "Sekali saja"));
            Debug.Assert(SessionPromptRepository.GetHistory(50).Count(p => p.ChatMsgId == 105) == 1, "One prompt per chat message");
            Debug.Assert(rpc.Updates(ChatAlerts.Shown).Count == 2, "The second delivery reports the state again");

            // Mendesak queue: one at a time, the oldest first, and a Penting does not jump in front.
            var first = SessionPromptRepository.GetByChatMsgId(105)!;
            Handle(Alert(106, kid.Sid, "urgent", "Kedua"));
            Handle(Alert(107, kid.Sid, "important", "Penting di antara"));
            Debug.Assert(SessionPromptRepository.GetActivePrompt(kid.Username)!.Id == first.Id, "The first Mendesak stays in front");
            SessionPromptRepository.ResolvePrompt(first.Id, "ANSWER", "Oke", 5);
            Debug.Assert(SessionPromptRepository.GetActivePrompt(kid.Username)!.ChatMsgId == 106, "The next Mendesak comes after the answer");

            // The answer goes to the VPS as a call that carries the text.
            rpc.Calls.Clear();
            var answered = SessionPromptRepository.GetById(first.Id)!;
            ChatAlerts.ReportAnswerAsync(answered, "Oke, segera logout", logger).GetAwaiter().GetResult();
            var upd = rpc.Updates(ChatAlerts.Answered).Single();
            Debug.Assert(upd.GetProperty("msgId").GetInt64() == 105 && upd.GetProperty("text").GetString() == "Oke, segera logout", "answered{text}");
            Debug.Assert(SessionPromptRepository.GetById(first.Id)!.AnswerReported, "Marked as delivered");

            // The VPS cannot be reached: the answer is kept and sent when the tunnel is back.
            var second = SessionPromptRepository.GetByChatMsgId(106)!;
            SessionPromptRepository.ResolvePrompt(second.Id, "ANSWER", "Nanti ya", 9);
            rpc.Connected = false;
            ChatAlerts.ReportAnswerAsync(SessionPromptRepository.GetById(second.Id)!, "Nanti ya", logger).GetAwaiter().GetResult();
            Debug.Assert(!SessionPromptRepository.GetById(second.Id)!.AnswerReported, "Not delivered while offline");
            Debug.Assert(SessionPromptRepository.GetUnreportedChatAnswers().Any(p => p.Id == second.Id), "Kept for later");
            rpc.Connected = true;
            rpc.Calls.Clear();
            ChatAlerts.OnConnectedAsync(rpc, logger).GetAwaiter().GetResult();
            Debug.Assert(rpc.Calls.Any(c => c.Op == ChatAlerts.OpPresets), "The default answer options are sent on connect");
            Debug.Assert(rpc.Updates(ChatAlerts.Answered).Any(u => u.GetProperty("msgId").GetInt64() == 106), "The missed answer is sent on connect");
            Debug.Assert(SessionPromptRepository.GetById(second.Id)!.AnswerReported, "...and then marked");

            // Junk is ignored, not shown.
            rpc.Calls.Clear();
            Handle(Alert(108, kid.Sid, "loud", "x"));
            Handle(Alert(109, "S-unknown", "urgent", "x"));
            Handle(Alert(0, kid.Sid, "urgent", "x"));
            Handle(Alert(110, kid.Sid, "urgent", "   "));
            Debug.Assert(SessionPromptRepository.GetHistory(50).All(p => p.ChatMsgId is not (108 or 109 or 110)), "Bad alerts make no prompt");
        }
        finally
        {
            (ChatAlerts.SessionOf, ChatAlerts.WakeAgent, ChatAlerts.Rpc, SessionPromptRepository.Now) = (oldSession, oldWake, oldRpc, oldNow);
            UserRepository.DeleteBySid(kid.Sid);
        }
        Console.WriteLine("✅ Chat alerts (Penting and Mendesak) Passed.");
    }
}
