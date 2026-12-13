using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;
using System.Windows.Threading;
using ParentalControl.Core.Platform;
using ParentalControl.Shared;

namespace ParentalControl.Agent;

/// <summary>
/// The quiet notice cards in the corner of the screen: they never take focus, are not in Alt-Tab, play a Windows sound when they appear (see NoticeRules.SoundFor), and stay out of the
/// way of the widget. Info hides after 6 s, warning after 10 s (the timer waits while the mouse is over the card), sticky stays until closed.
/// At most three show; older ones count as "+N". Clicking a card runs its action.
/// </summary>
public partial class NoticeCardWindow : Window
{
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int WM_MOUSEACTIVATE = 0x0021;
    private const int MA_NOACTIVATE = 3;

    [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr value);

    private const double Margin = 16;
    private const double Gap = 8;
    private const double TickSeconds = 0.25;

    private sealed class CardView
    {
        public required NoticeCardState State { get; init; }
        public double Remaining { get; set; }
        public bool Hovered { get; set; }
        public bool Fresh { get; set; }
    }

    private readonly NoticeStack _stack = new();
    private readonly Dictionary<string, CardView> _views = [];
    private readonly DispatcherTimer _timer;
    private readonly Action<AgentNotice>? _onAction;
    private readonly Func<Rect?>? _widgetBounds;
    private readonly Func<DateTime> _now;

