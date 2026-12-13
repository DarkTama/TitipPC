using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Threading;

namespace ParentalControl.Shared;

/// <summary>
/// Clears hover that WPF leaves stuck. <c>IsMouseOver</c> is only recalculated when the mouse moves, so when the content under a still mouse
/// changes (another tab is chosen, the window comes back after Alt-Tab, the mouse left through another window) the old element keeps its hover look.
/// <c>Mouse.Synchronize()</c>, run at Input priority after the change, makes WPF hit-test again. One place for every window of the Admin and the Agent;
/// registered once from <see cref="ThemeManager.Init"/>.
/// </summary>
public static class HoverSync
{
    private static bool _registered;
    private static readonly ConditionalWeakTable<Window, Window> Hooked = new();
    private static readonly ConditionalWeakTable<Dispatcher, object> Pending = new();

    public static void Register()
    {
        if (_registered) return;
        _registered = true;
        // A tab was chosen.
        EventManager.RegisterClassHandler(typeof(System.Windows.Controls.TabControl), Selector.SelectionChangedEvent,
            new SelectionChangedEventHandler((s, e) => { if (ReferenceEquals(e.OriginalSource, s)) Request(); }));
        // The mouse leaves a window (also through another window that sits on top).
        EventManager.RegisterClassHandler(typeof(Window), UIElement.MouseLeaveEvent, new System.Windows.Input.MouseEventHandler((_, _) => Request()));
        // A window is activated (Alt-Tab back, click on its title bar, a dialog closes).
        EventManager.RegisterClassHandler(typeof(Window), FrameworkElement.LoadedEvent, new RoutedEventHandler((s, _) =>
        {
            if (s is Window w && !Hooked.TryGetValue(w, out var _h))
            {
                Hooked.Add(w, w);
                w.Activated += (_, _) => Request();
            }
        }));
    }

    /// <summary>Hit-tests again once the pending input is done.</summary>
    private static void Request()
    {
        var dispatcher = Dispatcher.CurrentDispatcher;
        if (Pending.TryGetValue(dispatcher, out _)) return;
        Pending.Add(dispatcher, dispatcher);
        dispatcher.BeginInvoke(DispatcherPriority.Input, () =>
        {
            Pending.Remove(dispatcher);
            try { Mouse.Synchronize(); } catch { /* no input yet (window closing): nothing to clear */ }
        });
    }
}
