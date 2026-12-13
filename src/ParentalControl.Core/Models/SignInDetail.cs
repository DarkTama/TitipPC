namespace ParentalControl.Core.Models;

/// <summary>
/// The detail stored with a sign-in event: structured, so the dashboard writes it in its own language.
/// "remaining:1740" is seconds left, the same number as the widget and the sign-in card (<see cref="EffectiveRemaining"/>).
/// Older events carry "Remaining: 4h 26m"; <see cref="Parse"/> reads both.
/// </summary>
public static class SignInDetail
{
    public const string Prefix = "remaining:";

    /// <summary>Empty for a child without a limit.</summary>
    public static string Build(int allowanceMinutes, LimitConfig? limit, TimeSpan now)
    {
        if (limit == null) return "";
        return Prefix + EffectiveRemaining.Seconds(allowanceMinutes, 0, limit, now);
    }

    /// <summary>Seconds left from a stored detail, or null when it is not a remaining-time detail.</summary>
    public static int? Parse(string? details)
    {
        if (string.IsNullOrWhiteSpace(details)) return null;
        var d = details.Trim();
        if (d.StartsWith(Prefix, StringComparison.Ordinal) && int.TryParse(d[Prefix.Length..], out var seconds) && seconds >= 0)
            return seconds;
        var m = System.Text.RegularExpressions.Regex.Match(d, @"^Remaining:\s*(\d+)h\s*(\d+)m$");
        return m.Success ? (int.Parse(m.Groups[1].Value) * 60 + int.Parse(m.Groups[2].Value)) * 60 : null;
    }
}
