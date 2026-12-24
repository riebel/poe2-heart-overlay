namespace HeartOverlay;

/// <summary>
/// Which reveal we are at. The game uses one button: "Reveal" shows three options, then the same button reads "Confirm"
/// and applies the marked one. So a click on it is a confirmation while options are open, otherwise a reveal.
/// </summary>
internal sealed class Session(int slot = 1, IEnumerable<(int Slot, string Text)>? taken = null)
{
    public int Slot { get; private set; } = slot;
    public IReadOnlyList<ModMatch>? Options { get; private set; }
    public int Picked { get; private set; } = -1;
    public List<(int Slot, string Text)> Taken { get; } = [.. taken ?? []];
    private bool _mayBeNew;
    public string Side => Slot is 1 or 4 ? "Prefix" : "Suffix";

    /// <summary>The omen's reroll was clicked. New options have none marked, so until the next read the choice counts only if it finds the same ones.</summary>
    public void MayBeNew() => _mayBeNew = true;
    public bool MayDiffer => _mayBeNew;

    /// <summary>One of them is certainly another modifier. Not another roll: reading "52%" as "2%" makes no new option.</summary>
    public bool Differs(IReadOnlyList<ModMatch> options) => Options is not null && Options.Zip(options).Any(p => p.First.Ok && p.Second.Ok && p.First.Id != p.Second.Id);

    /// <summary>Reading the same options again keeps the choice, because the game keeps it too. One that was not recognised may be any.</summary>
    public void Read(IReadOnlyList<ModMatch> options)
    {
        if (Options is null || Differs(options)
            || (_mayBeNew && !Options.Zip(options).Any(p => p.First.Raw != "" && (p.First.Raw == p.Second.Raw || (p.First.Ok && p.Second.Ok))))) Picked = -1;
        (Options, _mayBeNew) = (options, false);
    }

    /// <summary>The button was clicked while options are open. False without a choice: the game then applies nothing.</summary>
    public bool Confirm()
    {
        if (Options is null || Picked < 0) return false;
        Taken.Add((Slot, Options[Picked].Text));
        if (++Slot > 4) { Slot = 1; Taken.Clear(); }
        Drop();
        return true;
    }
    /// <summary>An option was taken before it could be read: the count goes on, its text stays unknown.</summary>
    public void ConfirmUnread()
    {
        Taken.Add((Slot, ""));
        if (++Slot > 4) { Slot = 1; Taken.Clear(); }
        Drop();
    }
    /// <summary>The Well was closed. Nobody knows whether the game keeps the mark, so only a new click or the options being gone tells.</summary>
    public void Unmark() => Picked = -1;
    /// <summary>The options no longer count, the Heart does.</summary>
    public void Drop() { Options = null; Picked = -1; _mayBeNew = false; }
    /// <summary>What the Heart carries once the marked option is confirmed.</summary>
    public IReadOnlyList<(int Slot, string Text)> AfterConfirm => Options is null || Picked < 0 ? [] : [.. Taken, (Slot, Options[Picked].Text)];
    public bool Pick(int row)
    {
        if (Options is null || row < 0 || row >= Options.Count) return false;
        Picked = row;
        return true;
    }
    public void Reset() { Slot = 1; Drop(); Taken.Clear(); }
}
