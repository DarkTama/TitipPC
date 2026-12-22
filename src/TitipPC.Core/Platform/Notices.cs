using System.Text.RegularExpressions;
using System.Collections.Concurrent;

namespace TitipPC.Core.Platform;

/// <summary>One quiet card for the corner of a child's screen. Names are the wire names of the agent status.</summary>
/// <param name="kind">info (6 s), warning (10 s) or sticky (until closed).</param>
/// <param name="action">"chat" opens the family chat (at convId when it has one); null does nothing.</param>
/// <param name="mute">The person switched "Suara pesan" off: a chat card then stays silent.</param>
public sealed record AgentNotice(
    string id,
    string kind,
    string title,
    string text,
    string? action = null,
    long convId = 0,
    long msgId = 0,
    string? sender = null,
    bool mute = false);

public static class NoticeKinds
{
    public const string Info = "info";
    public const string Warning = "warning";
    public const string Sticky = "sticky";

    /// <summary>Seconds until a card hides by itself; null = stays until closed.</summary>
    public static int? AutoHideSeconds(string kind) => kind switch
    {
        Info => 6,
        Warning => 10,
        _ => null,
    };
}

/// <summary>Which Agents are alive: the Agent says so with every status poll (every 5 s).</summary>
public static class AgentPresence
{
    /// <summary>A poll counts for this long (two missed polls and a bit).</summary>
    public static readonly TimeSpan Fresh = TimeSpan.FromSeconds(15);
    public static Func<DateTime> Now = () => DateTime.UtcNow;
    private static readonly ConcurrentDictionary<int, DateTime> Seen = new();

    public static void Record(int sessionId) { if (sessionId > 0) Seen[sessionId] = Now(); }
    public static bool IsUp(int sessionId) => Seen.TryGetValue(sessionId, out var at) && Now() - at < Fresh;
    public static void Reset() => Seen.Clear();
}

/// <summary>Notices waiting for the Agent of a session; the Agent takes them with its next status poll.</summary>
public static class AgentNoticeQueue
{
    private const int MaxPerSession = 20;
    /// <summary>A notice nobody took within this time is dropped (the Agent was gone).</summary>
    public static readonly TimeSpan Stale = TimeSpan.FromSeconds(90);
    public static Func<DateTime> Now = () => DateTime.UtcNow;

    private sealed class Entry(AgentNotice notice, DateTime at)
    {
        public AgentNotice Notice { get; } = notice;
        public DateTime At { get; } = at;
        public ManualResetEventSlim Taken { get; } = new(false);
    }

    private static readonly object Gate = new();
    private static readonly Dictionary<int, List<Entry>> Queues = new();

    public static void Enqueue(int sessionId, AgentNotice notice)
    {
        lock (Gate)
        {
            if (!Queues.TryGetValue(sessionId, out var list)) Queues[sessionId] = list = [];
            list.Add(new Entry(notice, Now()));
            while (list.Count > MaxPerSession) list.RemoveAt(0);
        }
    }

    /// <summary>The agent's poll: hands over everything that is waiting and wakes whoever waits for it.</summary>
    public static List<AgentNotice> Drain(int sessionId)
    {
        List<Entry> taken;
        lock (Gate)
        {
            if (!Queues.Remove(sessionId, out taken!)) return [];
        }
        var now = Now();
        var result = new List<AgentNotice>();
        foreach (var e in taken)
        {
            if (now - e.At < Stale) result.Add(e.Notice);
            e.Taken.Set();
        }
        return result;
    }

    /// <summary>Blocks until the agent took the notice. False on timeout; the notice is then withdrawn, so it never shows late.</summary>
    public static bool WaitTaken(int sessionId, string id, TimeSpan timeout)
    {
        Entry? entry;
        lock (Gate)
            entry = Queues.TryGetValue(sessionId, out var list) ? list.FirstOrDefault(e => e.Notice.id == id) : null;
        if (entry == null) return true; // already taken
        if (entry.Taken.Wait(timeout)) return true;
        lock (Gate)
            if (Queues.TryGetValue(sessionId, out var list) && list.Remove(entry)) return false;
        return true; // taken in the last moment
    }

    public static void Reset() { lock (Gate) Queues.Clear(); }
}

/// <summary>
/// The one entry point for every popup the Service shows a child. It is always a quiet card (no focus, nothing on top of the work; it plays only a Windows sound, see NoticeRules.SoundFor, and nothing on top of
/// the work). When the Agent is not up yet the notice is queued and the Agent is started in that session: the card shows when the
/// Agent first polls (a notice nobody takes within <see cref="AgentNoticeQueue.Stale"/> is dropped).
/// The Windows message box is the last resort for one case only: a notice the caller waits for (a logoff or lock follows) that the
/// Agent did not take within <see cref="PickupLimit"/>.
/// </summary>
public static class NoticeRouter
{
    /// <summary>How long a "wait" notice may wait for the Agent (to start and poll) before the message box is used instead.</summary>
    public static TimeSpan PickupLimit = TimeSpan.FromSeconds(10);
    /// <summary>The card of a "wait" notice stays up this long before the caller goes on (a logoff, a lock).</summary>
    public static int MinHoldSeconds = 4;

