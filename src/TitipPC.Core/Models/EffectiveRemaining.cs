namespace ParentalControl.Core.Models;

/// <summary>
/// The time a child really has left: the smaller of the remaining allowance and the time until the allowed window ends.
/// The widget (agent status) and the sign-in card both use this, so they always show the same number.
/// </summary>
public static class EffectiveRemaining
{
    /// <summary>Seconds until the window ends; 0 outside it; <see cref="int.MaxValue"/> when there is no limit.</summary>
    public static int WindowSeconds(LimitConfig? limit, TimeSpan now)
    {
        if (limit == null) return int.MaxValue;
        var start = limit.ScheduleStart.ToTimeSpan();
        var end = limit.ScheduleEnd.ToTimeSpan();
        if (now < start || now >= end) return 0;
        return Math.Max(0, (int)(end - now).TotalSeconds);
    }

    /// <param name="allowanceMinutes">What is left of the daily allowance.</param>
    /// <param name="elapsedSeconds">Seconds since the usage was last counted (the widget ticks these off, at most 59).</param>
    public static int AllowanceSeconds(int allowanceMinutes, int elapsedSeconds) =>
        Math.Max(0, allowanceMinutes * 60 - Math.Min(59, Math.Max(0, elapsedSeconds)));

    public static int Seconds(int allowanceMinutes, int elapsedSeconds, LimitConfig? limit, TimeSpan now) =>
        Math.Min(AllowanceSeconds(allowanceMinutes, elapsedSeconds), WindowSeconds(limit, now));
}
