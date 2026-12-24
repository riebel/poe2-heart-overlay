using System.Diagnostics;

namespace HeartOverlay;

/// <summary>Doors into the overlay for the test.</summary>
internal sealed partial class OverlayApp
{
    /// <summary>Its own timers would tick by the real clock.</summary>
    public void StandStill() { _focus.Stop(); _updateCheck.Stop(); _icon.Visible = false; }
    public void Fresh()
    {
        _session.Reset(); Clear(); _messages.Clear();
        (_wellOpen, _answered, _readingFor, _early, _earlyConfirm, _rereading, _unproven, _notice, _asked, _request) = (false, null, -1, -1, false, false, 0, new(), "", _request + 1);
    }
    public void Click(Point point) => OnClick(point);
    public void Press(bool reset) => OnKey(reset ? ResetKey : ReadKey);
    public void Tick() => FollowGame();
    public Pricer Prices => _pricer;
    public Session Heart => _session;
    public bool Shown => _shown;
    /// <summary>It says that nothing was read and which key to press.</summary>
    public bool AsksForKey => _shown && _session.Options is null && _current is { Omen: false };
}

/// <summary>
/// Plays random sequences of clicks, keys and breaks and compares what the overlay believes with what the game did.
/// A sequence that ends in a difference is cut down to the steps it needs. Arguments: number of sequences, first seed.
/// </summary>
internal static class ClickTest
{
    private enum Kind { Button, Row, ReadAgain, Reroll, Leave, NewHeart, Away, Warning }
    /// <summary>Apply: how long the game takes for a confirmation. Ocr, Unread: how the reads from here on go.</summary>
    private sealed record Step(Kind Kind, int Which, int WaitMs, int ApplyMs, int OcrMs, int Unread, bool Omen)
    {
        public override string ToString() => $"{Kind}{(Kind is Kind.Row or Kind.Leave or Kind.Warning ? $" {Which}" : Kind is Kind.Away ? $" {Which} ms" : "")}{(Omen && Kind is Kind.Button ? " (omen active)" : "")}, then {WaitMs} ms{(Unread > 0 ? $", unreadable rows {Unread:b3}" : "")}";
    }
    private static readonly Layout Places = new(Game.Client);
    private static OverlayApp _overlay = null!;
    /// <summary>The options must be on the screen. Unsure: whether the game keeps the mark when the Well is closed is not known, so the player marks again.</summary>
    private static bool _expected, _unsure;
    /// <summary>The key was pressed in the moment after Confirm: the old options may stay until the next click. They mislead nobody, the count is right.</summary>
    private static bool _late;
    private static long _lastButton, _nextTick;

    [STAThread]
    private static int Main(string[] args)
    {
        Environment.SetEnvironmentVariable("HEART_DATA_DIR", Directory.CreateTempSubdirectory("heart-clicks-").FullName);
        int count = args.Length > 0 ? int.Parse(args[0]) : 3000, first = args.Length > 1 ? int.Parse(args[1]) : 1;
        _overlay = new(new(), 2000, 1, false);
        _overlay.StandStill();
        // Without a message loop everything goes on where its time has come.
        SynchronizationContext.SetSynchronizationContext(null);
        var watch = Stopwatch.StartNew();
        var found = new Dictionary<string, (int Seed, string Text, int Times)>();
        long steps = 0;
        var errors = new HashSet<string>();
        var log = Path.Combine(Folders.Log, "overlay-log.jsonl");
        for (var seed = first; seed < first + count; seed++)
        {
            var all = Sequence(new Random(seed));
            steps += all.Count;
            var difference = Play(all);
            // A sequence of which nothing was possible leaves no log.
            if (File.Exists(log)) foreach (var line in File.ReadLines(log)) if (line.Contains("\"type\":\"error\"") && errors.Count < 3) errors.Add(line);
            File.Delete(log);
            if (difference is null) continue;
            // Cutting down takes long: enough of them show what is wrong.
            var (short_, fault) = found.Values.Sum(f => f.Times) < 15 ? Shorten(all) : ([], difference + " (not cut down)");
            var name = string.Join(" ", short_.Select(s => s.Kind));
            found[name] = found.TryGetValue(name, out var known) ? known with { Times = known.Times + 1 } : (seed, $"{fault}\n    {string.Join("\n    ", short_)}", 1);
        }
        foreach (var (seed, text, times) in found.Values.OrderByDescending(f => f.Times).Take(12)) Console.WriteLine($"{times} times, first with seed {seed}: {text}");
        foreach (var error in errors) Console.WriteLine(error);
        Console.WriteLine($"{count} sequences with {steps} steps in {watch.Elapsed.TotalSeconds:0} s: {found.Values.Sum(f => f.Times)} with a difference, {found.Count} kinds, {errors.Count} errors. Played: {Game.Choices} choices, {Game.Hearts} whole Hearts, {Game.Rerolls} rerolls, {Game.Returns} times left and back");
        _overlay.Dispose();
        Directory.Delete(Folders.Data, true);
        return found.Count + errors.Count > 0 ? 1 : 0;
    }

