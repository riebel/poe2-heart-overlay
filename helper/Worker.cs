using System.Diagnostics;
using System.Text;

namespace HeartHelper;

/// <summary>One run of the search program. Closing its input ends it: it gives its combination back to the server first.</summary>
internal sealed class Worker : IDisposable
{
    /// <summary>For the last word to the server.</summary>
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(6);
    private const long MostLog = 1_000_000;
    public static string Data { get; } = Path.Combine(AppContext.BaseDirectory, "data");
    public static string LogPath { get; } = Path.Combine(Data, "helper.log");
    private readonly Process _process;
    private readonly bool _started;
    private DateTime _killAt = DateTime.MaxValue;
    public string Status { get; private set; } = "Starting";
    public bool Stopping { get; private set; }

    public Worker()
    {
        Directory.CreateDirectory(Data);
        if (File.Exists(LogPath) && new FileInfo(LogPath).Length > MostLog) File.Move(LogPath, LogPath + ".old", true);
        var start = new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory, "node.exe")) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8, ArgumentList = { Path.Combine(AppContext.BaseDirectory, "helper.mjs") } };
        start.Environment["HEART_DATA_DIR"] = Data;
        _process = new() { StartInfo = start };
        _process.OutputDataReceived += (_, e) => { if (e.Data is { } line) { if (line != Status) Log(line); Status = line; } };
        _process.ErrorDataReceived += (_, e) => { if (e.Data is { } line) Log(line); };
        try { _started = _process.Start(); }
        catch (System.ComponentModel.Win32Exception error) { Log(error.Message); return; }
        _process.BeginOutputReadLine();
        _process.BeginErrorReadLine();
    }

    /// <summary>Asked every second, so it also ends one that does not stop by itself.</summary>
    public bool Ended
    {
        get
        {
            if (!_started || _process.HasExited) return true;
            if (DateTime.Now >= _killAt) _process.Kill();
            return false;
        }
    }

    public void Stop()
    {
        if (Stopping) return;
        (Stopping, _killAt) = (true, DateTime.Now + Patience);
        try { if (_started) _process.StandardInput.Close(); }
        catch (IOException) { /* already gone */ }
    }

    private static readonly Lock Writing = new();
    private static void Log(string text)
    {
        lock (Writing)
            try { File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {text}{Environment.NewLine}"); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* goes on without the line */ }
    }

    public void Dispose()
    {
        if (_started && !_process.WaitForExit(Patience)) _process.Kill();
        _process.Dispose();
    }
}
