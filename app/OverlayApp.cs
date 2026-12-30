using System.Diagnostics;
using System.Text.Json;

namespace HeartOverlay;

/// <summary>
/// Waits for the user's own click on "Reveal", reads the screen exactly once for it and marks an option.
/// Never sends input to the game and never reads the screen without a click or key press.
/// </summary>
internal sealed partial class OverlayApp : ApplicationContext
{
    private const int ReadKey = 1, ResetKey = 2, TestKey = 3;
    private Settings _settings = Settings.Load();
    private SettingsWindow? _settingsWindow;
    private string? _gameLog;
    private Version? _newVersion;
    private bool _updating;
    /// <summary>When the user last did something at the Well.</summary>
    private DateTime _busyAt;
    /// <summary>Short lines for the player instead of Windows notifications. Each waits until the game is in front and no options are shown.</summary>
    private readonly Queue<ShortLine> _messages = new();
    /// <summary>Greeting: pointless once the overlay has shown options.</summary>
    private sealed record ShortLine(string Text, int Seconds, bool Greeting = false);
    private DateTime? _messageUntil;
    private readonly ToolStripMenuItem _update = new() { Visible = Updates.Possible };
    private Version? _installing;
    private readonly System.Windows.Forms.Timer _updateCheck = new() { Interval = FirstUpdateCheckMs };
    /// <summary>After the greeting has gone, then every hour.</summary>
    private const int FirstUpdateCheckMs = 15000, UpdateCheckMs = 3600000;
    private readonly OptionReader _reader;
    private readonly HoverPrices _hover;
    private readonly int _delayMs;
    private readonly Session _session;
    private readonly OverlayWindow _window = new();
    private readonly Pricer _pricer = new();
    private Layout? _shownFor;
    private readonly Listener _listener;
    private readonly NotifyIcon _icon;
    private readonly System.Windows.Forms.Timer _focus = new() { Interval = 300 };
    /// <summary>Redraws the countdown while GGG refuses searches and the animation while prices are searched.</summary>
    private readonly System.Windows.Forms.Timer _countdown = new() { Interval = 1000 };
    private const int SpinMs = 125;
    /// <summary>An answer that never comes must not look like work forever.</summary>
    private static readonly TimeSpan SpinAtMost = TimeSpan.FromSeconds(60);
    /// <summary>After this long without a click a Heart is no longer the one on the screen.</summary>
    private static readonly TimeSpan Forgotten = TimeSpan.FromMinutes(30);
    /// <summary>Time for the game's picture to come back with the game.</summary>
    private const int ReturnMs = 500;
    private long _drawnSince;
    private PriceAnswer? _current;
    /// <summary>What to warn of while no reveal is shown, and the line on the screen for it.</summary>
    private Notice _notice = new();
    private string? _noticeLine;
    /// <summary>The keys to walk with and those for the game's windows: which were down at the last look at them, and the player's own for the windows.</summary>
    private int _heldKeys;
    private int[] _windowKeys = [];
    /// <summary>Where the Well was seen last, see Layout.</summary>
    private int _place;
    /// <summary>Clicks at another place of the Well that wait for the look at where it stands.</summary>
    private readonly List<(DateTime At, int Place, Point Point)> _unsure = [];
    /// <summary>After a key or an X of a window at the edge: until the next look the Well may stand elsewhere already.</summary>
    private DateTime _mayMove;
    /// <summary>Another program was in front when the look was due.</summary>
    private bool _lookMissed;
    /// <summary>As far as the user's own clicks have shown it.</summary>
    private bool _wellOpen;
    /// <summary>Time for the window to appear after a click.</summary>
    private const int WellDelayMs = 600;
    /// <summary>The character walks to the Well first: so many looks after a click until it is open.</summary>
    private const int WellLooks = 6;
    /// <summary>Only the last click goes on looking.</summary>
    private int _wellClick;
    private readonly string _folder = Folders.Log;
    private int _request;
    private bool _keys, _shown;
    /// <summary>The omen's button was seen beside the options on the screen.</summary>
    private bool _reroll;
    /// <summary>The last complete answer and the options it belongs to.</summary>
    private (string Options, PriceAnswer Answer)? _answered;
    /// <summary>The request whose options are being read, and what the player did in the meantime: the option clicked, or -1, and whether the button followed.</summary>
    private int _readingFor = -1, _early = -1;
    private bool _earlyConfirm;
    /// <summary>The look for the last click is still to come.</summary>
    private bool _lookAhead;
    /// <summary>The key was pressed over options already read: a choice among them counts at once.</summary>
    private bool _rereading;
    /// <summary>The key was pressed and its answer is still to come, perhaps from the look for the click before it. A later click on the button takes that back.</summary>
    private bool _keyAsked;
    /// <summary>Choices confirmed unread: they count as soon as a look finds a Heart in the Well.</summary>
    private int _unproven;
    /// <summary>Clicks on the button over options that had been read, without a choice known for certain. If the options are gone at the next look, one was taken.</summary>
    private int _over;
    /// <summary>The second or third choice was counted, but the advice is pending or the Well was closed over it.</summary>
    private bool _omenOpen;
    private bool CanAdviseOmen => _session.Slot is 3 or 4;
    private bool OmenDue => _omenOpen && CanAdviseOmen && _pricer.Running;
    /// <summary>Nothing is shown, but there would be something to say at the open Well.</summary>
    private bool WaitsForWell => !_shown && !_wellOpen && !Reading && (_notice.Line(Clock.Now) is not null || (OmenDue && !_notice.Away));
    /// <summary>When the last choice was confirmed. The game shows the options a moment longer.</summary>
    private DateTime _confirmedAt;
    private const int AppliedMs = 1000;
    /// <summary>Stops an update that began by itself.</summary>
    private CancellationTokenSource? _autoInstall;
    /// <summary>The price program has ended.</summary>
    private bool _stopped;
    private bool Reading => _readingFor == _request;
    private string _asked = "";

