using System.Text.RegularExpressions;

namespace HeartOverlay;

/// <summary>The player's own keys for the windows beside the Well, from the game's settings file. Nothing else in the file is kept.</summary>
internal static class GameKeys
{
    /// <summary>Windows at the left or right edge, which push the Well aside, and the key that closes them all.</summary>
    private static readonly string[] Names = ["open_inventory_panel", "open_character_panel", "open_skill_panel", "open_social_panel", "open_cosmetics_inventory", "open_challenges_panel", "close_panels"];
    /// <summary>I and C, as the game comes.</summary>
    private static readonly int[] Usual = [0x49, 0x43];
    private static string FilePath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "My Games", "Path of Exile 2", "poe2_production_Config.ini");

    public static int[] Find()
    {
        try { return Read(File.ReadLines(FilePath)); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return Usual; }
    }
    /// <summary>There is one section for each way to walk; the keys of both count. A second number is the key held with it. Mouse buttons are left out: their clicks are seen anyway.</summary>
    public static int[] Read(IEnumerable<string> lines)
    {
        int[] keys = [.. lines.Select(line => Regex.Match(line, @"^(\w+)=(\d{1,3})(?: \d+)?\s*$")).Where(m => m.Success && Names.Contains(m.Groups[1].Value)).Select(m => int.Parse(m.Groups[2].Value)).Where(key => key is >= 8 and < 255).Distinct().Take(20)];
        return keys.Length > 0 ? keys : Usual;
    }
}
