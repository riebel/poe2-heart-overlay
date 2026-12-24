using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace HeartOverlay;

/// <summary>LockedUntil: no live searches until then (Unix milliseconds), because GGG refuses them or, with Rest, to avoid that. Resumes: this answer is completed by itself afterwards.
/// Reroll: the omen's button gets the frame, no option does.</summary>
internal sealed record PriceAnswer(int Id, string Header, Tag[] Tags, bool Final, bool Omen = false, double? LockedUntil = null, bool Resumes = false, bool Reroll = false, bool Rest = false)
{
    /// <summary>The line above the header, or null without a pause.</summary>
    public string? Pause(DateTimeOffset now) => Countdown(LockedUntil, now, Rest)
        ?? (Resumes && LockedUntil is { } until && until > now.AddMinutes(-1).ToUnixTimeMilliseconds() ? $"{(Rest ? "Break" : "Lock")} over · searching soon" : null);

    public static string? Countdown(double? until, DateTimeOffset now, bool rest)
    {
        if (until is not { } end) return null;
        var left = DateTimeOffset.FromUnixTimeMilliseconds((long)end) - now;
        return left > TimeSpan.Zero ? $"{(rest ? "Short break" : "Live search locked")} · {(int)left.TotalMinutes}:{left.Seconds:00} left" : null;
    }
}

/// <summary>A warning at the Well before a reveal: live searches are paused or nearly used up. Empty: nothing to say.</summary>
internal sealed record Notice(double? LockedUntil = null, string? Text = null, bool Rest = false, bool Away = false)
{
    public string? Line(DateTimeOffset now) => PriceAnswer.Countdown(LockedUntil, now, Rest) ?? Text;
}

/// <summary>The price side in TypeScript (prices/src/overlay.ts), talked to with one JSON object per line.</summary>
internal sealed class Pricer : IDisposable
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
    private readonly Process? _process;
    private bool _closing;

    /// <summary>Both are raised on the thread that created the Pricer when it has a message loop.</summary>
    public event Action<PriceAnswer>? Answered;
    public event Action<Notice>? Noticed;
    public event Action<string>? StatusChanged;
    /// <summary>The price program has ended by itself: no answer comes any more.</summary>
    public event Action? Stopped;
    public event Action<string>? Logged;
    public bool Running => _process is { HasExited: false };

    public Pricer(bool background = true)
    {
        var context = SynchronizationContext.Current;
        void Raise(Action action) { if (context is null) action(); else context.Post(_ => action(), null); }
        if (FindScript() is not var (node, script)) { Raise(() => StatusChanged?.Invoke("no prices: files are missing, please install again")); return; }
        var start = new ProcessStartInfo(node) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
            StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        start.ArgumentList.Add(script);
        start.Environment["HEART_DATA_DIR"] = Folders.Data;
        if (!background) start.ArgumentList.Add("--no-table");
        var process = new Process { StartInfo = start, EnableRaisingEvents = true };
        process.OutputDataReceived += (_, e) => { if (e.Data is { } line) Raise(() => Receive(line)); };
        process.ErrorDataReceived += (_, e) => { if (e.Data is { } line) Raise(() => Logged?.Invoke(line)); };
        process.Exited += (_, _) => Raise(() => { if (_closing) return; StatusChanged?.Invoke("prices stopped, please restart the overlay"); Stopped?.Invoke(); });
        try { process.Start(); }
        catch (System.ComponentModel.Win32Exception) { Raise(() => StatusChanged?.Invoke("no prices: the price program did not start")); return; }
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        _process = process;
    }

    /// <summary>The release brings its own Node.js next to the script; during development the installed one runs the last build.</summary>
    private static (string Node, string Script)? FindScript()
    {
        var own = Path.Combine(AppContext.BaseDirectory, "prices");
        if (File.Exists(Path.Combine(own, "overlay.mjs"))) return (Path.Combine(own, "node.exe"), Path.Combine(own, "overlay.mjs"));
        for (var folder = new DirectoryInfo(AppContext.BaseDirectory); folder is not null; folder = folder.Parent)
        {
            var script = Path.Combine(folder.FullName, "prices", "dist", "overlay.mjs");
            if (File.Exists(script)) return ("node", script);
        }
        return null;
    }

    private void Receive(string line)
    {
        try
        {
            using var message = JsonDocument.Parse(line);
            var type = message.RootElement.GetProperty("type").GetString();
            if (type == "prices") Answered?.Invoke(message.RootElement.Deserialize<PriceAnswer>(Web)!);
            else if (type == "notice") Noticed?.Invoke(message.RootElement.Deserialize<Notice>(Web)!);
            else StatusChanged?.Invoke(message.RootElement.GetProperty("text").GetString()!);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException) { Logged?.Invoke($"Unreadable answer: {line}"); }
    }

    /// <summary>The game's log tells the area the player is in.</summary>
    public void GameLog(string path) => Send(new { type = "gamelog", path });
    public void Busy() => Send(new { type = "busy" });
    public void Done() => Send(new { type = "done" });
    public void Taken(IEnumerable<(int Slot, string Text)> taken) => Send(new { type = "taken", taken = taken.Select(t => new { slot = t.Slot, text = t.Text }) });
    public void Ask(int id, int slot, IEnumerable<(int Slot, string Text)> taken, IEnumerable<string> options) =>
        Send(new { type = "options", id, slot, taken = taken.Select(t => new { slot = t.Slot, text = t.Text }), options });

    public void AskOmen(int id, IEnumerable<(int Slot, string Text)> taken) => Send(new { type = "omen", id, taken = taken.Select(t => new { slot = t.Slot, text = t.Text }) });

    private void Send(object message)
    {
        if (!Running) return;
        try { _process!.StandardInput.WriteLine(JsonSerializer.Serialize(message)); _process.StandardInput.Flush(); }
        catch (IOException error) { Logged?.Invoke(error.Message); }
    }

    /// <summary>Closing the input ends the other side; it finishes writing its files first.</summary>
    public void Dispose()
    {
        if (_process is null) return;
        _closing = true;
        try { _process.StandardInput.Close(); if (!_process.WaitForExit(5000)) _process.Kill(); }
        catch (Exception error) when (error is IOException or InvalidOperationException) { /* already gone */ }
        _process.Dispose();
    }
}