    private void Clear() { _omenOpen |= _current is { Omen: true } && CanAdviseOmen; _shown = false; _current = null; _countdown.Stop(); _noticeLine = null; _window.Hide(); }
    private void Draw(PriceAnswer answer)
    {
        var pause = answer.Pause(Clock.Now);
        if (!ReferenceEquals(_current, answer)) _drawnSince = Environment.TickCount64;
        _current = answer;
        var searching = !answer.Final && Environment.TickCount64 - _drawnSince < SpinAtMost.TotalMilliseconds;
        _countdown.Interval = searching ? SpinMs : 1000;
        _countdown.Enabled = searching || pause is not null;
        // From the clock, so that a new answer does not restart the circle.
        _window.Display(_shownFor!, answer.Header, answer.Tags, !answer.Omen, pause, searching ? (int)(Environment.TickCount64 / SpinMs % 8) : -1, answer.Reroll, answer.Likely, answer.Retry);
        // The game may have lost the focus during a live search or a look at the Well.
        if (Native.GameInFront() is null) _window.Hide();
    }

    public OverlayApp(OptionReader reader, int delayMs, int slot, bool updated)
    {
        (_reader, _delayMs) = (reader, delayMs);
        _hover = new(reader, Path.Combine(_folder, "overlay-log.jsonl"));
        Quietly(() => Directory.CreateDirectory(_folder));
        _session = slot == 1 ? Restore() : new(slot);
        _listener = new(OnClick, OnKey);
        var menu = new TrayMenu();
        menu.Items.Add(new ToolStripMenuItem($"Heart Overlay v{Updates.Current}") { Enabled = false });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(_update);
        _update.Click += (_, _) => _ = LookForUpdate(true);
        var reset = menu.Items.Add("", null, (_, _) => Reset());
        menu.Opening += (_, _) =>
        {
            reset.Text = $"New Heart ({Settings.Name(_settings.NewHeart)})";
            _update.Text = _installing is { } next ? $"Installing v{next} …" : _newVersion is { } found ? $"Install v{found}" : "Check for updates";
            _update.Enabled = _installing is null;
        };
        menu.Items.Add("Settings", null, (_, _) => OpenSettings());
        menu.Items.Add("Data folder", null, (_, _) => Process.Start(new ProcessStartInfo("explorer.exe") { ArgumentList = { Folders.Data } }));
        menu.Items.Add(new ToolStripMenuItem("GitHub page", null, (_, _) => Open(Updates.Home)) { Visible = Updates.Possible });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Exit", null, (_, _) => ExitThread());
        _icon = new() { Icon = Icon.ExtractIcon(Environment.ProcessPath!, 0, SystemInformation.SmallIconSize.Width) ?? SystemIcons.Application, Text = "Heart Overlay", ContextMenuStrip = menu, Visible = true };
        if (_session.Slot > 1) _busyAt = Clock.Now;
        _messages.Enqueue(updated ? new($"Heart Overlay updated to v{Updates.Current}", 6) : new($"Heart Overlay v{Updates.Current} is running", 5, true));
        Updates.CleanUp();
        _icon.DoubleClick += (_, _) => OpenSettings();
        _pricer.Answered += ShowPrices;
        _pricer.Noticed += notice => { _notice = notice; if (notice.Away) { if (_shown || Reading) Leave(); _wellOpen = false; } Log(new { type = "notice", line = notice.Line(Clock.Now) }); };
        _pricer.Stopped += () => { _stopped = true; if (_shown && _current is { Final: false } open) Draw(open with { Header = "No prices · please restart the overlay", Tags = [.. open.Tags.Select(t => t.Title == "…" ? new("…", "prices unavailable", false) : t with { Best = false, Chip = t.Best ? null : t.Chip })], Final = true }); };
        // Starting or ready again: another league has begun, with other prices.
        _pricer.StatusChanged += _ => _answered = null;
        _pricer.StatusChanged += text => _icon.Text = $"Heart Overlay · {text}"[..Math.Min(127, text.Length + 16)];
        _pricer.Logged += text => Log(new { type = "prices-log", text });
        _focus.Tick += (_, _) => FollowGame();
        _focus.Start();
        _countdown.Tick += (_, _) => { if (_window.Visible && _shown && _current is { } answer) Draw(answer); };
        _updateCheck.Tick += (_, _) => { _updateCheck.Interval = UpdateCheckMs; _ = LookForUpdate(); };
        _updateCheck.Start();
        _pricer.Use(_settings);
        _ = FollowGameLog();
        Log(new { type = "start", ocr = _reader.Language, delayMs, slot = _session.Slot, taken = _session.Taken.Select(t => t.Text) });
    }

