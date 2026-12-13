using System.Diagnostics;
using System.Text.Json;
using ParentalControl.Core.Data;
using ParentalControl.Core.Platform;
using ParentalControl.Core.Vps;
using ParentalControl.Service.Tunnel;
using ParentalControl.Tests.Phase4;

namespace ParentalControl.Tests.Phase5;

/// <summary>Quiet notice cards: where a popup goes (card or message box), the merge rule, the foreground rule, and chat.notice.</summary>
internal static class NoticeChecks
{
    private sealed class FakeRpc : ITunnelRpc
    {
        public bool Connected { get; set; } = true;
        public Task<JsonElement?> CallAsync(string op, object? args, CancellationToken ct) => Task.FromResult<JsonElement?>(null);
    }

    public static void Run()
    {
        var (oldUp, oldEnq, oldWait, oldHold, oldNative) = (NoticeRouter.AgentUp, NoticeRouter.Enqueue, NoticeRouter.WaitTaken, NoticeRouter.Hold, NoticeRouter.Native);
        var (oldSession, oldRpc) = (ChatAlerts.SessionOf, ChatAlerts.Rpc);
        try
        {
            Routing();
            Queue();
            Merge();
            Foreground();
            Placement();
            ChatNotice();
        }
        finally
        {
            (NoticeRouter.AgentUp, NoticeRouter.Enqueue, NoticeRouter.WaitTaken, NoticeRouter.Hold, NoticeRouter.Native) = (oldUp, oldEnq, oldWait, oldHold, oldNative);
            (ChatAlerts.SessionOf, ChatAlerts.Rpc) = (oldSession, oldRpc);
            AgentNoticeQueue.Reset();
            AgentPresence.Reset();
        }
        Console.WriteLine("✅ Notice cards: routing, merge, foreground and chat.notice checks passed.");
    }

    private static void Routing()
    {
        var queued = new List<(int Session, AgentNotice Notice)>();
        var native = new List<(int Session, string Title, string Text, bool Warn, int Timeout, bool Wait)>();
        var holds = new List<TimeSpan>();
        var agentUp = true;
        var taken = true;
        NoticeRouter.AgentUp = _ => agentUp;
        NoticeRouter.Enqueue = (s, n) => queued.Add((s, n));
        NoticeRouter.WaitTaken = (_, _, _) => taken;
        NoticeRouter.Hold = holds.Add;
        NoticeRouter.Native = (s, t, m, w, to, wait) => { native.Add((s, t, m, w, to, wait)); return true; };

        // Agent reachable: a card, never the message box.
        Debug.Assert(NotificationManager.SendMessage(3, "Judul", "Isi", isWarning: false, timeoutSeconds: 20));
        Debug.Assert(queued.Count == 1 && native.Count == 0, "Reachable agent: card only");
        Debug.Assert(queued[0].Session == 3 && queued[0].Notice.kind == "info" && queued[0].Notice.title == "Judul" && queued[0].Notice.text == "Isi", "Info card carries title and text");
        Debug.Assert(holds.Count == 0, "A normal card does not hold the caller");

        NotificationManager.SendMessage(3, "T", "M", isWarning: true);
        Debug.Assert(queued[1].Notice.kind == "warning", "A warning is a warning card");

        // The last-minute warning is sticky; an earlier one is not.
        queued.Clear();
        NotificationManager.SendWarning(3, 1);
        NotificationManager.SendWarning(3, 15);
        Debug.Assert(queued.Count == 2 && queued[0].Notice.kind == "sticky" && queued[1].Notice.kind == "warning", "Warning at 1 minute is sticky, at 15 is not");
        queued.Clear();

        // A caller that logs off right after (wait): sticky card, then the logoff delay is kept.
        NotificationManager.SendMessage(3, "T", "Ditolak", isWarning: true, timeoutSeconds: 5, wait: true);
        Debug.Assert(queued.Count == 1 && queued[0].Notice.kind == "sticky" && native.Count == 0, "wait: sticky card");
        Debug.Assert(holds.Count == 1 && holds[0] >= TimeSpan.FromSeconds(4), "wait: the logoff delay is kept");

        // ... but if the agent never picks it up, the message box is used so the notice is still seen before the logoff.
        taken = false;
        queued.Clear(); holds.Clear();
        NotificationManager.SendMessage(3, "T", "Ditolak", isWarning: true, timeoutSeconds: 5, wait: true);
        Debug.Assert(native.Count == 1 && native[0].Wait && native[0].Text == "Ditolak" && holds.Count == 0, "wait + not picked up: native fallback");

        // Agent not reachable: the old message box, same arguments.
        agentUp = false; taken = true;
        queued.Clear(); native.Clear();
        NotificationManager.SendMessage(9, "Judul", "Isi", isWarning: true, timeoutSeconds: 30);
        Debug.Assert(queued.Count == 0 && native.Count == 1 && native[0] is { Session: 9, Title: "Judul", Text: "Isi", Warn: true, Timeout: 30, Wait: false }, "Unreachable agent: native fallback");
    }

