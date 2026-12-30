// Stand-ins for everything of the overlay that touches Windows, the game, the network or the disk.
namespace HeartOverlay;

internal static class Program
{
    public static readonly System.Text.Json.JsonSerializerOptions Json = new();
}

/// <summary>Time passes only when the test says so. Whatever waits goes on in the order of its time, on the same thread.</summary>
internal static class Clock
{
    private static readonly PriorityQueue<TaskCompletionSource, (long, long)> Waiting = new();
    private static readonly DateTime Start = new(2026, 1, 1, 12, 0, 0, DateTimeKind.Local);
    private static long _order;
    public static long Ms { get; private set; }
    public static DateTime Now => Start.AddMilliseconds(Ms);
    public static Task Delay(int milliseconds, CancellationToken stop = default)
    {
        var done = new TaskCompletionSource();
        if (stop.CanBeCanceled) stop.Register(() => done.TrySetCanceled(stop));
        Waiting.Enqueue(done, (Ms + milliseconds, _order++));
        return done.Task;
    }
    public static void Advance(long milliseconds)
    {
        var end = Ms + milliseconds;
        while (Waiting.TryPeek(out var next, out var at) && at.Item1 <= end) { Waiting.Dequeue(); Ms = Math.Max(Ms, at.Item1); next.TrySetResult(); }
        Ms = end;
    }
    public static void Clear() { Waiting.Clear(); Ms = 0; }
}

internal static class Native
{
    public const int WmInput = 0x00FF, WmHotkey = 0x0312;
    public static void ListenToMouse(IntPtr window) { }
    public static bool IsLeftRelease(IntPtr handle) => false;
    public static bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key) => true;
    public static bool UnregisterHotKey(IntPtr window, int id) => true;
    public static bool EscapePressed() { var pressed = Game.Escape; Game.Escape = false; return pressed; }
    public const int WalkBits = 0xFF;
    public static int HeldKeys(int[] windows) => Game.AskWalk();
    public static Rectangle? GameInFront() => Game.Away ? null : Game.Client;
    /// <summary>The picture is what the game shows at this moment. At a place where the Well does not stand there are no options.</summary>
    public static Bitmap Photo(Rectangle area)
    {
        var (look, here) = (Game.Look(), new Layout(Game.Client, Game.Place));
        return new(1, 1) { Tag = area == here.Options || area == here.Titles || area == here.Reroll || area == here.Item ? look : look with { Rows = [null, null, null], Reroll = false, Heart = false } };
    }
}

// The click simulation has no Windows desktop or game tooltip. HoverChecks exercises those reads separately.
internal sealed class HoverPrices
{
    public HoverPrices(OptionReader reader, string log) { }
    public Task Tick(bool enabled, IReadOnlyList<Rectangle> keepClear, bool middle = false) => Task.CompletedTask;
    public void Invalidate() { }
    public void Changed() { }
    public void Dispose() { }
}

internal sealed class OptionReader
{
    public string Language => "test";
    public async Task<ModMatch[]> ReadAsync(Bitmap picture)
    {
        var seen = (Game.Picture)picture.Tag!;
        await Clock.Delay(Game.OcrMs);
        return [.. seen.Rows.Select((text, i) => text is null ? new ModMatch("", null, "", [], 0) : (Game.Unread >> i & 1) != 0 ? new(text + "?", null, text + "?", [], 0.7) : Certain(text, (Game.Misread >> i & 1) != 0 ? 2 : 52))];
    }
    public static bool IsHeart(double likeness) => likeness > 0.5;
    public double HeartLikeness(Bitmap item) => ((Game.Picture)item.Tag!).Heart ? 1 : 0;
    public bool Rerolls(Bitmap place) => ((Game.Picture)place.Tag!).Reroll;
    private static ModMatch Certain(string name, int roll) => new($"{name} {roll}%", name, $"{name} {roll}%", [roll], 1);
    public async Task<double?> WellAsync(Bitmap titles) { var seen = (Game.Picture)titles.Tag!; await Clock.Delay(30); return seen.Well ? Layout.Middle(seen.Place) : null; }
}

/// <summary>Answers every question for prices a little later and keeps what it was asked.</summary>
internal sealed class Pricer : IDisposable
{
    public event Action<PriceAnswer>? Answered;
    public event Action<Notice>? Noticed;
    public event Action<string>? StatusChanged;
    public event Action? Stopped { add { } remove { } }
    public event Action<string>? Logged { add { } remove { } }
    public bool Running => true;
    public static string? Asked;
    public static string Question(int slot, IEnumerable<(int Slot, string Text)> taken, IEnumerable<string> options, bool reroll) => $"reveal {slot}: {string.Join(", ", taken.Select(t => t.Text))} with {string.Join(", ", options)}{(reroll ? " or a reroll" : "")}";
    /// <summary>Questions about the omen.</summary>
    public static int Omens;
    /// <summary>The last answer about it. Before reveal 3 only a yes is shown.</summary>
    public static bool Worth;
    public void Say(Notice notice) => Noticed?.Invoke(notice);
    public void Say(string status) => StatusChanged?.Invoke(status);
    public void GameLog(string path) { }
    public void Use(Settings settings) { }
    public void Busy() { }
    public void Done() { }
    public void Taken(IEnumerable<(int Slot, string Text)> taken) { }
    public async void Ask(int id, int slot, IEnumerable<(int Slot, string Text)> taken, IEnumerable<string> options, bool reroll = false)
    {
        var question = Asked = Question(slot, taken, options, reroll);
        await Clock.Delay(700);
        Answered?.Invoke(new(id, question, [new("1c", "", true), new("1c", "", false), new("1c", "", false)], true));
    }
    public async void AskOmen(int id, IEnumerable<(int Slot, string Text)> taken) 
    {
        Omens++;
        var worth = Worth = taken.Sum(t => t.Text.Sum(c => c)) % 2 == 0;
        await Clock.Delay(300);
        Answered?.Invoke(new(id, "omen", [new(worth ? "Worth it" : "Not worth it", "", worth)], true, true));
    }
    public void Dispose() { }
}

internal sealed class OverlayWindow
{
    public static Rectangle Area(Layout layout) => layout.Options;
    public bool Visible { get; set; }
    /// <summary>Where the last prices were drawn.</summary>
    public static Layout? At;
    public void Display(Layout layout, string header, IReadOnlyList<Tag> tags, bool frame = true, string? pause = null, int spin = -1, bool reroll = false, bool likely = false, Need? top = null) => (Visible, At) = (true, layout);
    public void Message(Layout layout, string text) => Visible = true;
    public bool EndMessage() => false;
    public void Hide() => Visible = false;
}

internal sealed record Tag(string Title, string Detail, bool Best, string? Note = null, bool Warn = false, string? Chip = null);

internal sealed record Need(int Zone, string Amount, string[] Mods);

internal static class GameKeys
{
    public static int[] Find() => [];
}

internal static class GameLog
{
    public static string? Find(string folder) => null;
    public static string? InFolder(string folder) => null;
}
