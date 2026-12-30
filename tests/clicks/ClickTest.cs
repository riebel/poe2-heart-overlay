using System.Diagnostics;

namespace HeartOverlay;

/// <summary>Doors into the overlay for the test.</summary>
internal sealed partial class OverlayApp
{
    /// <summary>Its own timers would tick by the real clock.</summary>
    public void StandStill() { _focus.Stop(); _updateCheck.Stop(); _icon.Visible = false; }
    public void Fresh()
    {
        _session.Reset(); Clear(); _messages.Clear(); _unsure.Clear();
        (_place, _mayMove, _lookMissed, _heldKeys) = (0, default, false, 0);
        (_wellOpen, _answered, _readingFor, _early, _earlyConfirm, _rereading, _unproven, _over, _omenOpen, _keyAsked, _confirmedAt, _notice, _asked, _request) = (false, null, -1, -1, false, false, 0, 0, false, false, default, new(), "", _request + 1);
    }
    public void Click(Point point) => OnClick(point);
    public void Press(bool reset) => OnKey(reset ? ResetKey : ReadKey);
    public void Tick() => FollowGame();
    public Pricer Prices => _pricer;
    public Session Heart => _session;
    public PriceAnswer? Answer => _current;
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
    private enum Kind { Button, Row, ReadAgain, Reroll, Beside, Leave, NewHeart, Away, Move, Warning, Type, Window, Swap }
    /// <summary>Apply: how long the game takes for a confirmation. Ocr, Unread, Misread: how the reads from here on go. Omen: it is active.</summary>
    private sealed record Step(Kind Kind, int Which, int WaitMs, int ApplyMs, int OcrMs, int Unread, int Misread, bool Omen)
    {
        public override string ToString() => $"{Kind}{(Kind is Kind.Row or Kind.Leave or Kind.Warning or Kind.Window ? $" {Which}" : Kind is Kind.Away ? $" {Which} ms" : "")}{(Omen && Kind is Kind.Button ? " (omen active)" : "")}, then {WaitMs} ms{(Unread > 0 ? $", unreadable rows {Unread:b3}" : "")}{(Misread > 0 ? $", other number in rows {Misread:b3}" : "")}";
    }
    private static Layout Places => new(Game.Client, Game.Place);
    private static OverlayApp _overlay = null!;
    /// <summary>The options must be on the screen.</summary>
    private static bool _expected;
    /// <summary>Between confirming choice two or three and opening the next reveal.</summary>
    private static bool _omenDue;
    /// <summary>The key was pressed at the empty Well: then the advice is shown whatever it says.</summary>
    private static bool _omenByKey;
    /// <summary>null: the word on the omen is there exactly when it should be.</summary>
    private static string? OmenFault()
    {
        if (!_omenDue) return null;
        if (Pricer.Omens == 0) return $"no question about the omen before reveal {Game.Slot}";
        var wanted = Game.Slot == 4 || Pricer.Worth || _omenByKey;
        return _overlay.Shown == wanted ? null : $"{(wanted ? "no" : "a needless")} word on the omen before reveal {Game.Slot}";
    }
    /// <summary>A message lay over the reroll button when the overlay looked, and no click on an option has given it another look since.</summary>
    private static bool _hidden;
    /// <summary>What was wrong in the middle of a step.</summary>
    private static string? _fault;
    /// <summary>Clicks on the button since a reroll, with nothing marked.</summary>
    private static int _idle;
    private static long _lastButton, _lastReroll, _nextTick;
    /// <summary>A window at the edge moved the Well and the overlay could not know yet: the next click or key tells.</summary>
    private static bool _unseen;
    private static long _doubt, _moved;
    private static void Click(Point point) { if (_unseen || Clock.Ms - _moved < 700) _doubt = Clock.Ms; _unseen = false; _overlay.Click(point); }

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
        Console.WriteLine($"{count} sequences with {steps} steps in {watch.Elapsed.TotalSeconds:0} s: {found.Values.Sum(f => f.Times)} with a difference, {found.Count} kinds, {errors.Count} errors. Played: {Game.Choices} choices, {Game.Hearts} whole Hearts, {Game.Rerolls} rerolls, {Game.Returns} times left and back, {Game.Others} choices on other items");
        _overlay.Dispose();
        Directory.Delete(Folders.Data, true);
        return found.Count + errors.Count > 0 ? 1 : 0;
    }

    private static readonly int[] Waits = [150, 200, 300, 500, 800, 1200, 1700, 2200, 2800, 3600, 5000];
    private static readonly Kind[] Any = [Kind.Button, Kind.Button, Kind.Button, Kind.Row, Kind.Row, Kind.Row, Kind.ReadAgain, Kind.ReadAgain, Kind.ReadAgain, Kind.ReadAgain, Kind.Reroll, Kind.Beside, Kind.Leave, Kind.Away, Kind.Away, Kind.Move, Kind.Warning, Kind.Type, Kind.Window, Kind.Window, Kind.Swap, Kind.NewHeart];
    private static Step Make(Random random, Kind kind) => new(kind, kind is Kind.Away ? random.Next(300, 6000) : random.Next(kind is Kind.Leave or Kind.Window ? 6 : 3), Waits[random.Next(Waits.Length)] + random.Next(100),
        random.Next(100, 900), random.Next(30, 400), random.Next(kind is Kind.Reroll ? 4 : 12) == 0 ? random.Next(1, 8) : 0, random.Next(8) == 0 ? random.Next(1, 8) : 0, random.Next(2) == 0);

    /// <summary>Every third sequence is wild. The others reveal, mark and confirm in turn, as a player does, with something else in between now and then.</summary>
    private static List<Step> Sequence(Random random)
    {
        if (random.Next(3) == 0) return [.. Enumerable.Range(0, 30).Select(_ => Make(random, Any[random.Next(Any.Length)]))];
        var steps = new List<Step>();
        for (var reveal = 0; reveal < 9; reveal++)
        {
            foreach (var kind in (Kind[])[Kind.Button, Kind.Reroll, Kind.Row, Kind.Button])
            {
                if (kind is Kind.Reroll && random.Next(2) == 0) continue;
                steps.Add(Make(random, kind));
                if (random.Next(4) == 0) steps.Add(Make(random, Any[random.Next(Any.Length - (random.Next(4) == 0 ? 0 : 1))]));
            }
            // Off to buy the omen before the third or fourth reveal.
            if (reveal % 4 is not (1 or 2) || random.Next(2) == 0) continue;
            steps.Add(Make(random, Kind.Beside) with { WaitMs = 3000 });
            steps.Add(Make(random, Kind.Leave));
        }
        // Another item in between: put into the Well, revealed, and the Heart back again. Often faster than the options are read.
        if (random.Next(3) == 0)
        {
            var other = new List<Step> { Make(random, Kind.Swap) };
            for (var i = random.Next(1, 4); i > 0; i--) other.AddRange(new[] { Kind.Button, Kind.Row, Kind.Button }.Select(k => Make(random, k)));
            // A break before it: whoever leaves the last click on the Heart unread loses that one.
            steps.Insert(0, Make(random, Kind.Beside) with { WaitMs = 5000 });
            steps.InsertRange(random.Next(2) == 0 ? 0 : random.Next(steps.Count), [.. other, Make(random, Kind.Swap)]);
        }
        // Straight on after coming back to the Well: rare by chance.
        for (var i = steps.Count - 1; i >= 0; i--)
            if (steps[i].Kind is Kind.Leave && random.Next(2) == 0) steps.InsertRange(i + 1, [Make(random, Kind.Button), Make(random, Kind.Button)]);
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
        (_fault, _expected, _omenDue, _omenByKey, _idle, _lastButton, _lastReroll, _nextTick, Pricer.Asked, _unseen, _doubt, _moved) = (null, false, false, false, 2, -10000, -10000, 0, null, false, -10000, -10000);
        foreach (var step in steps)
        {
            Do(step);
            if (_fault is not null) return _fault;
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

    private static Point At(Point point) => new(point.X + Game.Client.X, point.Y + Game.Client.Y);
    /// <summary>The modifier without its roll.</summary>
    private static string Name(string text) => text.Split(' ')[0].TrimEnd('?');

    /// <summary>What a player can do at this moment; everything else is skipped.</summary>
    private static void Do(Step step)
    {
        (Game.OcrMs, Game.Unread, Game.Misread) = (step.OcrMs, step.Unread, step.Misread);
        // Whoever is asked to press the key does it before going on.
        switch (step.Kind is Kind.Button or Kind.Row && _overlay.AsksForKey && Game.Rows is not null ? Kind.ReadAgain : step.Kind)
        {
            // Known and accepted: twice on the button within two seconds, right after a reroll and without a new choice.
            // Confirm and Reveal look the same then as two clicks that do nothing.
            case Kind.Button when Game.Well && !(_idle == 1 && Clock.Ms - _lastButton < 3000):
                if (Game.Rows is not null && Game.Selected < 0) _idle++;
                var slot = Game.Slot;
                _expected |= Game.Button(step.ApplyMs, step.Omen, step.Which == 2 ? 3000 : 0) && !Game.Other;
                _omenDue = slot is 2 or 3 && Game.Slot == slot + 1 || _omenDue && Game.Applying;
                _omenByKey = false;
                _hidden = Game.Rows is not null;
                if (slot != Game.Slot) Pricer.Omens = 0;
                _lastButton = Clock.Ms;
                Click(Middle(Places.Button));
                break;
            case Kind.Row when Game.CanMark(step.Which):
                Game.Mark(step.Which);
                _idle = 2;
                Click(Middle(Places.Row(step.Which)));
                // While the options are still being read the click gives no look of its own.
                if (_overlay.Shown && Game.HasReroll && !Game.Covered) _hidden = false;
                break;
            case Kind.ReadAgain when Game.Well:
                _expected |= Game.AllVisible && !Game.Other;
                _omenByKey |= _omenDue;
                _unseen = false;
                _overlay.Press(false);
                break;
            case Kind.Reroll when Game.CanReroll:
                Game.Reroll();
                (_idle, _lastReroll) = (0, Clock.Ms);
                Click(Middle(Places.Reroll));
                break;
            // Close enough for the overlay to think of a reroll, but the game does nothing.
            case Kind.Beside when Game.Well:
                _lastReroll = Clock.Ms;
                Click(new(Places.Reroll.Left - 12, Places.Reroll.Top + 42));
                break;
            // Known and accepted: who leaves before the last click was read loses that one.
            case Kind.Leave when Game.CanLeave && Clock.Ms - Math.Max(_lastButton, _lastReroll) >= 3000:
                // The game closes the Well only after some steps.
                if (step.Which == 5) { Game.Walk = 1; Pass(step.ApplyMs); }
                Game.Leave();
                (_expected, _idle) = (false, 2);
                // Without a word on the omen so far it is due again, and so it is after coming back.
                if (_omenDue) (Pricer.Omens, _omenByKey) = (0, false);
                // Escape, the X, the world beside it, unnoticed and then a click on something at the right, away to another area, or walking with a key.
                if (step.Which == 0) Game.Escape = true;
                else if (step.Which == 4) _overlay.Prices.Say(new Notice(Away: true));
                else if (step.Which == 5) { Pass(step.OcrMs); Game.Walk = 2; Pass(step.OcrMs); Game.Walk = 0; }
                else Click(step.Which == 1 ? Middle(Places.Close) : At(step.Which == 2 ? new(Game.Place == 2 ? 3500 : 300, 1000) : new(2434, 270)));
                Pass(1000);
                if (_overlay.Shown) _fault = "still shown although the Well is closed";
                if (step.Which == 4) _overlay.Prices.Say(new Notice());
                // A trade meanwhile: a click where the button would be, then the key.
                Game.Trade = true;
                Click(Middle(Places.Button));
                Pass(3000);
                if (_overlay.Shown) _fault = "shown in a trade after a click";
                _overlay.Press(false);
                Pass(1000);
                if (_overlay.Shown) _fault ??= "shown in a trade after the key";
                Game.Trade = false;
                // The character walks to the Well first, so it opens some time after the click on it.
                Click(At(new(2800, 1200)));
                Pass(step.ApplyMs * 3);
                Game.Open();
                Pass(1500);
                if (OmenFault() is { } missing) _fault = $"{missing}, after coming back";
                // The manual: F7 shows the options of a Heart that was put back.
                if (Game.AllVisible) { _expected = !Game.Other; _unseen = false; _overlay.Press(false); }
                break;
            // From and to the inventory. Known and accepted: who swaps before the last click was read loses that one.
            case Kind.Swap when Game.CanSwap && Clock.Ms - Math.Max(_lastButton, _lastReroll) >= 3000:
                Game.Swap();
                (_expected, _omenDue, _omenByKey, _idle) = (false, false, false, 2);
                Click(At(new(3000, 1500)));
                break;
            case Kind.NewHeart when Game.CanLeave:
                Game.NewHeart();
                _expected = _omenDue = false;
                _overlay.Press(true);
                break;
            case Kind.Away:
                var (unseen, moved) = (Clock.Ms - _doubt <= 700, Clock.Ms - _moved <= 700);
                Game.Away = true;
                Pass(step.Which);
                Game.Away = false;
                // So does the look after the Well was moved or clicked at a new place: it starts when the overlay notices that the game is back.
                if (unseen) _doubt = Clock.Ms + 300;
                if (moved) _moved = Clock.Ms + 300;
                // A look that had to wait for the game comes only now.
                _lastButton = Math.Max(_lastButton, Clock.Ms - 2000);
                _lastReroll = Math.Max(_lastReroll, Clock.Ms - 2000);
                break;
            // Written in the chat: the same keys, but the Well stays open.
            case Kind.Type:
                Game.Walk = 1 << step.Which;
                Pass(step.OcrMs);
                Game.Walk = 0;
                break;
            // A window at the edge opens or closes and pushes the Well aside: by its key, by its X, or in a way nobody sees.
            // Known and accepted: an X clicked after a change nobody saw may be taken for a click into the world.
            case Kind.Window when step.Which is 3 or 4 && !_unseen && Clock.Ms - _doubt > 700:
                // With the Well in the middle there is a window at each side.
                var right = Game.Place == 0 || Game.Place == 1 && step.Which == 3;
                Game.Place += right ? 1 : -1;
                Click(At(new(right ? 3750 : 1256, 130)));
                _moved = Clock.Ms;
                break;
            // Known and accepted: moved again before the look after a click at the new place, or unnoticed while the options are read.
            case Kind.Window when Clock.Ms - _doubt > 700 && (step.Which != 5 || Clock.Ms - _lastButton >= 3000):
                Game.Place = (Game.Place + 1 + step.Which % 2) % Layout.Places;
                _moved = Clock.Ms;
                if (step.Which == 5) _unseen = true;
                else { Game.Walk = Game.WindowKey; Pass(step.OcrMs); Game.Walk = 0; }
                break;
            case Kind.Move:
                Game.Move(step.Which * 90);
                break;
            case Kind.Warning:
                _overlay.Prices.Say(step.Which == 0 ? new Notice(new DateTimeOffset(Clock.Now.AddDays(1)).ToUnixTimeMilliseconds()) : new Notice());
                break;
        }
    }

    private static string? Difference()
    {
        var heart = _overlay.Heart;
        var truth = Game.Look();
        if (heart.Slot != Game.Slot) return $"the overlay is at reveal {heart.Slot}, the game at {Game.Slot}";
        if (heart.Taken.Where((t, i) => t.Text is not "" && Name(t.Text) != Game.Taken[i]).Any()) return $"taken: {string.Join(", ", heart.Taken.Select(t => t.Text))} instead of {string.Join(", ", Game.Taken)}";
        if (Game.Other && Game.Rows is not null) return _overlay.Shown ? "shown for another item" : null;
        var options = _overlay.Shown ? heart.Options : null;
        if (OmenFault() is { } omen) return omen;
        if (_overlay.Shown && !_unseen && OverlayWindow.At!.Button != Places.Button) return "the prices are not where the game is";
        if (Game.Rows is not { } rows) return options?.Any(o => o.Ok) == true ? "options on the screen that are gone" : null;
        if (options is null) return _expected && !_overlay.AsksForKey ? "the options are not shown" : null;
        if (options.Where((o, i) => o.Ok && o.Id != rows[i]).Any()) return $"shows {string.Join(", ", options.Select(o => o.Text))} instead of {string.Join(", ", rows)}";
        if (heart.Picked != Game.Selected) return $"the overlay takes option {heart.Picked + 1} for the marked one, the game {Game.Selected + 1}";
        if (!options.Any(o => o.Ok)) return null;
        // The answer, or while it is on its way the question.
        var question = Pricer.Question(Game.Slot, heart.Taken, options.Select(o => o.Text), Game.HasReroll);
        var shown = _overlay.Answer is { Final: true } answer ? answer.Header : Pricer.Asked;
        if (shown != question && _hidden && Game.HasReroll && Game.WasCovered && shown == Pricer.Question(Game.Slot, heart.Taken, options.Select(o => o.Text), false)) return null;
        return shown == question ? null : $"prices of {shown ?? "nothing"} for {question}";
    }
}