    /// <param name="onAction">Runs when a card with an action is clicked (the card closes first).</param>
    /// <param name="widgetBounds">Where the widget is (in device-independent pixels), or null when it is not up: the cards keep clear of it.</param>
    public NoticeCardWindow(Action<AgentNotice>? onAction = null, Func<Rect?>? widgetBounds = null, Func<DateTime>? now = null)
    {
        InitializeComponent();
        ThemeManager.Attach(this);
        _onAction = onAction;
        _widgetBounds = widgetBounds;
        _now = now ?? (() => DateTime.UtcNow);

        _timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(TickSeconds) };
        _timer.Tick += (_, _) => Tick();
        SourceInitialized += OnSourceInitialized;
        SizeChanged += (_, _) => Reposition();
        Closed += (_, _) => _timer.Stop();
    }

    /// <summary>The cards on screen, for the checks.</summary>
    public NoticeStack Stack => _stack;

    /// <summary>Adds a card (or folds a chat message into the card of its conversation) and shows the window without taking focus.</summary>
    public void Add(AgentNotice notice)
    {
        var (card, merged) = _stack.Add(notice, _now());
        // One sound per card; a message folded into a card within the merge window is silent. The server already leaves chat cards
        // out in chat quiet hours, so quiet is false here; the rule itself (NoticeRules.SoundFor) still knows it.
        if (!merged) NoticeSounds.Play(NoticeRules.SoundFor(notice.kind, notice.action == "chat", quiet: false, soundOn: !notice.mute));
        var seconds = NoticeKinds.AutoHideSeconds(card.Notice.kind);
        if (!_views.TryGetValue(card.Notice.id, out var view))
            _views[card.Notice.id] = view = new CardView { State = card, Fresh = true };
        view.Remaining = seconds ?? double.PositiveInfinity; // a merge starts the time again
        if (merged) view.Fresh = false;
        Rebuild();
        if (!IsVisible && _showOnAdd) Show();
        _timer.Start();
    }

    private bool _showOnAdd = true;

    /// <summary>For the checks: build the cards without showing a window.</summary>
    public void AddWithoutShowing(AgentNotice notice)
    {
        _showOnAdd = false;
        try { Add(notice); } finally { _showOnAdd = true; }
    }

    public bool HasCards => _stack.Cards.Count > 0;

    private void Tick()
    {
        foreach (var view in _views.Values.ToList())
        {
            if (double.IsPositiveInfinity(view.Remaining) || view.Hovered) continue;
            view.Remaining -= TickSeconds;
            if (view.Remaining <= 0) Dismiss(view.State.Notice.id);
        }
    }

    private void Dismiss(string id)
    {
        _stack.Remove(id);
        _views.Remove(id);
        if (!HasCards)
        {
            _timer.Stop();
            Hide();
            return;
        }
        Rebuild();
    }

    private void Rebuild()
    {
        CardList.Children.Clear();
        if (_stack.Hidden > 0)
        {
            var more = new TextBlock
            {
                Text = L.T("agent.notice.more", _stack.Hidden),
                FontSize = 12,
                HorizontalAlignment = System.Windows.HorizontalAlignment.Right,
                Margin = new Thickness(0, 0, 4, Gap),
            };
            more.SetResourceReference(TextBlock.ForegroundProperty, "--fg");
            CardList.Children.Add(more);
        }
        var visible = _stack.Visible.ToList();
        for (var i = 0; i < visible.Count; i++)
            CardList.Children.Add(BuildCard(visible[i], i == visible.Count - 1 ? 0 : Gap));
        UpdateLayout();
        Reposition();
    }

    private UIElement BuildCard(NoticeCardState state, double bottomGap)
    {
        var n = state.Notice;
        var view = _views[n.id];
        var accent = n.kind switch { NoticeKinds.Sticky => "--danger", NoticeKinds.Warning => "--warning", _ => "--info" };
        var text = n.action == "chat" ? NoticeRules.ChatText(n, state.Count, (count, who) => L.T("agent.notice.merged", count, who)) : n.text;
        var hasAction = n.action != null && _onAction != null;

        var title = new TextBlock { Text = n.title, FontSize = 14, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, TextTrimming = TextTrimming.CharacterEllipsis, MaxHeight = 40 };
        title.SetResourceReference(TextBlock.ForegroundProperty, accent);
        var body = new TextBlock { Text = text, FontSize = 14, TextWrapping = TextWrapping.Wrap, TextTrimming = TextTrimming.CharacterEllipsis, MaxHeight = 60, Margin = new Thickness(0, 2, 0, 0) };
        body.SetResourceReference(TextBlock.ForegroundProperty, "--fg-strong");
        var texts = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(12, 8, 4, 8) };
        if (n.title.Length > 0) texts.Children.Add(title);
        texts.Children.Add(body);

        var close = new System.Windows.Controls.Button { Style = (Style)FindResource("NoticeClose"), VerticalAlignment = VerticalAlignment.Top };
        close.SetResourceReference(System.Windows.Automation.AutomationProperties.NameProperty, "agent.notice.close");
        close.SetResourceReference(ToolTipProperty, "agent.notice.close");
        var cross = new TextBlock { Text = "✕", FontSize = 16, HorizontalAlignment = System.Windows.HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        cross.SetResourceReference(TextBlock.ForegroundProperty, "--fg");
        close.Content = cross;
        close.Click += (_, e) => { e.Handled = true; Dismiss(n.id); };

        var stripe = new Border { Width = 4, CornerRadius = new CornerRadius(12, 0, 0, 12) };
        stripe.SetResourceReference(Border.BackgroundProperty, accent);
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(stripe, 0);
        Grid.SetColumn(texts, 1);
        Grid.SetColumn(close, 2);
        grid.Children.Add(stripe);
        grid.Children.Add(texts);
        grid.Children.Add(close);

        var card = new Border { CornerRadius = new CornerRadius(12), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, bottomGap), Child = grid };
        card.SetResourceReference(Border.BackgroundProperty, "--surface");
        card.SetResourceReference(Border.BorderBrushProperty, "--line-strong");
        System.Windows.Automation.AutomationProperties.SetName(card, (n.title.Length > 0 ? n.title + ". " : "") + text);
        System.Windows.Automation.AutomationProperties.SetLiveSetting(card, System.Windows.Automation.AutomationLiveSetting.Polite);
        if (hasAction) card.Cursor = System.Windows.Input.Cursors.Hand;
        card.MouseEnter += (_, _) => view.Hovered = true;
        card.MouseLeave += (_, _) => view.Hovered = false;
        card.MouseLeftButtonUp += (_, e) =>
        {
            if (e.Handled || !hasAction) return;
            e.Handled = true;
            Dismiss(n.id);
            _onAction!(n);
        };

        if (view.Fresh && Motion.Enabled && IsVisible)
        {
            // The only motion: a short slide up and fade in. With "Animation effects" off, the card is just there.
            card.Opacity = 0;
            var slide = new TranslateTransform(0, 12);
            card.RenderTransform = slide;
            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            card.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
            slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(12, 0, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
        }
        view.Fresh = false;
        return card;
    }

    /// <summary>
    /// Bottom-right of the work area, above the taskbar. Where the widget sits there, the cards go above it; when there is no room above,
    /// beside it on the left. They never cover it.
    /// </summary>
    internal void Reposition()
    {
        if (!IsVisible) return;
        var wa = SystemParameters.WorkArea;
        var widget = _widgetBounds?.Invoke();
        var (left, top) = NoticePlacement.Place(new NoticeBox(wa.Left, wa.Top, wa.Width, wa.Height), ActualWidth > 0 ? ActualWidth : Width, ActualHeight,
            widget is { } w ? new NoticeBox(w.Left, w.Top, w.Width, w.Height) : null, Margin, Gap);
        Left = left;
        Top = top;
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        var style = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
        SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW));
        // A click on a card must not make it the active window either.
        HwndSource.FromHwnd(hwnd)?.AddHook((IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled) =>
        {
            if (msg != WM_MOUSEACTIVATE) return IntPtr.Zero;
            handled = true;
            return new IntPtr(MA_NOACTIVATE);
        });
    }
}
