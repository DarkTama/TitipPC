using System.Globalization;

namespace ParentalControl.Core.Models;

/// <summary>The optional from/to dates of the schedule endpoint: both or neither, yyyy-MM-dd, at most 42 days (six calendar weeks).</summary>
public static class DateRangeQuery
{
    public const int MaxDays = 42;

    /// <summary>Returns null and no range when neither is given; an error text when the pair is not usable.</summary>
    public static string? TryParse(string? from, string? to, out (DateOnly From, DateOnly To)? range)
    {
        range = null;
        var hasFrom = !string.IsNullOrWhiteSpace(from);
        var hasTo = !string.IsNullOrWhiteSpace(to);
        if (!hasFrom && !hasTo) return null;
        if (hasFrom != hasTo) return "from and to go together";
        if (!DateOnly.TryParseExact(from, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)
            || !DateOnly.TryParseExact(to, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var end))
            return "from and to must be yyyy-MM-dd";
        if (end < start) return "to is before from";
        if (end.DayNumber - start.DayNumber + 1 > MaxDays) return $"at most {MaxDays} days";
        range = (start, end);
        return null;
    }
}
