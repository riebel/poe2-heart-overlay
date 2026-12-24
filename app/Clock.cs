namespace HeartOverlay;

/// <summary>The time for everything that happens at the Well. The click test (tests/clicks) has a clock of its own that does not wait.</summary>
internal static class Clock
{
    public static DateTime Now => DateTime.Now;
    public static Task Delay(int milliseconds, CancellationToken stop = default) => Task.Delay(milliseconds, stop);
}
