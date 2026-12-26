using System.Text.Json;

namespace HeartOverlay;

/// <summary>What the user can change, kept in settings.json in the data folder. An empty GameFolder means: find it.
/// ReforgeUpTo: maximum value for considering a reforge. Uncertain cases are kept.</summary>
internal sealed record Settings(Keys ReadAgain = Keys.F7, Keys NewHeart = Keys.F8, string GameFolder = "", bool AutoUpdate = true, decimal ReforgeUpTo = 1, bool TellMissing = true, bool HoverPrices = false)
{
    public const int MostDivines = 100;
    /// <summary>Until v0.1.21 the limit was in chaos under the name ReforgeUpTo, 25 by itself, which was one divine then.</summary>
    private const decimal OldChaosPerDivine = 25;
    private static string FilePath => Path.Combine(Folders.Data, "settings.json");
    private static readonly KeysConverter Names = new();
    private sealed record Stored(string? ReadAgain, string? NewHeart, string? GameFolder, bool? AutoUpdate, decimal? ReforgeUpToDivines, bool? TellMissing, decimal? ReforgeUpTo = null, bool? HoverPrices = null);

    /// <summary>A missing or damaged entry falls back to its default.</summary>
    public static Settings Load(string? path = null)
    {
        path ??= FilePath;
        var standard = new Settings();
        try
        {
            if (!File.Exists(path) || JsonSerializer.Deserialize<Stored>(File.ReadAllText(path)) is not { } stored) return standard;
            var loaded = new Settings(Parse(stored.ReadAgain) ?? standard.ReadAgain, Parse(stored.NewHeart) ?? standard.NewHeart, stored.GameFolder ?? "", stored.AutoUpdate ?? true,
                (stored.ReforgeUpToDivines ?? FromChaos(stored.ReforgeUpTo)) is >= 0 and <= MostDivines and var divines ? divines : standard.ReforgeUpTo, stored.TellMissing ?? standard.TellMissing, stored.HoverPrices ?? false);
            return loaded.ReadAgain == loaded.NewHeart ? loaded with { ReadAgain = standard.ReadAgain, NewHeart = standard.NewHeart } : loaded;
        }
        catch (Exception error) when (error is JsonException or IOException or UnauthorizedAccessException) { return standard; }
    }

    /// <summary>A small limit does not become none.</summary>
    private static decimal? FromChaos(decimal? chaos) => chaos is > 0 and <= 1000 ? Math.Max(0.1m, Math.Round(chaos.Value / OldChaosPerDivine, 1)) : chaos;

    public void Save(string? path = null)
    {
        path ??= FilePath;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        // On a full disk the settings from before stay whole.
        File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(new Stored(Name(ReadAgain), Name(NewHeart), GameFolder, AutoUpdate, ReforgeUpTo, TellMissing, HoverPrices: HoverPrices), new JsonSerializerOptions(Program.Json) { WriteIndented = true, DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull }));
        File.Move(path + ".tmp", path, true);
    }

    public static string Name(Keys keys) => Names.ConvertToInvariantString(keys) ?? "";
    private static Keys? Parse(string? name)
    {
        try { return name is { Length: > 0 } && Names.ConvertFromInvariantString(name) is Keys keys && Refusal(keys) is null ? keys : null; }
        catch (Exception error) when (error is FormatException or ArgumentException) { return null; }
    }

    /// <summary>Why a key cannot be used, or null. A hotkey is taken away from the game, so typing in the chat must keep working.</summary>
    public static string? Refusal(Keys keys)
    {
        var key = keys & Keys.KeyCode;
        if (key is Keys.None or Keys.ControlKey or Keys.ShiftKey or Keys.Menu or Keys.LWin or Keys.RWin) return "Press a key, alone or with Ctrl, Alt or Shift.";
        if (keys is (Keys.Alt | Keys.F4) or (Keys.Alt | Keys.Tab)) return "Windows needs this key itself.";
        if (key is >= Keys.F1 and <= Keys.F24 or Keys.Insert or Keys.Home or Keys.End or Keys.PageUp or Keys.PageDown or Keys.Pause or Keys.Scroll) return null;
        if (key is Keys.Escape or Keys.Enter or Keys.Tab or Keys.Back or Keys.Delete or Keys.Capital) return "The game needs this key.";
        return (keys & (Keys.Control | Keys.Alt)) != 0 ? null : "Use this key together with Ctrl or Alt, or take an F key.";
    }

    /// <summary>The modifiers as Windows expects them, without repeats while the key is held.</summary>
    public static uint Modifiers(Keys keys) => 0x4000u | (keys.HasFlag(Keys.Alt) ? 1u : 0) | (keys.HasFlag(Keys.Control) ? 2u : 0) | (keys.HasFlag(Keys.Shift) ? 4u : 0);
}