    private static readonly int[] Waits = [150, 200, 300, 500, 800, 1200, 1700, 2200, 2800, 3600, 5000];
    private static readonly Kind[] Any = [Kind.Button, Kind.Button, Kind.Button, Kind.Row, Kind.Row, Kind.Row, Kind.ReadAgain, Kind.ReadAgain, Kind.ReadAgain, Kind.ReadAgain, Kind.Reroll, Kind.Leave, Kind.Away, Kind.Away, Kind.Warning, Kind.NewHeart];
    private static Step Make(Random random, Kind kind) => new(kind, kind is Kind.Away ? random.Next(300, 6000) : random.Next(3), Waits[random.Next(Waits.Length)] + random.Next(100),
        random.Next(100, 900), random.Next(30, 400), random.Next(12) == 0 ? random.Next(1, 8) : 0, random.Next(2) == 0);

    /// <summary>Every third sequence is wild. The others reveal, mark and confirm in turn, as a player does, with something else in between now and then.</summary>
    private static List<Step> Sequence(Random random)
    {
        if (random.Next(3) == 0) return [.. Enumerable.Range(0, 30).Select(_ => Make(random, Any[random.Next(Any.Length)]))];
        var steps = new List<Step>();
        for (var reveal = 0; reveal < 9; reveal++) foreach (var kind in (Kind[])[Kind.Button, Kind.Reroll, Kind.Row, Kind.Button])
        {
            if (kind is Kind.Reroll && random.Next(2) == 0) continue;
            steps.Add(Make(random, kind));
            if (random.Next(4) == 0) steps.Add(Make(random, Any[random.Next(Any.Length - (random.Next(4) == 0 ? 0 : 1))]));
        }
        return steps;
    }
    private static (List<Step> Steps, string Fault) Shorten(List<Step> steps)
    {
        var fault = Play(steps)!;
        for (var again = true; again;)
        {
            again = false;
            for (var i = steps.Count - 1; i >= 0; i--)
            {
                List<Step> less = [.. steps[..i], .. steps[(i + 1)..]];
                if (Play(less) is { } same) (steps, fault, again) = (less, same, true);
            }
        }
        return (steps, fault);
    }

    /// <summary>null: the overlay knew the Heart all along.</summary>
    private static string? Play(List<Step> steps)
    {
        Clock.Clear();
        Game.Start();
        _overlay.Fresh();
        (_expected, _unsure, _late, _lastButton, _nextTick) = (false, false, false, -10000, 0);
        foreach (var step in steps)
        {
            Do(step);
            Pass(step.WaitMs);
            if (step.WaitMs >= 3500 && Difference() is { } early) return early;
        }
        Pass(5000);
        return Difference();
    }

    /// <summary>The overlay looks three times a second which window is in front.</summary>
    private static void Pass(long milliseconds)
    {
        for (var end = Clock.Ms + milliseconds; Clock.Ms < end;)
        {
            if (Clock.Ms >= _nextTick) { _overlay.Tick(); _nextTick = Clock.Ms + 300; }
            Clock.Advance(Math.Min(end, _nextTick) - Clock.Ms);
        }
    }

