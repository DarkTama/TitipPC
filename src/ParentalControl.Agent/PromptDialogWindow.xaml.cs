using System.Media;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using ParentalControl.Shared;
using WpfButton = System.Windows.Controls.Button;
using WinFormsScreen = System.Windows.Forms.Screen;

namespace ParentalControl.Agent;

public partial class PromptDialogWindow : Window
{
    private readonly bool _mendesak;
    private readonly int _timeoutSeconds;
    private readonly List<string> _options;
    private readonly Action<string, string?, int> _onCompleted;
    private readonly Action? _onOpenChat;

    private readonly DispatcherTimer? _countdownTimer;
    private readonly DateTime _startTime;
    private int _remainingSeconds;
    private bool _submitted;
    private bool _forceClose;

    /// <param name="level">"important" (Penting: Oke / Buka chat, closes by itself) or "urgent" (Mendesak: stays until answered).</param>
    /// <param name="timeoutSeconds">Penting only; a Mendesak has no timeout.</param>
    /// <param name="chatAvailable">Whether "Buka chat" can do anything (chat on and the VPS reachable).</param>
    /// <param name="onCompleted">(response, reason, seconds): YES for Oke, ANSWER (reason = the answer) for a Mendesak, TIMEOUT.</param>
    public PromptDialogWindow(
        int promptId,
        string message,
        string level,
        int timeoutSeconds,
        List<string>? options,
        bool chatAvailable,
        Action<string, string?, int> onCompleted,
        Action? onOpenChat = null)
    {
        InitializeComponent();
        ThemeManager.Attach(this);

        PromptId = promptId;
        _mendesak = string.Equals(level, "urgent", StringComparison.OrdinalIgnoreCase);
        _timeoutSeconds = timeoutSeconds > 0 ? timeoutSeconds : 60;
        _options = options ?? new List<string>();
        _onCompleted = onCompleted;
        _onOpenChat = onOpenChat;
        _startTime = DateTime.UtcNow;

        MessageText.Text = message;
        TitleText.Text = L.T(_mendesak ? "agent.prompt.urgent" : "agent.prompt.title");

        if (_mendesak)
        {
            // Colours come from the theme tokens, so they follow the theme switch.
            OuterBorder.SetResourceReference(Border.BorderBrushProperty, "--danger");
            TitleText.SetResourceReference(TextBlock.ForegroundProperty, "--danger");
            AutoClosePanel.Visibility = Visibility.Collapsed;
            ImportantPanel.Visibility = Visibility.Collapsed;
            UrgentPanel.Visibility = Visibility.Visible;
            OptionsBlock.Visibility = _options.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            PopulateOptions();
            Deactivated += (_, _) => { if (!_submitted) Topmost = true; };
        }
        else
        {
            if (!chatAvailable || _onOpenChat == null)
            {
                OpenChatButton.Visibility = Visibility.Collapsed;
                GapColumn.Width = new GridLength(0);
                ChatColumn.Width = new GridLength(0);
            }
            _remainingSeconds = _timeoutSeconds;
            ShowRemaining();
            _countdownTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
            _countdownTimer.Tick += CountdownTimer_Tick;
            _countdownTimer.Start();
        }
    }

    public int PromptId { get; }

    /// <summary>True while a Mendesak is up: the agent must not replace it with another popup.</summary>
    public bool IsOpenMendesak => _mendesak && !_submitted;

    /// <summary>Closes without an answer (the agent is going away, or a newer Penting replaces this one).</summary>
    public void ForceClose()
    {
        _forceClose = true;
        _countdownTimer?.Stop();
        Close();
    }

