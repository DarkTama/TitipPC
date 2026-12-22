using System.Drawing;

namespace TitipPC.Agent;

/// <summary>The two tray icons: the TitipPC app icon, and the same with a red dot while chat messages wait.</summary>
public static class TrayIcons
{
    /// <summary>The frame of titippc.ico for this display scale; a size it does not carry (20 px at 125 %) is scaled down from 32.</summary>
    public static Icon Normal(int size = 0)
    {
        if (size <= 0) size = System.Windows.Forms.SystemInformation.SmallIconSize.Width;
        var frame = Frame(size);
        if (frame.Width == size) return frame;
        frame.Dispose();
        using var large = Frame(32);
        using var source = large.ToBitmap();
        using var bmp = new Bitmap(size, size);
        using (var g = Graphics.FromImage(bmp))
        {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.DrawImage(source, new Rectangle(0, 0, size, size));
        }
        return ToIcon(bmp);
    }

    private static Icon Frame(int size)
    {
        using var stream = typeof(TrayIcons).Assembly.GetManifestResourceStream("tray.ico")!;
        return new Icon(stream, size, size);
    }

    private static Icon ToIcon(Bitmap bmp)
    {
        var handle = bmp.GetHicon();
        try
        {
            using var temp = Icon.FromHandle(handle);
            return (Icon)temp.Clone();
        }
        finally
        {
            DestroyIcon(handle);
        }
    }

    public static Icon Unread(int size = 0)
    {
        if (size <= 0) size = System.Windows.Forms.SystemInformation.SmallIconSize.Width;
        using var normal = Normal(size);
        using var bmp = normal.ToBitmap();
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            // Red with a light ring, top right: a gold dot would sink into the gold mark.
            using var ring = new SolidBrush(ThemeColor("--on-danger", 0xE3EAEC));
            using var dot = new SolidBrush(ThemeColor("--danger-solid", 0x3D3DB8));
            var outer = bmp.Width * 0.56f;
            var edge = Math.Max(1f, bmp.Width / 16f);
            g.FillEllipse(ring, bmp.Width - outer, 0, outer, outer);
            g.FillEllipse(dot, bmp.Width - outer + edge, edge, outer - 2 * edge, outer - 2 * edge);
        }
        return ToIcon(bmp);
    }

    private static Color ThemeColor(string key, int fallbackBgr) =>
        System.Windows.Application.Current?.TryFindResource(key) is System.Windows.Media.SolidColorBrush { Color: var c }
            ? ColorTranslator.FromWin32((c.B << 16) | (c.G << 8) | c.R)
            : ColorTranslator.FromWin32(fallbackBgr);

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);
}