    private static Point Middle(Rectangle r) => new(r.X + r.Width / 2, r.Y + r.Height / 2);

    /// <summary>What a player can do at this moment; everything else is skipped.</summary>
    private static void Do(Step step)
    {
        (Game.OcrMs, Game.Unread) = (step.OcrMs, step.Unread);
        // Whoever is asked to press the key does it before going on.
        switch (step.Kind is Kind.Button or Kind.Row && _overlay.AsksForKey && Game.Rows is not null ? Kind.ReadAgain : step.Kind)
        {
            case Kind.Button when Game.Well && !_unsure:
                _late = false;
                _expected |= Game.Button(step.ApplyMs, step.Omen);
                _lastButton = Clock.Ms;
                _overlay.Click(Middle(Places.Button));
                break;
            case Kind.Row when Game.CanMark(step.Which):
                Game.Mark(step.Which);
                _unsure = false;
                _overlay.Click(Middle(Places.Row(step.Which)));
                break;
            case Kind.ReadAgain when Game.Well:
                _expected |= Game.AllVisible;
                _late |= Game.Applying;
                _overlay.Press(false);
                break;
            case Kind.Reroll when Game.CanReroll:
                Game.Reroll();
                _overlay.Click(Middle(Places.Reroll));
                break;
            // Known and accepted: who leaves before the last click was read loses that one.
            case Kind.Leave when Game.CanLeave && Clock.Ms - _lastButton >= 3000:
                Game.Leave();
                _expected = false;
                _unsure = Game.Rows is not null;
                if (step.Which == 0) Game.Escape = true; else _overlay.Click(step.Which == 1 ? new(1495, 444) : new(300, 1000));
                Pass(1000);
                Game.Open();
                _overlay.Click(new(2800, 1200));
                Pass(1000);
                // The manual: F7 shows the options of a Heart that was put back.
                if (Game.AllVisible) { _expected = true; _overlay.Press(false); }
                break;
            case Kind.NewHeart when Game.CanLeave:
                Game.NewHeart();
                _expected = _unsure = false;
                _overlay.Press(true);
                break;
            case Kind.Away:
                Game.Away = true;
                Pass(step.Which);
                Game.Away = false;
                // A look that had to wait for the game comes only now.
                _lastButton = Math.Max(_lastButton, Clock.Ms - 2000);
                break;
            case Kind.Warning:
                _overlay.Prices.Say(step.Which == 0 ? new Notice(Text: "Only 3 live searches left") : new Notice());
                break;
        }
    }

    private static string? Difference()
    {
        var heart = _overlay.Heart;
        var truth = Game.Look();
        if (heart.Slot != Game.Slot) return $"the overlay is at reveal {heart.Slot}, the game at {Game.Slot}";
        if (heart.Taken.Where((t, i) => t.Text is not "" && !t.Text.EndsWith('?') && t.Text != Game.Taken[i]).Any()) return $"taken: {string.Join(", ", heart.Taken.Select(t => t.Text))} instead of {string.Join(", ", Game.Taken)}";
        var options = _overlay.Shown ? heart.Options : null;
        if (Game.Rows is not { } rows) return !_late && options?.Any(o => o.Ok) == true ? "options on the screen that are gone" : null;
        if (options is null) return _expected && !_overlay.AsksForKey ? "the options are not shown" : null;
        if (options.Where((o, i) => o.Ok && o.Text != rows[i]).Any()) return $"shows {string.Join(", ", options.Select(o => o.Text))} instead of {string.Join(", ", rows)}";
        if (!_unsure && heart.Picked != Game.Selected) return $"the overlay takes option {heart.Picked + 1} for the marked one, the game {Game.Selected + 1}";
        return options.Any(o => o.Ok) && Pricer.Asked is { } asked && asked.Slot != Game.Slot ? $"asked for prices of reveal {asked.Slot} at reveal {Game.Slot}" : null;
    }
}