    /// <summary>Looks for the game's log whenever the game comes to the front: with several installations the one just started counts. In the background, a disk may have to wake up.</summary>
    private async Task FollowGameLog()
    {
        var folder = _settings.GameFolder;
        var found = await Task.Run(() => GameLog.Find(folder));
        // Another folder was chosen in the meantime.
        if (folder != _settings.GameFolder || found is null || found == _gameLog) return;
        _pricer.GameLog(_gameLog = found);
        Log(new { type = "game-log", path = found });
    }

    /// <summary>asked: from the menu, so every outcome gets an answer and nothing is installed without a yes.</summary>
    private async Task LookForUpdate(bool asked = false)
    {
        if (!Updates.Possible) return;
        if (_updating) { if (asked) Tell(_installing is { } version ? $"v{version} is being installed. The overlay restarts when it is done." : "Still checking. Try again in a moment."); return; }
        _updating = true;
        try
        {
            if (await Updates.NewerAsync() is not { } release) { if (asked) Tell($"You have the latest version: v{Updates.Current}."); return; }
            if (asked && release.Download is null)
            {
                if (Ask($"v{release.Version} is out. Open the download page?")) Open(Updates.Page);
                return;
            }
            if (release.Download is not null && (asked ? Ask($"v{release.Version} is out. Install it now? The overlay will restart.") : _settings.AutoUpdate && !Updates.TriedToday(release.Version)))
            {
                _installing = release.Version;
                await Install(release, asked);
                return;
            }
            if (release.Version == _newVersion) return;
            _newVersion = release.Version;
            if (!asked) _messages.Enqueue(new($"Heart Overlay v{release.Version} is out · right-click the tray icon to update", 8));
            Log(new { type = "update", version = release.Version.ToString() });
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or JsonException or IOException or InvalidDataException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
        {
            Log(new { type = "update-failed", message = error.Message });
            if (asked) Tell($"{(_installing is null ? "Could not check for updates" : "The update did not work")}: {error.Message}");
        }
        finally { (_updating, _installing) = (false, null); }
    }

    /// <summary>In front of the game too: only ever the answer to a click in the menu.</summary>
    private const MessageBoxOptions OnTop = (MessageBoxOptions)0x40000;
    private static void Tell(string text) => MessageBox.Show(text, "Heart Overlay", MessageBoxButtons.OK, MessageBoxIcon.None, MessageBoxDefaultButton.Button1, OnTop);
    private static bool Ask(string text) => MessageBox.Show(text, "Heart Overlay", MessageBoxButtons.YesNo, MessageBoxIcon.None, MessageBoxDefaultButton.Button1, OnTop) == DialogResult.Yes;

    /// <summary>Never while a Heart is being revealed: neither the download, which would slow the searches down, nor the restart. Unless the user wants it now.</summary>
    private async Task Install(Release release, bool now)
    {
        // Switched off in the meantime: the menu entry must be free again at once.
        using var off = new CancellationTokenSource();
        if (!now) _autoInstall = off;
        try { await Install(release, now, off.Token); }
        catch (OperationCanceledException) when (off.IsCancellationRequested) { Log(new { type = "update-off", version = release.Version.ToString() }); }
        finally { _autoInstall = null; }
    }
    private async Task Install(Release release, bool now, CancellationToken off)
    {
        async Task Rest() { while (!now && !Idle) await Clock.Delay(5000, off); }
        await Rest();
        string program;
        try { program = await Updates.DownloadAsync(release, off); }
        // A damaged file would be loaded again every hour.
        catch (InvalidDataException) { Updates.Remember(release.Version); throw; }
        Log(new { type = "update-ready", version = release.Version.ToString() });
        while (true)
        {
            await Rest();
            _messages.Clear();
            _messageUntil = null;
            _messages.Enqueue(new($"Heart Overlay updating to v{release.Version}", 3));
            // The three seconds, two looks at the game and the fading.
            try { await Clock.Delay(4000, off); }
            // With the game in the background the announcement still waits to be shown.
            catch (OperationCanceledException) { _messages.Clear(); _messageUntil = null; throw; }
            // A click on Reveal in the meantime goes first.
            if (now || Idle) break;
        }
        // The Heart on the screen may have waited longer than a saved one counts.
        if ((_wellOpen || (_shown && _session.Options is not null)) && _session.Taken.Count > 0) Save();
        Updates.Start(release, program);
        Log(new { type = "update-start", version = release.Version.ToString() });
        ExitThread();
    }

    /// <summary>Nothing at the Well for two minutes. A Well left open counts as forgotten half an hour after the last click there, but never with options on the screen or about to be read: a restart would not know them.</summary>
    private bool Idle => _settingsWindow is null && !Reading && !(_shown && _session.Options is not null) && Clock.Now - _busyAt > (_shown || _wellOpen ? Forgotten : TimeSpan.FromMinutes(2));

    private static void Open(string page) => Process.Start(new ProcessStartInfo(page) { UseShellExecute = true });

    private void OpenSettings()
    {
        if (_settingsWindow is not null) { _settingsWindow.Activate(); return; }
        using var window = _settingsWindow = new(_settings, IsFree, GameLog.Find);
        try
        {
            if (window.ShowDialog() != DialogResult.OK) return;
            HoldKeys(false);
            window.Chosen.Save();
            Use(window.Chosen);
            _ = FollowGameLog();
            Log(new { type = "settings", read = Settings.Name(_settings.ReadAgain), reset = Settings.Name(_settings.NewHeart), reforgeUpTo = _settings.ReforgeUpTo, tellMissing = _settings.TellMissing });
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { MessageBox.Show($"The settings could not be saved: {error.Message}", "Heart Overlay"); }
        finally { _settingsWindow = null; }
    }
    private void Use(Settings chosen)
    {
        _settings = chosen;
        _hover.Invalidate();
        _pricer.Use(chosen);
        if (!chosen.AutoUpdate) _autoInstall?.Cancel();
    }
    /// <summary>Asks Windows by taking the key for a moment.</summary>
    private bool IsFree(Keys keys)
    {
        HoldKeys(false);
        if (!Native.RegisterHotKey(_listener.Handle, TestKey, Settings.Modifiers(keys), (uint)(keys & Keys.KeyCode))) return false;
        Native.UnregisterHotKey(_listener.Handle, TestKey);
        return true;
    }
    /// <summary>Takes both keys or gives them back; the next look at the game takes them again.</summary>
    private void HoldKeys(bool hold)
    {
        if (hold == _keys) return;
        _keys = hold;
        foreach (var (id, keys) in new[] { (ReadKey, _settings.ReadAgain), (ResetKey, _settings.NewHeart) })
            if (!hold) Native.UnregisterHotKey(_listener.Handle, id);
            else if (!Native.RegisterHotKey(_listener.Handle, id, Settings.Modifiers(keys), (uint)(keys & Keys.KeyCode))) Log(new { type = "key-taken", key = Settings.Name(keys) });
    }

    private sealed record Saved(DateTime At, string[] Taken);
    private string SavedPath => Path.Combine(_folder, "heart.json");
    /// <summary>The Heart in progress survives a restart; after half an hour it is no longer the one on the screen.</summary>
    private void Save() => Quietly(() => File.WriteAllText(SavedPath, JsonSerializer.Serialize(new Saved(Clock.Now, [.. _session.Taken.Select(t => t.Text)]), Program.Json)));
    private Session Restore()
    {
        try
        {
            if (File.Exists(SavedPath) && JsonSerializer.Deserialize<Saved>(File.ReadAllText(SavedPath)) is { Taken.Length: < 4 } saved && Clock.Now - saved.At < Forgotten)
                return new(saved.Taken.Length + 1, saved.Taken.Select((text, i) => (i + 1, text)));
        }
        catch (Exception error) when (error is JsonException or IOException or UnauthorizedAccessException) { /* start with a new Heart */ }
        return new();
    }

    /// <summary>The hotkeys belong to other programs unless the game is in front; the overlay hides with it and comes back,
    /// for example after a screenshot tool had the focus.</summary>
    private void FollowGame()
    {
        var active = Native.GameInFront() is not null;
        // Always asked, so that an Escape from before the options is not taken for a new one.
        if (Native.EscapePressed() && active) { _wellOpen = false; if (_shown || Reading) Leave(); }
        // Walking away closes the Well, a window at the edge moves it. The same letters may be written in the chat, so the title decides: one look for each key pressed, and for one to walk with also when it is let go.
        int keys = Native.HeldKeys(_windowKeys), changed = keys ^ _heldKeys;
        if ((changed & (keys | Native.WalkBits)) != 0 && active && (_shown || _wellOpen || Reading)) _ = LookForWell();
        if ((changed & keys & ~Native.WalkBits) != 0 && active) _mayMove = Clock.Now.AddMilliseconds(WellDelayMs + 100);
        _heldKeys = keys;
        var ended = _messages.TryPeek(out var first) && (_shown ? first.Greeting : Clock.Now > _messageUntil);
        if (ended) { _messages.Dequeue(); _messageUntil = null; }
        // The next line waits until this one has faded out.
        var message = active && !_shown && !ended && _messages.TryPeek(out var next) ? next : null;
        if (message is not null) _messageUntil ??= Clock.Now.AddSeconds(message.Seconds);
        // The game's window was moved or got another size.
        if (_shown && _current is { } drawn && Native.GameInFront() is { } place && place != _shownFor!.Client) { _shownFor = new(place, _place); Draw(drawn); }
        var line = !active || _shown || ended ? null : message?.Text ?? (_wellOpen ? _notice.Line(Clock.Now) : null);
        if (line is not null && line != _noticeLine && Native.GameInFront() is { } client)
            if (message is not null) _window.Message(new(client), line); else _window.Display(new(client), "", [], false, line);
        _noticeLine = line;
        var visible = active && (_shown || line is not null);
        // At the Well too, as the Hearts to compare with are in the inventory.
        var atWell = _shown || _wellOpen || Reading;
        var well = atWell && Native.GameInFront() is { } game ? new Layout(game, _place) : null;
        _ = _hover.Tick(_settings.HoverPrices && active && _settingsWindow is null, well is null ? [] : [well.Titles, OverlayWindow.Area(well)], well is not null && !well.Uses(Cursor.Position));
        // Over another program it must be gone at once.
        if (_window.Visible != visible && !(active && _window.EndMessage())) _window.Visible = visible;
        if (active && !_keys)
        {
            _ = FollowGameLog();
            _windowKeys = GameKeys.Find();
            if (_lookMissed && (_shown || _wellOpen)) _ = LookForWell();
            _lookMissed = false;
        }
        HoldKeys(active);
    }

    private void OnClick(Point point)
    {
        if (Native.GameInFront() is not { } client || !client.Contains(point)) return;
        var layout = new Layout(client, _place);
        if (layout.Others.Prepend(layout).Any(l => l.Button.Contains(point))) _keyAsked = false;
        Clicked(point, client);
    }
    /// <summary>Also for a click that had to wait: another program may be in front by now.</summary>
    private void Clicked(Point point, Rectangle client)
    {
        _hover.Invalidate();
        // The read of the options has already shown where the Well stands now: what was clicked before comes first.
        if (_unsure.Any(c => c.Place != _place)) CatchUp(client);
        var layout = new Layout(client, _place);
        if (_shown || _wellOpen) _busyAt = Clock.Now;
        // Nothing of the Well here, but something of it at another place: a window at the edge may have moved it without a key. The look tells, and the click counts then.
        // Right after a key for such a window also what lies on something of the Well at both places: reroll at the left is where Confirm is in the middle.
        if (layout.ClosesWindow(point)) _mayMove = Clock.Now.AddMilliseconds(WellDelayMs + 100);
        if ((!layout.Uses(point) || (Clock.Now < _mayMove && (_shown || _wellOpen))) && layout.Others.FirstOrDefault(o => o.Uses(point)) is { } other)
        {
            if (_shown || _wellOpen) { _unsure.Add((Clock.Now, _place, new(point.X - client.X, point.Y - client.Y))); _ = LookForWell(); return; }
            layout = other;
        }
        if (layout.Button.Contains(point))
        {
            var open = _shown || (Reading && _rereading && (_early < 0 || _session.Pick(_early)));
            var (slot, taken) = (_session.Slot, _session.AfterConfirm);
            var selected = slot == 4 && _current is { Omen: false, Final: true } answer && _session.Picked >= 0
                ? answer.Tags.ElementAtOrDefault(_session.Picked) : null;
            var unproven = Reading ? _unproven : 0;
            // Those read last are gone already if a choice among them only waits for the Well to be recognised.
            var over = _session.Options is null || unproven > 0 ? 0 : (Reading ? _over : 0) + 1;
            // Chosen and confirmed faster than the options were read. Whether the game took it shows in the next look: then the options are gone.
            if (!open && Reading && _early >= 0)
            {
                if (!_earlyConfirm) { _ = ReadOnce(layout, _delayMs, "click", _early, unproven); return; }
                // Counted by the look: only that one tells whether it was a Heart.
                unproven++;
                over = 0;
            }
            // Without a noticed choice this may still be a reveal, so look once instead of guessing. The same after the Well was left.
            if (!open || !_session.Confirm())
            {
                // After a click near the reroll the choice counts again once the button was clicked twice: Confirm, then the next Reveal.
                if (over > 1 && _wellOpen && _session.Picked >= 0) { ConfirmOver(); over = 0; }
                _ = ReadOnce(layout, _delayMs, "click", unproven: unproven, over: over);
                return;
            }
            Save();
            _request++;
            _unsure.Clear();
            _confirmedAt = Clock.Now;
            Clear();
            _wellOpen = true;
            _pricer.Taken(taken);
            if (slot == 4) _pricer.Done();
            if (slot == 4)
            {
                Log(new { type = "confirm", slot, mods = taken.Select(t => t.Text), estimate = selected?.Title, advice = selected?.Note });
                _hover.Changed();
            }
            else Log(new { type = "confirm", slot });
            // Before the click on the next Reveal is the only moment to use the omen.
            if (CanAdviseOmen && _pricer.Running) AskOmen(layout);
            return;
        }
        if (Reading)
        {
            if (layout.Leaves(point)) Leave();
            // An option to click means that a single Confirm just before took none. After two clicks it may belong to the next reveal.
            else if (layout.RowAt(point) is >= 0 and var early) (_early, _over) = (early, _over > 1 ? _over : 0);
            // The picture may show the options from before.
            else if (layout.MayReroll(point)) { MayBeNew(); _ = ReadOnce(layout, _delayMs, "reroll", _earlyConfirm ? _early : -1, _unproven, layout.Reroll.Contains(point) ? -1 : _early, _over); }
            else _ = LookForWell();
            return;
        }
        if (!_shown)
        {
            if (_wellOpen)
            {
                _wellOpen = !layout.Leaves(point);
                // It may have been the X of a window at the edge.
                if (_wellOpen && !layout.Uses(point)) _ = LookForWell();
            }
            else if (WaitsForWell) _ = LookForWell();
            return;
        }
        if (layout.Leaves(point)) { Leave(); return; }
        // Rerolling with the omen needs no key: one read for this click. Without a reroll the same options simply come back.
        if (_session.Options is not null && layout.MayReroll(point)) { MayBeNew(); _ = ReadOnce(layout, _delayMs, "reroll"); return; }
        var row = layout.RowAt(point);
        // Nothing of the Well: it may have been closed in a way that no click shows, such as walking with a key.
        if (!_session.Pick(row)) { _ = LookForWell(); return; }
        Log(new { type = "pick", slot = _session.Slot, row = row + 1, mod = _session.Options![row].Text });
        LookForReroll(layout);
        return;
        // Beside the button most likely nothing was rerolled: a look, but no reason to doubt the choice.
        void MayBeNew() { if (layout.Reroll.Contains(point)) _session.MayBeNew(); }
    }

    /// <summary>The look at the options can miss the omen's button, perhaps because a message of the game such as a sale lies over it: at most twice in 58 reveals, and then a Heart for 1.7 divines got no word on the reroll (30 Dec 2026).
    /// So a click on an option takes one look at its place, before the choice is confirmed.</summary>
    private void LookForReroll(Layout layout)
    {
        if (_reroll || _session.Slot < 3 || !_pricer.Running || _session.Options is not { } options || !options.Any(o => o.Ok)) return;
        using var corner = Native.Photo(layout.Reroll);
        if (!_reader.Rerolls(corner)) return;
        Log(new { type = "reroll-late", slot = _session.Slot });
        AskPrices(options, true);
    }
    private string Question(IEnumerable<ModMatch> options, bool reroll) => string.Join('|', [$"{_session.Slot}", .. _session.Taken.Select(t => t.Text), .. options.Select(o => o.Text), $"{reroll}"]);
    private void AskPrices(IReadOnlyList<ModMatch> options, bool reroll)
    {
        (_reroll, _asked) = (reroll, Question(options, reroll));
        _pricer.Ask(_request, _session.Slot, _session.Taken, options.Select(o => o.Text), reroll);
    }

    /// <summary>One look at the title's place for one click or one key to walk with while the Well counts as open. While there is something to say once it is open,
    /// a click on it may take a moment to open it: a few looks, no more after the first that finds it.</summary>
    private async Task LookForWell()
    {
        var (request, click) = (_request, ++_wellClick);
        try
        {
            for (var look = 0; look < WellLooks && (look == 0 || click == _wellClick); look++)
            {
                await Clock.Delay(WellDelayMs);
                // What was read in the meantime may show the Well from before the click.
                var known = _shown || _wellOpen;
                if (request != _request || (known || Reading ? look > 0 : !WaitsForWell)) return;
                if (Native.GameInFront() is not { } client) { _lookMissed = known; return; }
                var layout = new Layout(client, _place);
                using var titles = Native.Photo(layout.Titles);
                var well = await _reader.WellAsync(titles);
                if (request != _request || (_shown || _wellOpen) != known) return;
                if (known && well is null) { Leave(); return; }
                if (well is not { } middle) continue;
                Follow(client, middle);
                if (known || Reading)
                {
                    CatchUp(client);
                    return;
                }
                (_wellOpen, _busyAt) = (true, Clock.Now);
                Log(new { type = "well-open", look = look + 1 });
                if (OmenDue) AskOmen(new(client, _place));
                return;
            }
        }
        catch (Exception error) { Log(new { type = "error", message = error.ToString() }); }
    }
    /// <summary>The place of the Well is known again: the clicks that waited for it count.</summary>
    private void CatchUp(Rectangle client)
    {
        var clicks = _unsure.ToArray();
        // Pressed after them all.
        var keyAsked = _keyAsked;
        _unsure.Clear();
        _mayMove = default;
        foreach (var (_, place, there) in clicks)
        {
            Point point = new(there.X + client.X, there.Y + client.Y);
            _keyAsked = keyAsked;
            if (place != _place || new Layout(client, _place).Uses(point)) Clicked(point, client);
            // It stands where it was: the click went beside it.
            else if (new Layout(client, _place).Leaves(point)) { Leave(); break; }
        }
    }
    /// <summary>The Well was seen: what is shown goes along with it.</summary>
    private void Follow(Rectangle client, double middle)
    {
        var place = Layout.PlaceAt(middle);
        if (place == _place) return;
        _place = place;
        Log(new { type = "well-moved", place });
        if (_shown && _current is { } drawn) { _shownFor = new(client, place); Draw(drawn); }
    }

    /// <summary>The Well was closed. The Heart is not forgotten: the key for reading shows its options again.</summary>
    private void Leave() { _request++; _wellOpen = _keyAsked = false; _unsure.Clear(); _session.Unmark(); Clear(); _pricer.Done(); Log(new { type = "leave", slot = _session.Slot }); }

    private void OnKey(int key)
    {
        // The keys are given back a moment after the game has lost the focus.
        if (Native.GameInFront() is not { } client) return;
        if (key == ResetKey) { Reset(); return; }
        _keyAsked = true;
        // The look for the last click comes within two seconds. One before it could still show the options from before, or none yet.
        if ((Reading && _lookAhead) || _unsure.Any(c => Clock.Now - c.At < TimeSpan.FromMilliseconds(2 * WellDelayMs))) { Log(new { type = "key-waits" }); return; }
        var applied = (int)Math.Clamp((_confirmedAt - Clock.Now).TotalMilliseconds + AppliedMs, 0, AppliedMs);
        _ = ReadOnce(new(client, _place), applied, "key", Reading && _earlyConfirm ? _early : -1, Reading ? _unproven : 0, Reading ? _early : -1, Reading ? _over : 0);
    }

    private void Reset()
    {
        _request++;
        _keyAsked = false;
        _session.Reset();
        Save();
        Clear();
        _pricer.Done();
        Log(new { type = "reset" });
        // A look on its way counts no longer, and a window at the edge may just have moved the Well.
        if (_wellOpen) _ = LookForWell();
    }

    private void ConfirmUnread()
    {
        Log(new { type = "confirm-unread", slot = _session.Slot });
        _wellOpen = true;
        _session.ConfirmUnread();
        _omenOpen = CanAdviseOmen;
        Save();
    }

    /// <summary>The options that were open at the click on the button are gone or others: one was taken, perhaps not known which.</summary>
    private void ConfirmOver()
    {
        Log(new { type = "confirm-over", slot = _session.Slot });
        _wellOpen = true;
        if (!_session.Confirm()) _session.ConfirmUnread();
        _omenOpen = CanAdviseOmen;
        Save();
    }

    /// <summary>After the second choice it is hardly ever worth it: nothing is shown then unless it is, or the player asks with the key.
    /// It stays due as long as nothing is shown, so that coming back to the Well asks again.</summary>
    private void AskOmen(Layout layout)
    {
        var quiet = _session.Slot == 3 && !_keyAsked;
        _keyAsked = false;
        (_shown, _shownFor, _omenOpen, _wellOpen) = (!quiet, layout, quiet, true);
        if (!quiet) Draw(new(_request, $"Omen of Abyssal Echoes · {_session.Slot}/4 · checking", [], false, true));
        _pricer.AskOmen(_request, _session.Taken);
    }

    /// <summary>confirmed: the option that was clicked and confirmed before the last look was over, or -1. unproven: how many were before that, with the Well not recognised yet. early: the option clicked while the look before was not over. over: see _over.</summary>
    private async Task ReadOnce(Layout layout, int delayMs, string trigger, int confirmed = -1, int unproven = 0, int early = -1, int over = 0)
    {
        // A notice that ends forgets the open Well, but options on the screen prove it. The hint that nothing was read does not.
        _hover.Invalidate();
        var open = _wellOpen || (_shown && _session.Options is not null) || (Reading && _rereading);
        var rereading = trigger == "key" && ((_shown && _session.Options is not null) || (Reading && _rereading));
        var request = ++_request;
        (_readingFor, _early, _earlyConfirm, _unproven, _over, _rereading) = (request, Math.Max(confirmed, early), confirmed >= 0, unproven, over, rereading);
        _lookAhead = trigger != "key";
        _busyAt = Clock.Now;
        _place = layout.Place;
        // A click before the key still waits for the place of the Well.
        if (trigger != "key") _unsure.Clear();
        Clear();
        _pricer.Busy();
        try
        {
            // Also gives the hidden overlay time to leave the screen before the picture is taken.
            await Clock.Delay(Math.Max(delayMs, 60));
            if (await InFront(request) is not { } now) return;
            layout = now;
            var (titles, picture, corner, item) = (Native.Photo(layout.Titles), Native.Photo(layout.Options), Native.Photo(layout.Reroll), Native.Photo(layout.Item));
            _lookAhead = false;
            // Clicks that counted only if this was the Well.
            var asks = ((_earlyConfirm || unproven > 0) && !open) || _over > 0 || OmenDue;
            var timer = Stopwatch.StartNew();
            // At the wrong place half of each option could pass for another one.
            var seenAt = await _reader.WellAsync(titles);
            for (var again = 0; again < 2 && request == _request && seenAt is { } middle; again++)
            {
                Follow(layout.Client, middle);
                if (_place == layout.Place) break;
                // A window at the edge has moved the Well: the options from where it stands now.
                layout = new(layout.Client, _place);
                titles.Dispose(); picture.Dispose(); corner.Dispose(); item.Dispose();
                (titles, picture, corner, item) = (Native.Photo(layout.Titles), Native.Photo(layout.Options), Native.Photo(layout.Reroll), Native.Photo(layout.Item));
                seenAt = await _reader.WellAsync(titles) ?? seenAt;
            }
            using var first = titles;
            using var second = picture;
            using var third = corner;
            using var fourth = item;
            if (request != _request) return;
            // Other windows show texts like the options too, such as an item in a trade. Without the name of the Well nothing is shown or counted, not even after the key.
            if (seenAt is null)
            {
                Log(new { type = "no-well", trigger });
                if (open) Leave(); else { _unsure.Clear(); _pricer.Done(); }
                return;
            }
            if (_unsure.Any(c => c.Place != _place)) CatchUp(layout.Client);
            if (request != _request) return;
            var options = await _reader.ReadAsync(picture);
            if (request != _request) return;
            layout = new(layout.Client, _place);
            var read = options.Count(o => o.Ok);
            // Options, even if none of them could be read for certain.
            var seen = options.Any(o => o.Likely);
            // Other items have modifiers to reveal too, some of them the same ones.
            var likeness = _reader.HeartLikeness(item);
            var heart = OptionReader.IsHeart(likeness);
            // The empty Well: nothing to show. After a key press the user expects an answer.
            if (!seen)
            {
                if (asks) open = true;
                // Confirmed before they were read, on another item. It stays in the Well, so the look still finds it.
                if (!heart) (unproven, _early, _earlyConfirm) = (0, -1, false);
                var (well, waiting) = (open, unproven + (_earlyConfirm ? 1 : 0));
                if (open && waiting + _over > 0)
                {
                    if (_over > 0) ConfirmOver();
                    for (; waiting > 0; waiting--) ConfirmUnread();
                    // Counted: neither the row nor the empty places belong to the next reveal.
                    (_early, _earlyConfirm, _over, open) = (-1, false, 0, false);
                }
                // As after a Confirm noticed at once.
                if (OmenDue && well && (heart || trigger == "key")) { AskOmen(layout); return; }
                if (trigger != "key") { _pricer.Done(); Log(new { type = "read-nothing" }); return; }
            }
            // Another item: nothing is shown or counted. The Heart taken out before goes on where it was.
            if (!heart)
            {
                Log(new { type = "no-heart", trigger, seen, likeness = Math.Round(likeness, 2) });
                _session.Drop();
                _wellOpen = true;
                _pricer.Done();
                if (trigger == "key") _messages.Enqueue(new("No Heart in the Well", 3));
                return;
            }
            // Nothing else that may lie over the options, such as the chat, is kept.
            if (options.All(o => o.Likely)) Quietly(() => picture.Save(Path.Combine(_folder, "last-read.png")));
            // There only with an active omen, and gone once it was used.
            var reroll = _reader.Rerolls(corner);
            Log(new { type = "read", trigger, delayMs, reroll, heart = Math.Round(likeness, 2), ocrMs = timer.ElapsedMilliseconds, options = options.Select(o => new { o.Raw, o.Text, ok = o.Ok, score = Math.Round(o.Score, 2) }) });
            // Nothing recognised: what was read before must not be taken for what is on the screen now.
            if (seen) for (; unproven > 0; unproven--) ConfirmUnread();
            // Others without a reroll: the last ones were confirmed and the next reveal is open.
            if (_over > 1 && !_session.MayDiffer && _session.Differs(options)) ConfirmOver();
            _omenOpen = false;
            if (seen || open) { _session.Read(options); _wellOpen = true; } else _session.Drop();
            if (_early >= 0 && _session.Pick(_early)) Log(new { type = "pick", slot = _session.Slot, row = _early + 1, mod = options[_early].Text, early = true });
            (_shown, _shownFor) = (true, layout);
            Draw(new(request, read == 3 ? $"Reveal {_session.Slot}/4" : $"Not all read: press {Settings.Name(_settings.ReadAgain)}",
                options.Select(o => !o.Ok ? new Tag("?", "not recognized", false) : new Tag("…", _pricer.Running ? "loading price" : "prices unavailable", false)).ToArray(), read == 0 || !_pricer.Running));
            _reroll = reroll;
            // The same options again: no second live search.
            if (trigger == "reroll" && _answered is { } known && known.Options == Question(options, reroll) && known.Answer.LockedUntil is null) { Draw(known.Answer); _pricer.Busy(); return; }
            // An option that was not read must not hold back the prices of the others.
            if (read > 0) AskPrices(options, reroll);
        }
        catch (Exception error) { Log(new { type = "error", message = error.ToString() }); }
        finally { if (_readingFor == request) (_readingFor, _keyAsked) = (-1, false); }
    }

    /// <summary>The game's window. Whoever has gone to another program right after the click gets the look at the options on coming back. null: no longer wanted.</summary>
    private async Task<Layout?> InFront(int request)
    {
        for (var until = Clock.Now + Forgotten; request == _request && Clock.Now < until; await Clock.Delay(ReturnMs))
        {
            if (Native.GameInFront() is { } client) return new(client, _place);
            while (request == _request && Clock.Now < until && Native.GameInFront() is null) await Clock.Delay(250);
        }
        return null;
    }

    private void ShowPrices(PriceAnswer answer)
    {
        if (answer.Id != _request || _shownFor is null) return;
        if (!_shown)
        {
            if (!answer.Omen || !OmenDue || !_wellOpen) return;
            if (!answer.Tags.Any(t => t.Best)) { Log(new { type = "prices", answer.Header, answer.Tags, shown = false }); return; }
            // A line about a pause may stand there.
            Clear();
            // The Well may have moved since the question.
            (_shown, _shownFor, _omenOpen) = (true, new(Native.GameInFront() ?? _shownFor.Client, _place), false);
        }
        // Written before the price program ended, received after it.
        if (_stopped && !answer.Final) return;
        Draw(answer);
        if (answer is { Final: true, Omen: false }) _answered = (_asked, answer);
        if (answer.Final) Log(new { type = "prices", answer.Header, answer.Tags, answer.Retry });
    }

    private void Log(object entry) => Quietly(() => File.AppendAllText(Path.Combine(_folder, "overlay-log.jsonl"),
        JsonSerializer.Serialize(new { at = Clock.Now.ToString("yyyy-MM-ddTHH:mm:ss.fff"), entry }, Program.Json) + "\n"));
    /// <summary>A full disk or a file in use must not stop the overlay in the middle of a Heart.</summary>
    private static void Quietly(Action write)
    {
        try { write(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Runtime.InteropServices.ExternalException) { /* goes on without the file */ }
    }

    protected override void ExitThreadCore() { _hover.Dispose(); _focus.Stop(); _countdown.Stop(); _updateCheck.Stop(); _pricer.Dispose(); _icon.Visible = false; _icon.Dispose(); _listener.DestroyHandle(); base.ExitThreadCore(); }

    /// <summary>Invisible window that receives mouse releases and the two hotkeys.</summary>
    private sealed class Listener : NativeWindow
    {
        private readonly Action<Point> _click;
        private readonly Action<int> _key;
        public Listener(Action<Point> click, Action<int> key) { (_click, _key) = (click, key); CreateHandle(new CreateParams()); Native.ListenToMouse(Handle); }
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WmInput && Native.IsLeftRelease(m.LParam)) _click(Cursor.Position);
            else if (m.Msg == Native.WmHotkey) _key((int)m.WParam);
            base.WndProc(ref m);
        }
    }
}
