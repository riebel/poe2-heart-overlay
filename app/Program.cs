using System.Text.Encodings.Web;
using System.Text.Json;

namespace HeartOverlay;

internal static class Program
{
    private static string DataPath => Path.Combine(AppContext.BaseDirectory, "data", "desecrated-mods.json");

    [STAThread]
    private static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var catalog = new ModCatalog(DataPath);
        if (args is ["--check-hover", var log, var report]) return HoverChecks.Run(catalog, log, report);
        if (args is ["--check", var folder, var output]) return Checks.Run(catalog, folder, output);
        if (args is ["--preview", var image, var target]) return Checks.Preview(catalog, image, target);
        if (args is ["--draw", var answers, var well, var drawn]) return Checks.Draw(answers, well, drawn);
        if (args is ["--settings", var window]) return Checks.SettingsWindow(window);
        if (args is ["--places", var empty]) return Checks.Places(empty);
        if (args is ["--show", var panel, var shot]) return Checks.Show(catalog, panel, shot);
        if (args is ["--price", var slot, var source, var result, var taken]) return Checks.Price(catalog, int.Parse(slot), source, result, taken);
        if (args is ["--replace", var old]) return Updates.Replace(old);
        using var single = new Mutex(true, Updates.InstanceName, out var first);
        if (!first) { MessageBox.Show("The Heart Overlay is already running. Its icon is next to the clock.", "Heart Overlay"); return 1; }
        // The three options burn in one after the other: 700 ms after the click the third one had not even started.
        var delay = Number(args, "--delay", 2000, 0, 5000);
        Application.Run(new OverlayApp(new OptionReader(catalog), delay, Number(args, "--slot", 1, 1, 4), args.Contains("--updated")));
        return 0;
    }

    private static int Number(string[] args, string name, int fallback, int min, int max)
    {
        var at = Array.IndexOf(args, name);
        return at >= 0 && at + 1 < args.Length && int.TryParse(args[at + 1], out var value) ? Math.Clamp(value, min, max) : fallback;
    }

    public static readonly JsonSerializerOptions Json = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
}
