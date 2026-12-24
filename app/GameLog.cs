using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace HeartOverlay;

/// <summary>Finds the game's own log file (logs/Client.txt) from what the launchers have noted down. The game itself is not asked.</summary>
internal static class GameLog
{
    private const string Game = "Path of Exile 2";

    /// <summary>The log in the folder the user chose, otherwise the most recently used one of all installations. Null: none found.</summary>
    public static string? Find(string chosen = "") => InFolder(chosen) ?? Newest(Folders());

    public static string? Newest(IEnumerable<string> folders) => folders.Select(InFolder).OfType<string>().Distinct(StringComparer.OrdinalIgnoreCase).MaxBy(File.GetLastWriteTimeUtc);

    /// <summary>Takes the game's folder and also its folder "logs".</summary>
    public static string? InFolder(string folder)
    {
        if (folder.Length == 0) return null;
        try { return new[] { Path.Combine(folder, "logs", "Client.txt"), Path.Combine(folder, "Client.txt") }.FirstOrDefault(File.Exists) is { } path ? Path.GetFullPath(path) : null; }
        catch (Exception error) when (error is ArgumentException or NotSupportedException or IOException) { return null; }
    }

    private static IEnumerable<string> Folders() => new[] { Launcher, Steam, Epic, Usual }.SelectMany(source =>
    {
        // One damaged entry must not hide the other installations.
        try { return source().ToArray(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException or JsonException) { return []; }
    });

    /// <summary>The launcher of Grinding Gear Games.</summary>
    private static IEnumerable<string> Launcher()
    {
        using var games = Registry.CurrentUser.OpenSubKey(@"Software\GrindingGearGames");
        foreach (var name in games?.GetSubKeyNames().Where(n => n.StartsWith(Game, StringComparison.OrdinalIgnoreCase)) ?? [])
        {
            using var game = games!.OpenSubKey(name);
            if (game?.GetValue("InstallLocation") is string folder) yield return folder;
        }
    }

    private static IEnumerable<string> Steam()
    {
        string?[] places = [Registry.GetValue(@"HKEY_CURRENT_USER\Software\Valve\Steam", "SteamPath", null) as string,
            Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath", null) as string];
        foreach (var steam in places.OfType<string>())
        {
            var list = Path.Combine(steam, "steamapps", "libraryfolders.vdf");
            foreach (var library in File.Exists(list) ? SteamLibraries(File.ReadAllText(list)).Prepend(steam) : [steam]) yield return Path.Combine(library, "steamapps", "common", Game);
        }
    }
    /// <summary>Steam keeps games on several drives and lists the folders in libraryfolders.vdf.</summary>
    public static IEnumerable<string> SteamLibraries(string list) => Regex.Matches(list, "\"path\"\\s+\"([^\"]+)\"").Select(m => m.Groups[1].Value.Replace(@"\\", @"\"));

    private static IEnumerable<string> Epic()
    {
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Epic", "EpicGamesLauncher", "Data", "Manifests");
        return Directory.Exists(folder) ? Directory.EnumerateFiles(folder, "*.item").Select(Read).OfType<string>().Select(EpicFolder).OfType<string>() : [];
    }
    private static string? Read(string file) { try { return File.ReadAllText(file); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; } }
    /// <summary>Null for another game and for a file that is no such manifest.</summary>
    public static string? EpicFolder(string manifest)
    {
        try
        {
            using var item = JsonDocument.Parse(manifest);
            string? Text(string name) => item.RootElement.ValueKind == JsonValueKind.Object && item.RootElement.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
            return Text("DisplayName")?.StartsWith(Game, StringComparison.OrdinalIgnoreCase) == true ? Text("InstallLocation") : null;
        }
        // The second one comes from half a character in a text.
        catch (Exception error) when (error is JsonException or InvalidOperationException) { return null; }
    }

    private static IEnumerable<string> Usual()
    {
        var programs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Grinding Gear Games");
        return [Path.Combine(programs, Game), Path.Combine(programs, Game + " - poe2_production")];
    }
}