    // Seams for the checks.
    public static Func<int, bool> AgentUp = AgentPresence.IsUp;
    public static Action<int, AgentNotice> Enqueue = AgentNoticeQueue.Enqueue;
    /// <summary>Starts the Agent in the session unless it already runs (the Service sets this to SessionTracker.EnsureAgentRunning).</summary>
    public static Action<int> StartAgent = _ => { };
    public static Func<int, string, TimeSpan, bool> WaitTaken = AgentNoticeQueue.WaitTaken;
    public static Action<TimeSpan> Hold = Thread.Sleep;
    public static Func<int, string, string, bool, int, bool, bool> Native = NotificationManager.SendNative;

    /// <summary>
    /// Shows <paramref name="message"/> to the child of the session. <paramref name="wait"/> means the caller logs off or locks right after,
    /// so the card is sticky and the call returns only once the card has been up for a while (or the message box was used).
    /// </summary>
    public static bool Send(int sessionId, string title, string message, bool isWarning = false, int timeoutSeconds = 20, bool wait = false, bool sticky = false)
    {
        try
        {
            var id = Guid.NewGuid().ToString("N");
            var kind = wait || sticky ? NoticeKinds.Sticky : isWarning ? NoticeKinds.Warning : NoticeKinds.Info;
            Enqueue(sessionId, new AgentNotice(id, kind, title ?? "", message ?? ""));
            if (!AgentUp(sessionId)) StartAgent(sessionId);
            if (!wait) return true;
            if (WaitTaken(sessionId, id, PickupLimit))
            {
                Hold(TimeSpan.FromSeconds(Math.Max(MinHoldSeconds, timeoutSeconds)));
                return true;
            }
            // The Agent did not come for it in time (the notice is withdrawn): the message box is the sure way to be seen before the logoff.
        }
        catch when (wait) { /* fall through to the message box */ }
        catch { return false; }
        // The only call of the message box in the Service (a check fails on any other).
        return Native(sessionId, title ?? "", message ?? "", isWarning, timeoutSeconds, wait);
    }
}

/// <summary>The sound of a card: none, the soft notification sound, or the exclamation.</summary>
public enum NoticeSound { None, Soft, Alert }

/// <summary>What the Agent does with the cards, as plain functions so they can be checked without a screen.</summary>
public static class NoticeRules
{
    public const int MaxVisible = 3;
    public static readonly TimeSpan MergeWindow = TimeSpan.FromSeconds(10);

    /// <summary>True when the chat of this user is the window in front: then a chat notice would only repeat what is on screen.</summary>
    /// <param name="appNames">Names that mark the chat anywhere in the title.</param>
    /// <param name="exactNames">
    /// Names that mark it only as the whole title of the window, apart from the unread count and the browser's own suffix:
    /// "TitipPC" is also in the title of the dashboard and of pages about the product, which are not the chat.
    /// </param>
    public static bool ChatInForeground(string? processName, string? windowTitle, IEnumerable<string> appNames, IEnumerable<string>? exactNames = null)
    {
        if (string.IsNullOrWhiteSpace(processName) || string.IsNullOrWhiteSpace(windowTitle)) return false;
        var p = processName.Trim();
        if (p.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) p = p[..^4];
        if (!(p.Equals("msedge", StringComparison.OrdinalIgnoreCase) || p.Equals("chrome", StringComparison.OrdinalIgnoreCase)
              || p.Equals("firefox", StringComparison.OrdinalIgnoreCase))) return false;
        if (appNames.Any(n => !string.IsNullOrWhiteSpace(n) && windowTitle.Contains(n.Trim(), StringComparison.OrdinalIgnoreCase))) return true;
        return (exactNames ?? []).Any(n => !string.IsNullOrWhiteSpace(n) && WholeTitle(n.Trim(), windowTitle));
    }