    // A Mendesak cannot be dismissed with Alt+F4 or the taskbar: it closes when it was answered.
    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        if (!_submitted && !_forceClose) e.Cancel = true;
        base.OnClosing(e);
    }

    /// <summary>The first few answers are shown; "Lainnya (n)" adds the rest, so a long list does not push the free answer out of reach.</summary>
    private const int FirstOptions = 4;

    private void PopulateOptions()
    {
        OptionsPanel.Children.Clear();
        AddOptions(_options.Take(FirstOptions));
        var rest = _options.Skip(FirstOptions).ToList();
        if (rest.Count == 0) return;
        var more = new WpfButton
        {
            Content = L.T("agent.prompt.more_options", rest.Count),
            Style = (Style)FindResource("Btn.Ghost"),
            Margin = new Thickness(0, 0, 8, 8)
        };
        more.Click += (_, _) =>
        {
            OptionsPanel.Children.Remove(more);
            AddOptions(rest);
        };
        OptionsPanel.Children.Add(more);
    }

    private void AddOptions(IEnumerable<string> options)
    {
        foreach (var opt in options)
        {
            var btn = new WpfButton { Content = opt, Style = (Style)FindResource("AnswerChip") };
            btn.Click += (_, _) => SubmitResponse("ANSWER", opt);
            OptionsPanel.Children.Add(btn);
        }
    }

    private void Window_Loaded(object sender, RoutedEventArgs e)
    {
        CenterOnScreen(this, -1); // the monitor where the child is working

        if (_mendesak)
        {
            try { SystemSounds.Exclamation.Play(); } catch { }
        }

        Activate();
        Focus();
        if (_mendesak && _options.Count == 0) AnswerBox.Focus();
    }

    /// <summary>Centres a dialog on one monitor; a negative index means the one under the mouse.</summary>
    internal static void CenterOnScreen(Window window, int targetDisplay)
    {
        try
        {
            var screens = WinFormsScreen.AllScreens;
            WinFormsScreen targetScreen;

            if (targetDisplay < 0)
            {
                // Auto: monitor under current cursor / foreground
                var cursorPoint = System.Windows.Forms.Cursor.Position;
                targetScreen = WinFormsScreen.FromPoint(cursorPoint) ?? WinFormsScreen.PrimaryScreen ?? screens[0];
            }
            else
            {
                var clampedIdx = Math.Clamp(targetDisplay, 0, screens.Length - 1);
                targetScreen = screens[clampedIdx];
            }

            var source = PresentationSource.FromVisual(window);
            double dpiX = source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
            double dpiY = source?.CompositionTarget?.TransformToDevice.M22 ?? 1.0;

            var wa = targetScreen.WorkingArea;
            var targetWidth = window.ActualWidth > 0 ? window.ActualWidth : window.Width;
            var targetHeight = window.ActualHeight > 0 ? window.ActualHeight : 260;

            window.Left = (wa.Left / dpiX) + Math.Max(0, ((wa.Width / dpiX) - targetWidth) / 2);
            window.Top = (wa.Top / dpiY) + Math.Max(0, ((wa.Height / dpiY) - targetHeight) / 2);
        }
        catch
        {
            // Default center if screen math fails
            window.WindowStartupLocation = WindowStartupLocation.CenterScreen;
        }
    }

    private void CountdownTimer_Tick(object? sender, EventArgs e)
    {
        _remainingSeconds--;
        if (_remainingSeconds <= 0)
        {
            _countdownTimer?.Stop();
            SubmitResponse("TIMEOUT", null);
            return;
        }

        ShowRemaining();
    }

    private void ShowRemaining()
    {
        AutoCloseText.Text = L.T("agent.prompt.auto_close", _remainingSeconds);
        AutoCloseScale.ScaleX = Math.Clamp(_remainingSeconds / (double)_timeoutSeconds, 0, 1);
    }

    private void OkButton_Click(object sender, RoutedEventArgs e) => SubmitResponse("YES", null);

    private void OpenChatButton_Click(object sender, RoutedEventArgs e)
    {
        try { _onOpenChat?.Invoke(); } catch { }
        SubmitResponse("YES", null);
    }

    private void AnswerBox_TextChanged(object sender, System.Windows.Controls.TextChangedEventArgs e) =>
        SendAnswerButton.IsEnabled = !string.IsNullOrWhiteSpace(AnswerBox.Text);

    private void AnswerBox_KeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == System.Windows.Input.Key.Enter && SendAnswerButton.IsEnabled)
        {
            e.Handled = true;
            SendAnswerButton_Click(sender, e);
        }
    }

    private void SendAnswerButton_Click(object sender, RoutedEventArgs e)
    {
        var text = AnswerBox.Text.Trim();
        if (text.Length > 0) SubmitResponse("ANSWER", text);
    }

    private void SubmitResponse(string response, string? reason)
    {
        if (_submitted) return;
        _submitted = true;

        _countdownTimer?.Stop();
        var elapsed = Math.Max(1, (int)(DateTime.UtcNow - _startTime).TotalSeconds);

        try
        {
            _onCompleted?.Invoke(response, reason, elapsed);
        }
        finally
        {
            Close();
        }
    }
}
