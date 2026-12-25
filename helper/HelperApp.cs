using System.Diagnostics;
using Microsoft.Win32;

namespace HeartHelper;

/// <summary>
/// The icon next to the clock. Runs the search program (prices/src/helper.ts) while no Path of Exile is running and the user has not paused it.
/// It only looks at the names of running programs and never touches the game.
/// </summary>
internal sealed class HelperApp : ApplicationContext
{
    private const string Name = "Heart Helper", RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    /// <summary>After an error of the search program, or when a new league has begun.</summary>
    private static readonly TimeSpan Again = TimeSpan.FromMinutes(1);
    private readonly string _game;
    /// <summary>The trade site counts the last ten minutes, and nobody knows how often the player has checked prices in the game.</summary>
    private readonly TimeSpan _rest;
    private readonly System.Windows.Forms.Timer _look = new() { Interval = 1000 };
    private readonly NotifyIcon _tray;
    private readonly ToolStripMenuItem _status = new() { Enabled = false }, _pause = new(), _autostart = new("Start with Windows");
    private readonly Icon _on, _off;
    private Worker? _worker;
    private bool _paused;
    private DateTime _notBefore;

    public HelperApp(string game, TimeSpan rest)
    {
        (_game, _rest) = (game, rest);
        _on = Icon.ExtractIcon(Environment.ProcessPath!, 0, SystemInformation.SmallIconSize.Width) ?? SystemIcons.Application;
        _off = Faded(_on);
        var menu = new ContextMenuStrip();
        menu.Items.AddRange([_status, new ToolStripSeparator(), _pause, _autostart]);
        menu.Items.Add("Log", null, (_, _) => { if (File.Exists(Worker.LogPath)) Process.Start(new ProcessStartInfo("notepad.exe") { ArgumentList = { Worker.LogPath } }); });
        menu.Items.Add("Exit", null, (_, _) => ExitThread());
        menu.Opening += (_, _) => _autostart.Checked = Autostart;
        _pause.Click += (_, _) => Toggle();
        _autostart.Click += (_, _) => Autostart = !Autostart;
        _tray = new() { ContextMenuStrip = menu, Icon = _off, Visible = true };
        _tray.DoubleClick += (_, _) => Toggle();
        _look.Tick += (_, _) => Look();
        _look.Start();
        Look();
    }

    private void Toggle() { _paused = !_paused; Look(); }

    private void Look()
    {
        var playing = GameRuns();
        if (playing) _notBefore = DateTime.Now + _rest;
        if (_worker is { Ended: true })
        {
            // Not asked to: it waits before the next try.
            if (!_worker.Stopping && _notBefore < DateTime.Now + Again) _notBefore = DateTime.Now + Again;
            _worker.Dispose();
            _worker = null;
        }
        var wanted = !playing && !_paused && DateTime.Now >= _notBefore;
        if (!wanted) _worker?.Stop();
        else _worker ??= new Worker();
        Show(_paused ? "Paused" : playing ? "Off while you play" : _worker is { Stopping: false } running ? running.Status : $"Starts at {_notBefore:HH:mm:ss}", wanted && _worker is { Stopping: false });
    }

    /// <summary>All of them, also those of Steam and Epic and the first Path of Exile: they share the address and its limits.</summary>
    private bool GameRuns()
    {
        var found = false;
        foreach (var process in Process.GetProcesses()) using (process) found |= process.ProcessName.StartsWith(_game, StringComparison.OrdinalIgnoreCase);
        return found;
    }

    private void Show(string text, bool active)
    {
        _status.Text = text;
        _pause.Text = _paused ? "Resume" : "Pause";
        var (tip, icon) = ($"{Name} · {text}", active ? _on : _off);
        tip = tip[..Math.Min(127, tip.Length)];
        if (_tray.Text != tip) _tray.Text = tip;
        if (_tray.Icon != icon) _tray.Icon = icon;
    }

    private static Icon Faded(Icon icon)
    {
        using var picture = icon.ToBitmap();
        for (var x = 0; x < picture.Width; x++) for (var y = 0; y < picture.Height; y++)
        {
            var c = picture.GetPixel(x, y);
            var grey = (c.R * 3 + c.G * 6 + c.B) / 10;
            picture.SetPixel(x, y, Color.FromArgb(c.A / 2, grey, grey, grey));
        }
        return Icon.FromHandle(picture.GetHicon());
    }

    private static bool Autostart
    {
        get { using var key = Registry.CurrentUser.OpenSubKey(RunKey); return key?.GetValue(Name) is string path && path == Command; }
        set { using var key = Registry.CurrentUser.CreateSubKey(RunKey); if (value) key.SetValue(Name, Command); else key.DeleteValue(Name, false); }
    }
    private static string Command => $"\"{Environment.ProcessPath}\"";

    protected override void ExitThreadCore()
    {
        _look.Stop();
        _worker?.Stop();
        _worker?.Dispose();
        _tray.Dispose();
        base.ExitThreadCore();
    }
}