    /// <summary>
    /// "TitipPC", "(3) TitipPC", "TitipPC - (3) TitipPC" (an installed app: its name, then the page title), each with or
    /// without what Edge, Chrome or Firefox add behind it ("and 2 more pages - Personal - Microsoft Edge").
    /// </summary>
    private static bool WholeTitle(string name, string windowTitle)
    {
        var page = $@"(\(\d+\+?\) )?{Regex.Escape(name)}";
        // Edge writes a zero-width space between "Microsoft" and "Edge".
        const string browser = @"( and \d+ more pages?)?(( - [^-]+)? - Microsoft Edge| - Google Chrome| [-—] Mozilla Firefox)";
        return Regex.IsMatch(windowTitle.Replace("\u200B", "").Trim(), $"^{page}( - {page})?({browser})?$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }

    /// <summary>
    /// Which Windows sound a new card plays. Every card sounds: a soft one for chat and info cards, the exclamation for warnings and
    /// sticky cards. A chat card is silent in chat quiet hours or when "Suara pesan" is off; a time warning (not chat) always sounds.
    /// </summary>
    public static NoticeSound SoundFor(string kind, bool isChat, bool quiet, bool soundOn)
    {
        if (isChat && (quiet || !soundOn)) return NoticeSound.None;
        return kind is NoticeKinds.Warning or NoticeKinds.Sticky ? NoticeSound.Alert : NoticeSound.Soft;
    }

    /// <summary>The one line shown for a conversation: the message itself, or "3 pesan baru dari DarkTama" after a merge.</summary>
    public static string ChatText(AgentNotice n, int count, Func<int, string, string> mergedFormat) =>
        count > 1 ? mergedFormat(count, n.sender ?? n.title) : n.text;
}

/// <summary>A card on screen: the newest notice and how many messages it stands for.</summary>
public sealed class NoticeCardState(AgentNotice notice, DateTime at)
{
    public AgentNotice Notice { get; set; } = notice;
    public int Count { get; set; } = 1;
    public DateTime LastAt { get; set; } = at;
    /// <summary>Seconds the card may still be on screen; infinity for a card that stays until closed.</summary>
    public double Remaining { get; set; } = NoticeKinds.AutoHideSeconds(notice.kind) ?? double.PositiveInfinity;
}

/// <summary>
/// The cards on the screen: at most <see cref="NoticeRules.MaxVisible"/> show, older ones count as "+N". Chat messages of the same
/// conversation that arrive within 10 s of the card's last one fold into that card.
/// </summary>
public sealed class NoticeStack
{
    private readonly List<NoticeCardState> _cards = [];

    /// <summary>Oldest first.</summary>
    public IReadOnlyList<NoticeCardState> Cards => _cards;
    public IEnumerable<NoticeCardState> Visible => _cards.Skip(Math.Max(0, _cards.Count - NoticeRules.MaxVisible));
    public int Hidden => Math.Max(0, _cards.Count - NoticeRules.MaxVisible);

    /// <summary>Adds a notice. Returns the card it landed on and whether that card is a merge of an earlier one.</summary>
    public (NoticeCardState Card, bool Merged) Add(AgentNotice notice, DateTime now)
    {
        if (notice.convId > 0 && notice.action == "chat")
        {
            var same = _cards.LastOrDefault(c => c.Notice.convId == notice.convId && c.Notice.action == "chat" && now - c.LastAt <= NoticeRules.MergeWindow);
            if (same != null)
            {
                same.Count++;
                same.Notice = notice with { id = same.Notice.id };
                same.LastAt = now;
                same.Remaining = NoticeKinds.AutoHideSeconds(same.Notice.kind) ?? double.PositiveInfinity; // a merge starts the time again
                return (same, true);
            }
        }
        var card = new NoticeCardState(notice, now);
        _cards.Add(card);
        return (card, false);
    }

    public bool Remove(string id) => _cards.RemoveAll(c => c.Notice.id == id) > 0;

    /// <summary>Lets <paramref name="seconds"/> pass. Returns the ids of the cards whose time ran out; the caller removes them.</summary>
    /// Only the cards on screen lose time: one that waits behind "+N" keeps it until it shows.
    /// <param name="held">A card whose time stands still for now (the mouse is over it).</param>
    public List<string> Advance(double seconds, Func<NoticeCardState, bool> held)
    {
        var over = new List<string>();
        foreach (var card in Visible)
        {
            if (double.IsPositiveInfinity(card.Remaining) || held(card)) continue;
            card.Remaining -= seconds;
            if (card.Remaining <= 0) over.Add(card.Notice.id);
        }
        return over;
    }
}

/// <summary>A rectangle in device-independent pixels.</summary>
public readonly record struct NoticeBox(double Left, double Top, double Width, double Height)
{
    public double Right => Left + Width;
    public double Bottom => Top + Height;
    public bool Intersects(NoticeBox o) => Left < o.Right && o.Left < Right && Top < o.Bottom && o.Top < Bottom;
}

/// <summary>Where the card stack goes. Pure, so it can be checked without a screen.</summary>
public static class NoticePlacement
{
    /// <summary>
    /// Bottom-right of the work area, above the taskbar. Where the widget sits there, the cards go above it; when there is no room above,
    /// beside it on the left. They never cover it.
    /// </summary>
    public static (double Left, double Top) Place(NoticeBox workArea, double width, double height, NoticeBox? widget, double margin, double gap)
    {
        var left = workArea.Right - width - margin;
        var top = workArea.Bottom - height - margin;
        if (widget is { Width: > 0, Height: > 0 } w && new NoticeBox(left, top, width, height).Intersects(w))
        {
            var above = w.Top - gap - height;
            if (above >= workArea.Top) top = above;
            else left = Math.Max(workArea.Left, w.Left - gap - width);
        }
        return (left, top);
    }
}
