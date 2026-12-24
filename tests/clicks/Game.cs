namespace HeartOverlay;

/// <summary>
/// The Well as the game handles it, and so the truth about the Heart. Measured in the game: the three options appear one after the other
/// and are all there within two seconds; a confirmed choice is applied in less than one.
/// </summary>
internal static class Game
{
    public sealed record Picture(bool Well, string?[] Rows);
    public static readonly Rectangle Client = new(0, 0, 3840, 2160);
    private const int FirstRowMs = 300, NextRowMs = 450;

    /// <summary>Another program is in front.</summary>
    public static bool Away;
    /// <summary>Escape was pressed since the overlay last asked.</summary>
    public static bool Escape;
    /// <summary>How long the next reads take, and which rows they cannot read (one bit each).</summary>
    public static int OcrMs, Unread;

    public static bool Well { get; private set; }
    public static List<string> Taken { get; } = [];
    public static int Slot => Taken.Count + 1;
    public static string[]? Rows { get; private set; }
    public static int Selected { get; private set; }
    /// <summary>What was played, to see that nothing is left out.</summary>
    public static int Choices, Hearts, Rerolls, Returns;
    private static long _revealed, _applied;
    private static bool _omen;
    private static int _names;

    public static void Start() { (Away, Escape, OcrMs, Unread, Well, Rows, Selected, _applied, _omen, _names) = (false, false, 100, 0, true, null, -1, 0, false, 0); Taken.Clear(); }

    /// <summary>Confirmed, but the options are still there for a moment.</summary>
    public static bool Applying { get { Settle(); return _applied > 0; } }
    /// <summary>What has happened by itself in the meantime.</summary>
    private static void Settle() { if (_applied > 0 && Clock.Ms >= _applied) (Rows, Selected, _applied) = (null, -1, 0); }
    private static bool Visible(int row) => Rows is not null && Clock.Ms >= _revealed + FirstRowMs + row * NextRowMs;
    public static bool AllVisible { get { Settle(); return Visible(2); } }
    public static Picture Look() { Settle(); return new(Well, [.. Enumerable.Range(0, 3).Select(i => Well && Visible(i) ? Rows![i] : null)]); }

    private static void Roll() { Rows = [.. Enumerable.Range(0, 3).Select(_ => $"mod {++_names}")]; (Selected, _revealed) = (-1, Clock.Ms); }

    /// <summary>One button: Reveal without options, Confirm with one of them marked. True for a reveal.</summary>
    public static bool Button(int applyMs, bool omen)
    {
        if (!Well || Applying) return false;
        if (Rows is null) { Roll(); _omen = omen && Slot == 4; return true; }
        if (Selected < 0) return false;
        Taken.Add(Rows[Selected]);
        Choices++;
        if (Taken.Count == 4) { Taken.Clear(); Hearts++; }
        _applied = Clock.Ms + applyMs;
        return false;
    }
    /// <summary>Nobody clicks an option that is not there yet.</summary>
    public static bool CanMark(int row) => Well && !Applying && Visible(row);
    public static void Mark(int row) => Selected = row;
    public static bool CanReroll => Well && !Applying && _omen && AllVisible;
    public static void Reroll() { Roll(); _omen = false; Rerolls++; }
    public static bool CanLeave => Well && !Applying;
    /// <summary>The Heart keeps its options, but none is marked any more.</summary>
    public static void Leave() => (Well, Selected) = (false, -1);
    public static void Open() { Well = true; Returns++; }
    public static void NewHeart() { Taken.Clear(); (Rows, Selected, _omen) = (null, -1, false); }
}