    private static void Queue()
    {
        var clock = DateTime.UtcNow;
        AgentPresence.Now = () => clock;
        AgentNoticeQueue.Now = () => clock;
        AgentPresence.Reset(); AgentNoticeQueue.Reset();
        Debug.Assert(!AgentPresence.IsUp(5), "No poll yet: not up");
        AgentPresence.Record(5);
        Debug.Assert(AgentPresence.IsUp(5) && !AgentPresence.IsUp(6), "Presence is per session");
        clock += TimeSpan.FromSeconds(16);
        Debug.Assert(!AgentPresence.IsUp(5), "Presence ends after missed polls");

        AgentNoticeQueue.Enqueue(5, new AgentNotice("a", "info", "t", "x"));
        AgentNoticeQueue.Enqueue(5, new AgentNotice("b", "info", "t", "y"));
        Debug.Assert(AgentNoticeQueue.Drain(6).Count == 0, "Another session sees nothing");
        var got = AgentNoticeQueue.Drain(5);
        Debug.Assert(got.Select(n => n.id).SequenceEqual(["a", "b"]) && AgentNoticeQueue.Drain(5).Count == 0, "A poll takes the notices once, in order");
        Debug.Assert(AgentNoticeQueue.WaitTaken(5, "a", TimeSpan.FromMilliseconds(10)), "A taken notice is reported as taken");

        AgentNoticeQueue.Enqueue(5, new AgentNotice("c", "sticky", "t", "z"));
        Debug.Assert(!AgentNoticeQueue.WaitTaken(5, "c", TimeSpan.FromMilliseconds(30)), "Not taken in time");
        Debug.Assert(AgentNoticeQueue.Drain(5).Count == 0, "A withdrawn notice never shows late");

        AgentNoticeQueue.Enqueue(5, new AgentNotice("d", "info", "t", "old"));
        clock += NoticeRules.MergeWindow + AgentNoticeQueue.Stale;
        Debug.Assert(AgentNoticeQueue.Drain(5).Count == 0, "A stale notice is dropped");
        AgentPresence.Now = () => DateTime.UtcNow;
        AgentNoticeQueue.Now = () => DateTime.UtcNow;
    }

    private static void Merge()
    {
        Debug.Assert(NoticeKinds.AutoHideSeconds("info") == 6 && NoticeKinds.AutoHideSeconds("warning") == 10 && NoticeKinds.AutoHideSeconds("sticky") == null, "Hide times");
        AgentNotice Chat(string id, long conv, string text) => new(id, "info", "Eka", text, "chat", conv, 1, "Eka");
        var t0 = new DateTime(2026, 12, 13, 10, 0, 0);
        var stack = new NoticeStack();
        var (c1, m1) = stack.Add(Chat("1", 7, "satu"), t0);
        var (c2, m2) = stack.Add(Chat("2", 7, "dua"), t0.AddSeconds(4));
        var (c3, m3) = stack.Add(Chat("3", 7, "tiga"), t0.AddSeconds(12)); // 8 s after the last one: still the same card
        Debug.Assert(!m1 && m2 && m3 && ReferenceEquals(c1, c2) && ReferenceEquals(c2, c3) && stack.Cards.Count == 1, "Messages within 10 s of the same conversation fold into one card");
        Debug.Assert(c3.Count == 3 && c3.Notice.text == "tiga" && c3.Notice.id == "1", "The card counts them and shows the newest, keeping its id");
        Debug.Assert(NoticeRules.ChatText(c3.Notice, c3.Count, (n, who) => $"{n} pesan baru dari {who}") == "3 pesan baru dari Eka", "Merged text");
        Debug.Assert(NoticeRules.ChatText(c1.Notice, 1, (n, who) => "x") == "tiga", "One message shows itself");

        var (_, other) = stack.Add(Chat("4", 8, "lain"), t0.AddSeconds(13));
        Debug.Assert(!other && stack.Cards.Count == 2, "Another conversation is its own card");
        var (_, late) = stack.Add(Chat("5", 7, "lama"), t0.AddSeconds(23)); // 11 s after the card's last message
        Debug.Assert(!late && stack.Cards.Count == 3, "After 10 s a new card starts");
        var (_, sys) = stack.Add(new AgentNotice("6", "info", "T", "x"), t0.AddSeconds(24));
        var (_, sys2) = stack.Add(new AgentNotice("7", "info", "T", "x"), t0.AddSeconds(24));
        Debug.Assert(!sys && !sys2, "Service popups are never merged");

        Debug.Assert(stack.Visible.Count() == 3 && stack.Hidden == 2 && stack.Visible.Last().Notice.id == "7", "Three show, older ones count as +N");
        Debug.Assert(stack.Remove("7") && stack.Hidden == 1 && !stack.Remove("7"), "Closing one brings an older one back");
    }

