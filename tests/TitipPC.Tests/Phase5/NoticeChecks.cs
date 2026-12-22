using System.Diagnostics;
using System.Text.Json;
using TitipPC.Core.Data;
using TitipPC.Core.Models;
using TitipPC.Core.Platform;
using TitipPC.Core.Vps;
using TitipPC.Service.Tunnel;
using TitipPC.Tests.Phase4;

namespace TitipPC.Tests.Phase5;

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
        var (oldUp, oldEnq, oldWait, oldHold, oldNative, oldStart) = (NoticeRouter.AgentUp, NoticeRouter.Enqueue, NoticeRouter.WaitTaken, NoticeRouter.Hold, NoticeRouter.Native, NoticeRouter.StartAgent);
        var (oldSession, oldRpc) = (ChatAlerts.SessionOf, ChatAlerts.Rpc);
        try
        {
            NoNativeOutsideRouter();
            Routing();
            SignInCard();
            TabHoverRules();
            Queue();
            Merge();
            Foreground();
            Sounds();
            Placement();
            ChatNotice();
        }
        finally
        {
            (NoticeRouter.AgentUp, NoticeRouter.Enqueue, NoticeRouter.WaitTaken, NoticeRouter.Hold, NoticeRouter.Native, NoticeRouter.StartAgent) = (oldUp, oldEnq, oldWait, oldHold, oldNative, oldStart);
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

        // Agent not up yet, notice nobody waits for: queued, the Agent is started, never the message box.
        var started = new List<int>();
        NoticeRouter.StartAgent = started.Add;
        agentUp = false; taken = true;
        queued.Clear(); native.Clear(); holds.Clear();
        Debug.Assert(NotificationManager.SendMessage(9, "Judul", "Isi", isWarning: true, timeoutSeconds: 30), "Not up: still reported as sent");
        Debug.Assert(queued.Count == 1 && queued[0].Session == 9 && queued[0].Notice.kind == "warning" && started.SequenceEqual([9]) && native.Count == 0 && holds.Count == 0,
            "Agent down: queued + Agent started, no message box, no hold");

        // A reachable agent is not started again.
        agentUp = true; started.Clear();
        NotificationManager.SendMessage(9, "Judul", "Isi");
        Debug.Assert(started.Count == 0, "Agent up: not started");

        // Agent down + wait (a logoff follows): the Agent is started, the card is taken, the hold is kept, still no message box.
        agentUp = false; taken = true; queued.Clear(); holds.Clear();
        NotificationManager.SendMessage(9, "T", "Ditolak", isWarning: true, timeoutSeconds: 5, wait: true);
        Debug.Assert(queued.Count == 1 && queued[0].Notice.kind == "sticky" && started.SequenceEqual([9]) && native.Count == 0 && holds.Count == 1 && holds[0] >= TimeSpan.FromSeconds(5),
            "Agent down + wait: started, sticky card, hold kept, no message box");
        Debug.Assert(NoticeRouter.PickupLimit == TimeSpan.FromSeconds(10), "A waiting notice gives the Agent 10 s to come");

        // Agent down + wait and it never comes: the message box is the last resort (the notice is withdrawn from the queue by WaitTaken).
        taken = false; started.Clear(); queued.Clear(); holds.Clear(); native.Clear();
        NotificationManager.SendMessage(9, "Judul", "Isi", isWarning: true, timeoutSeconds: 5, wait: true);
        Debug.Assert(started.Count == 1 && native.Count == 1 && native[0] is { Session: 9, Title: "Judul", Text: "Isi", Warn: true, Timeout: 5, Wait: true } && holds.Count == 0,
            "Agent never came: native last resort, same arguments");
    }

    /// <summary>Nothing but the router's one fallback may use the Windows message box.</summary>
    private static void NoNativeOutsideRouter()
    {
        var src = Path.Combine(TitipPC.Tests.Phase2c.TestPaths.RepoRoot(), "src");
        var sep = Path.DirectorySeparatorChar;
        var files = Directory.EnumerateFiles(src, "*.cs", SearchOption.AllDirectories)
            .Where(p => !p.Contains($"{sep}obj{sep}") && !p.Contains($"{sep}bin{sep}"))
            .ToDictionary(p => p, p => File.ReadAllText(p));
        List<string> Using(string word) => files.Where(f => f.Value.Contains(word)).Select(f => Path.GetFileName(f.Key)).Order().ToList();
        var sendNative = Using("SendNative");
        Debug.Assert(sendNative.SequenceEqual(["Notices.cs", "NotificationManager.cs"]), $"SendNative is used outside the router: {string.Join(", ", sendNative)}");
        var routerSrc = files.Single(f => Path.GetFileName(f.Key) == "Notices.cs").Value;
        Debug.Assert(System.Text.RegularExpressions.Regex.Matches(routerSrc, @"\bNative\(").Count == 1, "The router calls the message box in exactly one place");
        var wts = Using("WTSSendMessageW");
        Debug.Assert(wts.SequenceEqual(["NativeMethods.cs", "NotificationManager.cs"]), $"WTSSendMessageW is used outside SendNative: {string.Join(", ", wts)}");
        var nm = files.Single(f => Path.GetFileName(f.Key) == "NotificationManager.cs").Value;
        Debug.Assert(System.Text.RegularExpressions.Regex.Matches(nm, @"WTSSendMessageW\(").Count == 1, "Only SendNative calls WTSSendMessageW");
    }

    /// <summary>
    /// Sign-in: the card is queued and the Agent started (never the message box), with the number the widget shows:
    /// the smaller of the remaining allowance and the time to the end of the window.
    /// </summary>
    private static void SignInCard()
    {
        var events = new List<string>();
        var queued = new List<AgentNotice>();
        var native = 0;
        var agentUp = false;
        NoticeRouter.AgentUp = _ => agentUp;
        NoticeRouter.Enqueue = (s, n) => { events.Add("enqueue"); queued.Add(n); };
        NoticeRouter.StartAgent = s => { events.Add("start"); agentUp = true; }; // the Agent comes up and polls within seconds
        NoticeRouter.WaitTaken = (_, _, _) => true;
        NoticeRouter.Hold = _ => { };
        NoticeRouter.Native = (_, _, _, _, _, _) => { native++; return true; };

        var limit = new LimitConfig { DailyMinutes = 300, ScheduleStart = new TimeOnly(8, 0), ScheduleEnd = new TimeOnly(19, 19) };
        var now = new DateTime(2026, 12, 13, 18, 49, 57);

        // The owner's case: 4 h 26 min of allowance left, but the window ends in 29 min 3 s: the card says 29 minutes, not 4 h 26 min.
        SettingsRepository.ApplyLanguagePreset("id");
        var text = NotificationManager.SendSignInCard(4, "Dreitama", 4 * 60 + 26, limit, now);
        Debug.Assert(text == "Halo, Dreitama · sisa 29 menit sampai 19.19", $"Window-limited card: {text}");
        Debug.Assert(events.SequenceEqual(["enqueue", "start"]) && native == 0, "Card queued, then the Agent started, no message box");
        Debug.Assert(queued is [{ kind: "info", title: "", text: "Halo, Dreitama · sisa 29 menit sampai 19.19" }], "One info card without title");
        Debug.Assert(EffectiveRemaining.Seconds(4 * 60 + 26, 0, limit, now.TimeOfDay) / 60 == 29, "Same number as the widget (EffectiveRemaining)");

        // The allowance runs out first: that moment is the end shown.
        SettingsRepository.ApplyLanguagePreset("en");
        queued.Clear();
        text = NotificationManager.SendSignInCard(4, "Dreitama", 20, limit, new DateTime(2026, 12, 13, 10, 0, 0));
        Debug.Assert(text == "Hi, Dreitama · 20 min left, until 10:20" && queued.Count == 1, $"Allowance-limited card: {text}");

        // Unlimited child (no limit): no card at all. Used-up or outside the window: no card (sign-in is denied before).
        queued.Clear();
        Debug.Assert(NotificationManager.SendSignInCard(4, "Dreitama", 0, null, now) == null && NotificationManager.SendSignInCard(4, "Dreitama", 0, limit, now) == null && queued.Count == 0, "No card without a limit or time");
        SettingsRepository.ApplyLanguagePreset("id");
    }

    /// <summary>Controls.xaml: a chosen tab or chip never takes the hover look, and hover never hides the chosen state.</summary>
    private static void TabHoverRules()
    {
        System.Xml.Linq.XNamespace p = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        System.Xml.Linq.XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var doc = System.Xml.Linq.XDocument.Load(Path.Combine(TitipPC.Tests.Phase2c.TestPaths.RepoRoot(), "src/Shared/Controls.xaml"));

        var tab = doc.Descendants(p + "Style").Single(s => (string?)s.Attribute("TargetType") == "TabItem" && s.Attribute(x + "Key") == null);
        var tabTriggers = tab.Descendants(p + "ControlTemplate.Triggers").Single().Elements().ToList();
        var hover = tabTriggers.Single(t => t.Descendants(p + "Setter").Any(s => (string?)s.Attribute("TargetName") == "Face" && ((string?)s.Attribute("Value"))!.Contains("--raised")));
        Debug.Assert(hover.Name == p + "MultiTrigger", "TabItem hover must be a MultiTrigger");
        var conds = hover.Descendants(p + "Condition").ToDictionary(c => (string)c.Attribute("Property")!, c => (string)c.Attribute("Value")!);
        Debug.Assert(conds.GetValueOrDefault("IsMouseOver") == "True" && conds.GetValueOrDefault("IsSelected") == "False", "TabItem hover applies only while IsSelected=False");
        Debug.Assert(tabTriggers.Any(t => t.Name == p + "Trigger" && (string?)t.Attribute("Property") == "IsSelected" && (string?)t.Attribute("Value") == "True"), "TabItem keeps its selected trigger");

        var chip = doc.Descendants(p + "Style").Single(s => (string?)s.Attribute(x + "Key") == "Chip");
        var chipTriggers = chip.Element(p + "Style.Triggers")!.Elements().ToList();
        var chipHover = chipTriggers.FindIndex(t => t.Descendants(p + "Condition").Any(c => (string?)c.Attribute("Property") == "IsMouseOver") || (string?)t.Attribute("Property") == "IsMouseOver");
        var chipChecked = chipTriggers.FindIndex(t => (string?)t.Attribute("Property") == "IsChecked" && (string?)t.Attribute("Value") == "True");
        Debug.Assert(chipHover >= 0 && chipChecked > chipHover, "Chip: the checked trigger comes after the hover trigger");

        var item = doc.Descendants(p + "Style").Single(s => (string?)s.Attribute("TargetType") == "ComboBoxItem");
        var itemTriggers = item.Descendants(p + "ControlTemplate.Triggers").Single().Elements().Select(t => (string?)t.Attribute("Property")).ToList();
        Debug.Assert(itemTriggers.IndexOf("IsSelected") > itemTriggers.IndexOf("IsHighlighted"), "ComboBoxItem: the chosen item's fill comes after the highlight");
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

    /// <summary>r8: a card that waits behind "+N" keeps its time until it is on screen.</summary>
    private static void CardTime()
    {
        static AgentNotice Info(string id) => new(id, "info", "T", "x");
        var stack = new NoticeStack();
        var t0 = new DateTime(2026, 12, 22, 10, 0, 0);
        foreach (var id in new[] { "1", "2", "3", "4", "5" }) stack.Add(Info(id), t0); // one poll: 1 and 2 are behind "+2"
        void Pass(double seconds)
        {
            foreach (var id in stack.Advance(seconds, _ => false)) stack.Remove(id);
        }
        Pass(7); // info cards stay 6 s
        Debug.Assert(stack.Cards.Select(c => c.Notice.id).SequenceEqual(["1", "2"]), "Only the cards on screen ran out; the two waiting are still there");
        Pass(5);
        Debug.Assert(stack.Cards.Count == 2, "...with their full 6 s from now");
        Pass(2);
        Debug.Assert(stack.Cards.Count == 0, "Then they are gone too");

        foreach (var id in new[] { "1", "2", "3", "4" }) stack.Add(Info(id), t0);
        Debug.Assert(stack.Remove("1") && stack.Cards.Count == 3, "One withdrawn while it waits is simply gone");
        Pass(7);
        Debug.Assert(stack.Cards.Count == 0, "...and the rest run as usual");
    }

    private static void PhoneRemaining()
    {
        var limit = new LimitConfig { DailyMinutes = 300, ScheduleStart = new TimeOnly(8, 0), ScheduleEnd = new TimeOnly(19, 19) };
        var evening = new TimeSpan(18, 49, 57);
        Debug.Assert(TitipPC.Service.Chat.SnapshotBuilder.RemainingMinutes(4 * 60 + 26, limit, evening) == 29, "The phone shows the window-limited 29 min, like the widget");
        Debug.Assert(TitipPC.Service.Chat.SnapshotBuilder.RemainingMinutes(4 * 60 + 26, limit, evening) == EffectiveRemaining.Seconds(4 * 60 + 26, 0, limit, evening) / 60, "Same function as the widget");
        Debug.Assert(TitipPC.Service.Chat.SnapshotBuilder.RemainingMinutes(20, limit, new TimeSpan(10, 0, 0)) == 20, "The allowance runs out first: the allowance");
        Debug.Assert(TitipPC.Service.Chat.SnapshotBuilder.RemainingMinutes(120, limit, new TimeSpan(20, 0, 0)) == 0, "Outside the window: 0");
        Debug.Assert(TitipPC.Service.Chat.SnapshotBuilder.RemainingMinutes(120, null, evening) == 120, "No limit: the allowance");
    }

    private static void Sounds()
    {
        PhoneRemaining();
        CardTime();
        const string info = NoticeKinds.Info, warn = NoticeKinds.Warning, sticky = NoticeKinds.Sticky;
        Debug.Assert(NoticeRules.SoundFor(info, isChat: true, quiet: false, soundOn: true) == NoticeSound.Soft, "A chat card plays the soft sound");
        Debug.Assert(NoticeRules.SoundFor(info, true, quiet: true, soundOn: true) == NoticeSound.None, "No chat sound in quiet hours");
        Debug.Assert(NoticeRules.SoundFor(info, true, false, soundOn: false) == NoticeSound.None, "Suara pesan off silences chat cards");
        Debug.Assert(NoticeRules.SoundFor(info, true, true, false) == NoticeSound.None, "Quiet and off: silent");
        Debug.Assert(NoticeRules.SoundFor(info, isChat: false, quiet: false, soundOn: true) == NoticeSound.Soft, "An info card of the system is soft");
        Debug.Assert(NoticeRules.SoundFor(warn, false, false, true) == NoticeSound.Alert, "A time warning plays the exclamation");
        Debug.Assert(NoticeRules.SoundFor(sticky, false, false, true) == NoticeSound.Alert, "A sticky card plays the exclamation");
        Debug.Assert(NoticeRules.SoundFor(warn, false, quiet: true, soundOn: false) == NoticeSound.Alert, "Time warnings always sound: quiet hours and the chat setting do not apply");
        Debug.Assert(NoticeRules.SoundFor(sticky, false, true, false) == NoticeSound.Alert, "Sticky cards always sound");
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

        Debug.Assert(!queued[0].Notice.mute, "Sound is on unless the notice says mute");
        ChatNotices.Handle(JsonSerializer.SerializeToElement(new { msgId = 21L, convId = 5L, from = "Eka", text = "Diam", sid = kid.Sid, mute = true }), out shown);
        Debug.Assert(shown && queued.Count == 2 && queued[1].Notice.mute, "mute from the VPS reaches the card");
        queued.RemoveAt(1);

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
