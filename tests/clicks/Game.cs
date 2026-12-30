namespace HeartOverlay;

/// <summary>
/// The Well as the game handles it, and so the truth about the Heart. Measured in the game: the three options appear one after the other
/// and are all there within two seconds; a confirmed choice is applied in less than one.
/// </summary>
internal static class Game
{
    public sealed record Picture(bool Well, string?[] Rows, int Place, bool Reroll, bool Heart);
    /// <summary>The player may move the window.</summary>
    public static Rectangle Client { get; private set; }
    public static void Move(int by) => Client = new(by, by / 2, 3840, 2160);
    private const int FirstRowMs = 300, NextRowMs = 450;

    /// <summary>Another program is in front.</summary>
    public static bool Away;
    /// <summary>Escape was pressed since the overlay last asked.</summary>
    public static bool Escape;
    /// <summary>Where the windows at the edges leave the Well, see Layout.</summary>
    public static int Place;
    /// <summary>With the Well closed another window, such as a trade, shows items where the options would be.</summary>
    public static bool Trade;
    /// <summary>The key of the inventory, after those to walk with.</summary>
    public const int WindowKey = 1 << 8;
    /// <summary>The keys that are held down, one bit each.</summary>
    public static int Walk { get => _walk; set { _walk = value; _pressed |= value; } }
    private static int _walk, _pressed;
    /// <summary>As Windows answers: also keys pressed and let go since the last question.</summary>
    public static int AskWalk() { var keys = _walk | _pressed; _pressed = 0; return keys; }
    /// <summary>How long the next reads take, and in which rows they read nothing certain or another number (one bit each).</summary>
    public static int OcrMs, Unread, Misread;

    public static bool Well { get; private set; }
    public static List<string> Taken { get; } = [];
    public static int Slot => Taken.Count + 1;
    public static string[]? Rows { get; private set; }
    public static int Selected { get; private set; }
    /// <summary>What was played, to see that nothing is left out.</summary>
    public static int Choices, Hearts, Rerolls, Returns;
    private static long _revealed, _applied;
    private static bool _omen;
    /// <summary>Until then a message of the game, such as a sale, lies over the reroll button.</summary>
    private static long _covered;
    public static bool Covered => Clock.Ms < _covered;
    /// <summary>So it was at some time during this reveal.</summary>
    public static bool WasCovered => _covered > _revealed;
    private static int _names;
    /// <summary>Another item lies in the Well, and the Heart in the inventory. Its open options come back with it.</summary>
    public static bool Other { get; private set; }
    public static int Others;
    private static (string[]? Rows, bool Omen) _heart;

    public static void Start() { Move(0); Place = 0; Trade = false; (Away, Escape, _walk, _pressed, OcrMs, Unread, Well, Rows, Selected, _applied, _omen, _names, _covered) = (false, false, 0, 0, 100, 0, true, null, -1, 0, false, 0, 0); Taken.Clear(); (Other, _heart) = (false, default); }

    /// <summary>Confirmed, but the options are still there for a moment.</summary>
    public static bool Applying { get { Settle(); return _applied > 0; } }
    /// <summary>What has happened by itself in the meantime.</summary>
    private static void Settle() { if (_applied > 0 && Clock.Ms >= _applied) (Rows, Selected, _applied) = (null, -1, 0); }
    private static bool Visible(int row) => Rows is not null && Clock.Ms >= _revealed + FirstRowMs + row * NextRowMs;
    public static bool AllVisible { get { Settle(); return Visible(2); } }
    public static Picture Look() { Settle(); return new(Well, [.. Enumerable.Range(0, 3).Select(i => Well ? Visible(i) ? Rows![i] : null : Trade ? $"item{i}" : null)], Place, HasReroll && !Covered, Well && !Other); }

    private static void Roll() { Rows = [.. Enumerable.Range(0, 3).Select(_ => $"{(Other ? "other" : "mod")}{++_names}")]; (Selected, _revealed) = (-1, Clock.Ms); }

    /// <summary>One button: Reveal without options, Confirm with one of them marked. True for a reveal.</summary>
    public static bool Button(int applyMs, bool omen, int coveredMs)
    {
        if (!Well || Applying) return false;
        if (Rows is null) { Roll(); _omen = omen && Slot is 3 or 4; _covered = Clock.Ms + coveredMs; return true; }
        if (Selected < 0) return false;
        if (Other) Others++;
        else
        {
            Taken.Add(Rows[Selected]);
            Choices++;
            if (Taken.Count == 4) { Taken.Clear(); Hearts++; }
        }
        _applied = Clock.Ms + applyMs;
        return false;
    }
    /// <summary>Nobody clicks an option that is not there yet.</summary>
    public static bool CanMark(int row) => Well && !Applying && Visible(row);
    public static void Mark(int row) => Selected = row;
    /// <summary>The button with the two arrows is on the screen.</summary>
    public static bool HasReroll => Well && _omen && AllVisible;
    public static bool CanReroll => !Applying && HasReroll;
    public static void Reroll() { Roll(); _omen = false; Rerolls++; }
    public static bool CanLeave => Well && !Applying;
    /// <summary>The Heart keeps its options, but none stays marked (seen in the game on 24 Dec 2026).</summary>
    public static void Leave() => (Well, Selected) = (false, -1);
    public static void Open() { Well = true; Returns++; }
    public static bool CanSwap => Well && !Applying && (Other || Rows is null);
    public static void Swap()
    {
        if (Other) ((Rows, _omen), _heart) = (_heart, default); else (_heart, Rows, _omen) = ((Rows, _omen), null, false);
        (Other, Selected, _revealed) = (!Other, -1, Clock.Ms - 5000);
    }
    public static void NewHeart() { (Other, _heart) = (false, default); Taken.Clear(); (Rows, Selected, _omen) = (null, -1, false); }
}