    private static void Foreground()
    {
        string[] names = ["Keluarga"];
        Debug.Assert(NoticeRules.ChatInForeground("msedge", "Keluarga", names), "The chat app window in front");
        Debug.Assert(NoticeRules.ChatInForeground("msedge.exe", "(3) Keluarga - Microsoft Edge", names), "Unread count and .exe do not matter");
        Debug.Assert(NoticeRules.ChatInForeground("chrome", "keluarga", names), "Case does not matter");
        Debug.Assert(!NoticeRules.ChatInForeground("msedge", "YouTube - Microsoft Edge", names), "Another page of the browser is not the chat");
        Debug.Assert(!NoticeRules.ChatInForeground("notepad", "Keluarga.txt", names), "Another program is not the chat");
        Debug.Assert(!NoticeRules.ChatInForeground(null, "Keluarga", names) && !NoticeRules.ChatInForeground("msedge", "", names), "Nothing known: show it");
    }

    private static void Placement()
    {
        var wa = new NoticeBox(0, 0, 1920, 1040);
        var (l0, t0) = NoticePlacement.Place(wa, 376, 100, null, 16, 8);
        Debug.Assert(l0 == 1920 - 376 - 16 && t0 == 1040 - 100 - 16, "Bottom-right of the work area");
        var widget = new NoticeBox(1650, 960, 250, 60); // docked bottom-right, where the cards would go
        var (l1, t1) = NoticePlacement.Place(wa, 376, 100, widget, 16, 8);
        Debug.Assert(!new NoticeBox(l1, t1, 376, 100).Intersects(widget) && t1 + 100 <= widget.Top, "Above the widget, never over it");
        var tall = new NoticeBox(1650, 20, 250, 1000);
        var (l2, t2) = NoticePlacement.Place(wa, 376, 100, tall, 16, 8);
        Debug.Assert(!new NoticeBox(l2, t2, 376, 100).Intersects(tall), "No room above: beside it");
        var far = new NoticeBox(1650, 40, 250, 60); // the default top-right widget
        var (l3, t3) = NoticePlacement.Place(wa, 376, 100, far, 16, 8);
        Debug.Assert(l3 == l0 && t3 == t0, "A widget elsewhere changes nothing");
    }

    private static void ChatNotice()
    {
        var kid = UserRepository.Upsert("S-1-5-21-999999999-999999999-999999999-9811", "NoticeKid", true);
        var queued = new List<(int Session, AgentNotice Notice)>();
        NoticeRouter.Enqueue = (s, n) => queued.Add((s, n));
        var agentUp = true;
        NoticeRouter.AgentUp = _ => agentUp;
        int? signedIn = 4;
        ChatAlerts.SessionOf = _ => signedIn;
        ChatAlerts.Rpc = () => new FakeRpc();
        SettingsRepository.Set("chat_enabled", "true");

        JsonElement Notice(string sid, long msgId = 11, long convId = 5, string text = "Halo") =>
            JsonSerializer.SerializeToElement(new { msgId, convId, from = "Eka", text, sid });

        Debug.Assert(ChatNotices.Handle(Notice(kid.Sid), out var shown) && shown, "A notice for a signed-in child is shown");
        Debug.Assert(queued.Count == 1 && queued[0].Session == 4 && queued[0].Notice is { kind: "info", title: "Eka", text: "Halo", action: "chat", convId: 5, msgId: 11, sender: "Eka" }, "Info card with the chat action");

        signedIn = null;
        ChatNotices.Handle(Notice(kid.Sid, 12), out shown);
        Debug.Assert(!shown && queued.Count == 1, "Not signed in: dropped, nothing kept");

        signedIn = 4; agentUp = false;
        ChatNotices.Handle(Notice(kid.Sid, 13), out shown);
        Debug.Assert(!shown && queued.Count == 1, "No agent: dropped");
        agentUp = true;

        foreach (var bad in new[] { Notice(kid.Sid, 0), Notice(kid.Sid, 14, 0), Notice(kid.Sid, 15, 5, ""), Notice("S-1-5-unknown", 16) })
        {
            ChatNotices.Handle(bad, out shown);
            Debug.Assert(!shown, "A malformed or unknown notice is ignored");
        }
        Debug.Assert(queued.Count == 1, "Only the good notice was queued");
        UserRepository.DeleteBySid(kid.Sid);
    }
}
