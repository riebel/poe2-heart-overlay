using System.Diagnostics;
using System.Text.Json;

namespace HeartOverlay;

/// <summary>
/// Waits for the user's own click on "Reveal", reads the screen exactly once for it and marks an option.
/// Never sends input to the game and never reads the screen without a click or key press.
/// </summary>
internal sealed class OverlayApp : ApplicationContext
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
    private long _drawnSince;
    private PriceAnswer? _current;
    /// <summary>What to warn of while no reveal is shown, and the line on the screen for it.</summary>
    private Notice _notice = new();
    private string? _noticeLine;
    /// <summary>As far as the user's own clicks have shown it.</summary>
    private bool _wellOpen;
    /// <summary>Time for the window to appear after a click.</summary>
    private const int WellDelayMs = 600;
    private readonly string _folder = Folders.Log;
    private int _request;
    private bool _keys, _shown;
    /// <summary>The last complete answer and the options it belongs to.</summary>
    private (string Options, PriceAnswer Answer)? _answered;
    /// <summary>The request whose options are being read, and what the player did in the meantime: the option clicked, or -1, and whether the button followed.</summary>
    private int _readingFor = -1, _early = -1;
    private bool _earlyConfirm;
    private bool Reading => _readingFor == _request;
    private string _asked = "";

    private void Clear() { _shown = false; _current = null; _countdown.Stop(); _noticeLine = null; _window.Hide(); }
    private void Draw(PriceAnswer answer)
    {
        var pause = answer.Pause(DateTimeOffset.Now);
        if (!ReferenceEquals(_current, answer)) _drawnSince = Environment.TickCount64;
        _current = answer;
        var searching = !answer.Final && Environment.TickCount64 - _drawnSince < SpinAtMost.TotalMilliseconds;
        _countdown.Interval = searching ? SpinMs : 1000;
        _countdown.Enabled = searching || pause is not null;
        // From the clock, so that a new answer does not restart the circle.
        _window.Display(_shownFor!, answer.Header, answer.Tags, !answer.Omen, pause, searching ? (int)(Environment.TickCount64 / SpinMs % 8) : -1, answer.Reroll);
    }

    public OverlayApp(OptionReader reader, int delayMs, int slot, bool updated)
    {
        (_reader, _delayMs) = (reader, delayMs);
        Directory.CreateDirectory(_folder);
        _session = slot == 1 ? Restore() : new(slot);
        _listener = new(OnClick, OnKey);
        var menu = new ContextMenuStrip();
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
        if (_session.Slot > 1) _busyAt = DateTime.Now;
        _messages.Enqueue(updated ? new($"Updated to v{Updates.Current}", 6) : new($"Heart Overlay v{Updates.Current} is running", 5, true));
        Updates.CleanUp();
        _icon.DoubleClick += (_, _) => OpenSettings();
        _pricer.Answered += ShowPrices;
        _pricer.Noticed += notice => { _notice = notice; if (notice.Line(DateTimeOffset.Now) is null) _wellOpen = false; Log(new { type = "notice", line = notice.Line(DateTimeOffset.Now) }); };
        _pricer.Stopped += () => { if (_shown && _current is { Final: false } open) Draw(open with { Header = "No prices · please restart the overlay", Tags = [.. open.Tags.Select(t => t.Title == "…" ? new("…", "prices unavailable", false) : t with { Best = false })], Final = true }); };
        _pricer.StatusChanged += text => _icon.Text = $"Heart Overlay · {text}"[..Math.Min(127, text.Length + 16)];
        _pricer.Logged += text => Log(new { type = "prices-log", text });
        _focus.Tick += (_, _) => FollowGame();
        _focus.Start();
        _countdown.Tick += (_, _) => { if (_window.Visible && _shown && _current is { } answer) Draw(answer); };
        _updateCheck.Tick += (_, _) => { _updateCheck.Interval = UpdateCheckMs; _ = LookForUpdate(); };
        _updateCheck.Start();
        FollowGameLog();
        Log(new { type = "start", ocr = _reader.Language, delayMs, slot = _session.Slot, taken = _session.Taken.Select(t => t.Text) });
    }

    /// <summary>Looks for the game's log until there is one, and again when the user chose another folder.</summary>
    private void FollowGameLog()
    {
        var found = GameLog.Find(_settings.GameFolder);
        if (found is null || found == _gameLog) return;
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
            if (!asked) _messages.Enqueue(new($"v{release.Version} is out · right-click the tray icon", 8));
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
        while (!now && !Idle) await Task.Delay(5000);
        // Switched off in the meantime.
        if (!now && !_settings.AutoUpdate) return;
        string program;
        try { program = await Updates.DownloadAsync(release); }
        // A damaged file would be loaded again every hour.
        catch (InvalidDataException) { Updates.Remember(release.Version); throw; }
        Log(new { type = "update-ready", version = release.Version.ToString() });
        while (true)
        {
            while (!now && !Idle) await Task.Delay(5000);
            if (!now && !_settings.AutoUpdate) return;
            _messages.Clear();
            _messageUntil = null;
            _messages.Enqueue(new($"Updating to v{release.Version} · back in a moment", 3));
            // The three seconds, two looks at the game and the fading.
            await Task.Delay(4000);
            // A click on Reveal in the meantime goes first.
            if (now || Idle) break;
        }
        Updates.Start(release, program);
        Log(new { type = "update-start", version = release.Version.ToString() });
        ExitThread();
    }

    /// <summary>Nothing at the Well for two minutes. Options left on the screen count as forgotten after half an hour, like the Heart itself.</summary>
    private bool Idle => _settingsWindow is null && DateTime.Now - _busyAt > (_shown ? TimeSpan.FromMinutes(30) : TimeSpan.FromMinutes(2));

    private static void Open(string page) => Process.Start(new ProcessStartInfo(page) { UseShellExecute = true });

    private void OpenSettings()
    {
        if (_settingsWindow is not null) { _settingsWindow.Activate(); return; }
        using var window = _settingsWindow = new(_settings, IsFree, GameLog.Find);
        try
        {
            if (window.ShowDialog() != DialogResult.OK) return;
            HoldKeys(false);
            _settings = window.Chosen;
            _settings.Save();
            FollowGameLog();
            Log(new { type = "settings", read = Settings.Name(_settings.ReadAgain), reset = Settings.Name(_settings.NewHeart) });
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { MessageBox.Show($"The settings could not be saved: {error.Message}", "Heart Overlay"); }
        finally { _settingsWindow = null; }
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
    private void Save() => Quietly(() => File.WriteAllText(SavedPath, JsonSerializer.Serialize(new Saved(DateTime.Now, [.. _session.Taken.Select(t => t.Text)]), Program.Json)));
    private Session Restore()
    {
        try
        {
            if (File.Exists(SavedPath) && JsonSerializer.Deserialize<Saved>(File.ReadAllText(SavedPath)) is { Taken.Length: < 4 } saved && DateTime.Now - saved.At < TimeSpan.FromMinutes(30))
                return new(saved.Taken.Length + 1, saved.Taken.Select((text, i) => (i + 1, text)));
        }
        catch (Exception error) when (error is JsonException or IOException) { /* start with a new Heart */ }
        return new();
    }

    /// <summary>The hotkeys belong to other programs unless the game is in front; the overlay hides with it and comes back,
    /// for example after a screenshot tool had the focus.</summary>
    private void FollowGame()
    {
        var active = Native.GameInFront() is not null;
        // Always asked, so that an Escape from before the options is not taken for a new one.
        if (Native.EscapePressed() && active) { _wellOpen = false; if (_shown || Reading) Leave(); }
        if (active && (_shown || _wellOpen)) _busyAt = DateTime.Now;
        var ended = _messages.TryPeek(out var first) && (_shown ? first.Greeting : DateTime.Now > _messageUntil);
        if (ended) { _messages.Dequeue(); _messageUntil = null; }
        // The next line waits until this one has faded out.
        var message = active && !_shown && !ended && _messages.TryPeek(out var next) ? next : null;
        if (message is not null) _messageUntil ??= DateTime.Now.AddSeconds(message.Seconds);
        var line = !active || _shown || ended ? null : message?.Text ?? (_wellOpen ? _notice.Line(DateTimeOffset.Now) : null);
        if (line is not null && line != _noticeLine && Native.GameInFront() is { } client)
            if (message is not null) _window.Message(new(client), line); else _window.Display(new(client), "", [], false, line);
        _noticeLine = line;
        var visible = active && (_shown || line is not null);
        // Over another program it must be gone at once.
        if (_window.Visible != visible && !(active && _window.EndMessage())) _window.Visible = visible;
        // The game may have been installed or started for the first time after the overlay.
        if (active && !_keys && _gameLog is null) FollowGameLog();
        HoldKeys(active);
    }

    private void OnClick(Point point)
    {
        if (Native.GameInFront() is not { } client) return;
        var layout = new Layout(client);
        if (layout.Button.Contains(point))
        {
            if (_shown || _wellOpen) _busyAt = DateTime.Now;
            var (slot, taken) = (_session.Slot, _session.AfterConfirm);
            // Chosen and confirmed faster than the options were read. Whether the game took it shows in the next look: then the options are gone.
            if (Reading && _early >= 0)
            {
                if (!_earlyConfirm) { _ = ReadOnce(layout, _delayMs, "click", _early); return; }
                if (_wellOpen) ConfirmUnread();
            }
            // Without a noticed choice this may still be a reveal, so look once instead of guessing. The same after the Well was left.
            if (!_shown || !_session.Confirm()) { _ = ReadOnce(layout, _delayMs, "click"); return; }
            Save();
            _request++;
            Clear();
            _wellOpen = true;
            _pricer.Taken(taken);
            if (slot == 4) _pricer.Done();
            Log(new { type = "confirm", slot });
            // Before the click on the next Reveal is the only moment to use the omen.
            if (slot == 3 && _pricer.Running) { (_shown, _shownFor) = (true, layout); Draw(new(_request, "Omen of Abyssal Echoes · checking", [], false, true)); _pricer.AskOmen(_request, _session.Taken); }
            return;
        }
        if (Reading)
        {
            if (layout.Leaves(point)) Leave();
            else if (layout.RowAt(point) is >= 0 and var early) _early = early;
            return;
        }
        if (!_shown)
        {
            if (_wellOpen) _wellOpen = !layout.Leaves(point);
            else if (_notice.Line(DateTimeOffset.Now) is not null) _ = LookForWell(layout);
            return;
        }
        if (layout.Leaves(point)) { Leave(); return; }
        // Rerolling with the omen needs no key: one read for this click. Without a reroll the same options simply come back.
        if (_session.Options is not null && layout.MayReroll(point)) { _ = ReadOnce(layout, _delayMs, "reroll"); return; }
        var row = layout.RowAt(point);
        if (!_session.Pick(row)) return;
        Log(new { type = "pick", slot = _session.Slot, row = row + 1, mod = _session.Options![row].Text });
    }

    /// <summary>One look at the title's place for one click, only while there is something to warn of. Putting the Heart into the Well is such a click.</summary>
    private async Task LookForWell(Layout layout)
    {
        var request = _request;
        try
        {
            await Task.Delay(WellDelayMs);
            if (request != _request || _shown || _wellOpen || Native.GameInFront() is null) return;
            using var title = Native.Photo(layout.Title);
            if (!await _reader.IsWellAsync(title) || request != _request) return;
            _wellOpen = true;
            Log(new { type = "well-open" });
        }
        catch (Exception error) { Log(new { type = "error", message = error.ToString() }); }
    }

    /// <summary>The Well was closed. The Heart is not forgotten: the key for reading shows its options again.</summary>
    private void Leave() { _request++; _wellOpen = false; Clear(); _pricer.Done(); Log(new { type = "leave", slot = _session.Slot }); }

    private void OnKey(int key)
    {
        // The keys are given back a moment after the game has lost the focus.
        if (Native.GameInFront() is not { } client) return;
        if (key == ResetKey) Reset(); else _ = ReadOnce(new(client), 0, "key");
    }

    private void Reset() { _request++; _session.Reset(); Save(); Clear(); _pricer.Done(); Log(new { type = "reset" }); }

    private void ConfirmUnread()
    {
        Log(new { type = "confirm-unread", slot = _session.Slot });
        _wellOpen = true;
        _session.ConfirmUnread();
        Save();
    }

    /// <summary>confirmed: the option that was clicked and confirmed before the last look was over, or -1.</summary>
    private async Task ReadOnce(Layout layout, int delayMs, string trigger, int confirmed = -1)
    {
        var request = ++_request;
        (_readingFor, _early, _earlyConfirm) = (request, confirmed, confirmed >= 0);
        _busyAt = DateTime.Now;
        Clear();
        _pricer.Busy();
        try
        {
            // Also gives the hidden overlay time to leave the screen before the picture is taken.
            await Task.Delay(Math.Max(delayMs, 60));
            if (request != _request || Native.GameInFront() is null) return;
            using var picture = Native.Photo(layout.Options);
            // In the middle of a fight the same clicks mean nothing.
            using var title = _earlyConfirm && !_wellOpen ? Native.Photo(layout.Title) : null;
            var timer = Stopwatch.StartNew();
            var options = await _reader.ReadAsync(picture);
            if (request != _request) return;
            var read = options.Count(o => o.Ok);
            // A click on this spot outside the Well, or the empty Well: nothing to show. After a key press the user expects an answer.
            if (read == 0 && trigger != "key" && options.All(o => o.Score < 0.5)) { _pricer.Done(); Log(new { type = "read-nothing" }); if (_earlyConfirm && (_wellOpen || (title is not null && await _reader.IsWellAsync(title))) && request == _request) ConfirmUnread(); return; }
            Quietly(() => picture.Save(Path.Combine(_folder, "last-read.png")));
            Log(new { type = "read", trigger, delayMs, ocrMs = timer.ElapsedMilliseconds, options = options.Select(o => new { o.Raw, o.Text, ok = o.Ok, score = Math.Round(o.Score, 2) }) });
            // Nothing recognised: what was read before must not be taken for what is on the screen now.
            if (read > 0 || _wellOpen) { _session.Read(options); _wellOpen = true; } else _session.Drop();
            if (_early >= 0 && _session.Pick(_early)) Log(new { type = "pick", slot = _session.Slot, row = _early + 1, mod = options[_early].Text, early = true });
            (_shown, _shownFor) = (true, layout);
            Draw(new(request, read == 3 ? $"Reveal {_session.Slot}/4 · {_session.Side}" : $"Not all read: press {Settings.Name(_settings.ReadAgain)}",
                options.Select(o => !o.Ok ? new Tag("?", "not recognized", false) : new Tag("…", _pricer.Running ? "loading price" : "prices unavailable", false)).ToArray(), read == 0 || !_pricer.Running));
            var asked = string.Join('|', [$"{_session.Slot}", .. _session.Taken.Select(t => t.Text), .. options.Select(o => o.Text)]);
            // The same options again: no second live search.
            if (trigger == "reroll" && _answered is { } known && known.Options == asked && known.Answer.LockedUntil is null) { Draw(known.Answer); _pricer.Busy(); return; }
            _asked = asked;
            // An option that was not read must not hold back the prices of the others.
            if (read > 0) _pricer.Ask(request, _session.Slot, _session.Taken, options.Select(o => o.Text));
        }
        catch (Exception error) { Log(new { type = "error", message = error.ToString() }); }
        finally { if (_readingFor == request) _readingFor = -1; }
    }

    private void ShowPrices(PriceAnswer answer)
    {
        if (answer.Id != _request || !_shown || _shownFor is null) return;
        Draw(answer);
        // The game may have lost the focus while a live search was running.
        if (Native.GameInFront() is null) _window.Hide();
        if (answer is { Final: true, Omen: false }) _answered = (_asked, answer);
        if (answer.Final) Log(new { type = "prices", answer.Header, answer.Tags });
    }

    private void Log(object entry) => Quietly(() => File.AppendAllText(Path.Combine(_folder, "overlay-log.jsonl"),
        JsonSerializer.Serialize(new { at = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fff"), entry }, Program.Json) + "\n"));
    /// <summary>A full disk or a file in use must not stop the overlay in the middle of a Heart.</summary>
    private static void Quietly(Action write)
    {
        try { write(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Runtime.InteropServices.ExternalException) { /* goes on without the file */ }
    }

    protected override void ExitThreadCore() { _focus.Stop(); _countdown.Stop(); _updateCheck.Stop(); _pricer.Dispose(); _icon.Visible = false; _icon.Dispose(); _listener.DestroyHandle(); base.ExitThreadCore(); }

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
