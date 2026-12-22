// Usage: dotnet run --project tests/TitipPC.UiSmoke -c Debug -- <empty output folder>
// Writes <case>-<theme>-<lang>.png for every case; any exception gives exit code 1.
// Never name a TitipPC.Shared type here: Admin and Agent both define them.
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using TitipPC.UiSmoke;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 1)
        {
            Console.Error.WriteLine("Usage: TitipPC.UiSmoke <output folder>");
            return 1;
        }

        TitipPC.Agent.NoticeSounds.Enabled = false; // a smoke run is silent
        var output = Directory.CreateDirectory(args[0]).FullName;
        var dataDir = TestTemp.NewDir("uismoke");
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", dataDir);
        TestTemp.BeforeDelete = Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools;
        var current = "startup";
        try
        {
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            var count = 0;
            foreach (var theme in new[] { "dark", "light" })
            foreach (var lang in new[] { "id", "en" })
            {
                app.Resources.MergedDictionaries.Clear();
                foreach (var name in new[] { theme == "dark" ? "Tokens.Dark" : "Tokens.Light", "Controls" })
                    app.Resources.MergedDictionaries.Add(new ResourceDictionary
                    {
                        Source = new Uri($"/TitipPC.Admin;component/Shared/{name}.xaml", UriKind.Relative)
                    });
                // The strings go in the way the real apps do it (L.Load puts the admin's name in place of {admin}).
                // L exists in both assemblies, so it is called through reflection from the Agent's copy.
                Lang = lang;
                LoadStrings(app, lang);
                CheckTokens(theme);
                if (lang == "id") count += TrayPngs(output, theme);

                foreach (var (name, build) in ControlCases.All().Concat(AdminCases.All()).Concat(AdminCases.VpsCards()).Concat(WidgetCases.All()).Concat(DialogCases.All()))
                {
                    current = $"{name}-{theme}-{lang}";
                    Render(build(), Path.Combine(output, current + ".png"));
                    count++;
                }
            }
            Console.WriteLine($"Rendered {count} PNG files to {output} (placeholders, text size, touch targets and contrast checked)");
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"UI smoke failed at {current}: {ex}");
            return 1;
        }
        finally
        {
            TestTemp.Delete(dataDir);
        }
    }

    /// <summary>The tray icons at the sizes Windows uses, pixel for pixel (tray-*) and enlarged to look at (tray-zoom-*).</summary>
    private static int TrayPngs(string output, string theme)
    {
        var count = 0;
        var zoom = new System.Drawing.Bitmap(6 * 136, 136);
        using var g = System.Drawing.Graphics.FromImage(zoom);
        g.Clear(theme == "dark" ? System.Drawing.Color.FromArgb(32, 32, 32) : System.Drawing.Color.FromArgb(243, 243, 243));
        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
        g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
        foreach (var size in new[] { 16, 20, 32 })
        foreach (var unread in new[] { false, true })
        {
            using var icon = unread ? TitipPC.Agent.TrayIcons.Unread(size) : TitipPC.Agent.TrayIcons.Normal(size);
            Require(icon.Width == size, $"tray icon at {size} px is {icon.Width} px");
            using var bitmap = icon.ToBitmap();
            bitmap.Save(Path.Combine(output, $"tray-{(unread ? "unread" : "normal")}-{size}-{theme}.png"));
            g.DrawImage(bitmap, count * 136 + 4, 4, 128, 128);
            count++;
        }
        zoom.Save(Path.Combine(output, $"tray-zoom-{theme}.png"));
        zoom.Dispose();
        return count + 1;
    }

    /// <summary>The admin name the PNGs show, so a leftover "{admin}" would be visible as such.</summary>
    internal const string SmokeAdminName = "Bunda Sari";

    /// <summary>The language of the pass being rendered (id or en), for cases whose text comes from the Service.</summary>
    internal static string Lang { get; private set; } = "id";

    private static void LoadStrings(Application app, string lang)
    {
        var l = Type.GetType("TitipPC.Shared.L, TitipPC.Agent", throwOnError: true)!;
        l.GetMethod("Load")!.Invoke(null, [app, lang, SmokeAdminName]);
    }

    /// <summary>Contrast the screens depend on: control borders 3:1 on every surface, a disabled button's text and outline.</summary>
    private static void CheckTokens(string theme)
    {
        Color Of(string key) => ((SolidColorBrush)Application.Current.FindResource(key)).Color;
        foreach (var behind in new[] { "--surface", "--bg", "--raised" })
            Require(Contrast(Of("--line-strong"), Of(behind)) >= 3, $"{theme}: --line-strong on {behind} is {Contrast(Of("--line-strong"), Of(behind)):0.00}:1, needs 3:1");
        // A disabled button: --fg-muted text on --raised, outlined with --line-strong (a button's outline needs 3:1 against the page behind it).
        Require(Contrast(Of("--fg-muted"), Of("--raised")) >= 3, $"{theme}: disabled button text is {Contrast(Of("--fg-muted"), Of("--raised")):0.00}:1, needs 3:1");
        Require(Contrast(Of("--line-strong"), Of("--surface")) >= 3, $"{theme}: disabled button outline");
    }

    private static double Luminance(Color c)
    {
        static double Lin(byte v) { var x = v / 255.0; return x <= 0.03928 ? x / 12.92 : Math.Pow((x + 0.055) / 1.055, 2.4); }
        return 0.2126 * Lin(c.R) + 0.7152 * Lin(c.G) + 0.0722 * Lin(c.B);
    }

    private static double Contrast(Color a, Color b)
    {
        var (x, y) = (Luminance(a), Luminance(b));
        return (Math.Max(x, y) + 0.05) / (Math.Min(x, y) + 0.05);
    }

    private static void Require(bool ok, string what)
    {
        if (!ok) throw new InvalidOperationException(what);
    }

    /// <summary>
    /// What the PNG shows, checked in code: no "{admin}" / "{0}" left in any visible text, no visible text under 12 px,
    /// no visible button, chip or checkbox smaller than 44 px in either direction.
    /// </summary>
    private static void CheckVisuals(DependencyObject root, string caseName)
    {
        void Walk(DependencyObject node)
        {
            if (node is UIElement ui && ui.Visibility != Visibility.Visible) return; // hidden subtrees are not on the PNG
            switch (node)
            {
                case System.Windows.Controls.TextBlock { Text.Length: > 0 } tb:
                    Require(!System.Text.RegularExpressions.Regex.IsMatch(tb.Text, @"\{[A-Za-z0-9_.]*\}"), $"{caseName}: placeholder left in text \"{tb.Text}\"");
                    Require(tb.FontSize >= 12, $"{caseName}: {tb.FontSize} px text \"{tb.Text}\"");
                    break;
                case System.Windows.Controls.Primitives.ButtonBase and not System.Windows.Controls.Primitives.RepeatButton and FrameworkElement { ActualWidth: > 0 } button
                    when button.Parent is not System.Windows.Controls.ComboBox && button.TemplatedParent is not System.Windows.Controls.ComboBox:
                    Require(button.ActualHeight >= 43.5 && button.ActualWidth >= 43.5, $"{caseName}: control {button.Name} {button.GetType().Name} is {button.ActualWidth:0}x{button.ActualHeight:0}, needs 44x44");
                    break;
            }
            foreach (var child in LogicalTreeHelper.GetChildren(node).OfType<DependencyObject>()) Walk(child);
            if (node is Visual or System.Windows.Media.Media3D.Visual3D)
                for (var i = 0; i < VisualTreeHelper.GetChildrenCount(node); i++)
                {
                    var child = VisualTreeHelper.GetChild(node, i);
                    if (!ReferenceEquals(LogicalTreeHelper.GetParent(child), node)) Walk(child);
                }
        }
        Walk(root);
    }

    /// <summary>A Window is never shown: its Content is laid out at the window's size. Other elements use their own size, else 960 wide.</summary>
    private static void Render(FrameworkElement element, string path)
    {
        var window = element as Window;
        var content = window == null ? element : (FrameworkElement)window.Content;

        var width = double.IsNaN(element.Width) ? 960 : element.Width;
        var height = element.Height;
        if (window != null)
        {
            if (window.SizeToContent is SizeToContent.Height or SizeToContent.WidthAndHeight) height = double.NaN;
            if (window.WindowStyle != WindowStyle.None)
            {
                // Take off the frame and title bar, so clipping shows up here too.
                width -= 16;
                if (!double.IsNaN(height)) height -= SystemParameters.WindowCaptionHeight + 16;
            }
        }

        // Two passes with a dispatcher drain in between, so bindings and templates settle.
        for (var pass = 0; pass < 2; pass++)
        {
            content.InvalidateMeasure();
            content.Measure(new Size(width, double.IsNaN(height) ? double.PositiveInfinity : height));
            content.Arrange(new Rect(0, 0, width, double.IsNaN(height) ? content.DesiredSize.Height : height));
            content.UpdateLayout();
            content.Dispatcher.Invoke(() => { }, DispatcherPriority.ContextIdle);
        }

        CheckVisuals(content, Path.GetFileNameWithoutExtension(path));

        var size = new Size(width, double.IsNaN(height) ? content.DesiredSize.Height : height);
        var bitmap = new RenderTargetBitmap((int)Math.Ceiling(size.Width), (int)Math.Ceiling(size.Height), 96, 96, PixelFormats.Pbgra32);

        // Transparent windows (widget, prompt) get the theme background behind them.
        var background = window?.Background is SolidColorBrush { Color.A: > 0 } own
            ? own
            : (Brush)Application.Current.FindResource("--bg");
        var backdrop = new DrawingVisual();
        using (var context = backdrop.RenderOpen())
            context.DrawRectangle(background, null, new Rect(size));
        bitmap.Render(backdrop);
        bitmap.Render(content);

        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var file = File.Create(path);
        encoder.Save(file);
    }
}
