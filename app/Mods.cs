using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HeartOverlay;

/// <summary>One option as read from the screen. Id is null when no known modifier is close enough.</summary>
internal sealed record ModMatch(string Raw, string? Id, string Text, double[] Values, double Score)
{
    public bool Ok => Id is not null;
    /// <summary>Below this it is some other text on the screen, such as the chat: it is forgotten at once.</summary>
    public const double LeastScore = 0.5;
    public bool Likely => Score >= LeastScore;
}

/// <summary>Maps OCR text to the closed list of desecrated modifiers, so single misread letters do not matter.</summary>
internal sealed partial class ModCatalog
{
    private const double MinScore = 0.85;
    private readonly List<(string Id, string Display, string Key)> _entries = [];

    private sealed record Entry(string id, string text);

    // Whole tokens only: OCR turns "Minions" into "MIN10Ns", which is no number.
    [GeneratedRegex(@"(?<![A-Za-z0-9])[+-]?\d+(?:[.,]\d+)?(?![A-Za-z0-9])")] private static partial Regex Number();
    [GeneratedRegex(@"\[(?:[^\][|]*\|)?([^\][|]*)\]")] private static partial Regex Markup();
    [GeneratedRegex(@"\s*\((?:Local|Jewel)\)$")] private static partial Regex Suffix();
    [GeneratedRegex(@"\s+")] private static partial Regex Spaces();
    // OCR reads the percent sign of the game font as "0/0" or "0/6" at times: "9%" becomes "90/0". No modifier contains a slash.
    [GeneratedRegex(@"[0Oo]/[0Oo6]")] private static partial Regex SplitPercent();

    public ModCatalog(string path)
    {
        var seen = new HashSet<string>();
        foreach (var entry in JsonSerializer.Deserialize<Entry[]>(File.ReadAllText(path))!)
        {
            var text = Spaces().Replace(Suffix().Replace(Markup().Replace(entry.text, "$1"), ""), " ").Trim();
            Add(entry.id, text);
            // The catalog lists one direction only, the game shows either.
            foreach (var (a, b) in new[] { ("increased", "reduced"), ("reduced", "increased"), ("more", "less"), ("less", "more") })
            {
                var flipped = Regex.Replace(text, $@"\b{a}\b", b);
                if (flipped != text) Add(entry.id, flipped);
            }
        }
        void Add(string id, string text) { var key = Key(text); if (seen.Add(key)) _entries.Add((id, text, key)); }
    }

    private static string Key(string text) => Spaces().Replace(Number().Replace(text, "#"), " ").Trim().ToLowerInvariant().Replace("+#", "#");

    public ModMatch Match(string raw)
    {
        raw = Spaces().Replace(SplitPercent().Replace(raw, "%"), " ").Trim();
        var key = Key(raw);
        var best = (Score: 0.0, Index: -1);
        for (var i = 0; i < _entries.Count && key.Length > 0; i++)
        {
            var other = _entries[i].Key;
            var length = Math.Max(key.Length, other.Length);
            if (1 - (double)Math.Abs(key.Length - other.Length) / length <= best.Score) continue;
            var score = 1 - (double)Distance(key, other) / length;
            if (score > best.Score) best = (score, i);
        }
        var values = Number().Matches(raw).Select(m => double.Parse(m.Value.Replace(',', '.'), CultureInfo.InvariantCulture)).ToArray();
        if (best.Score < ModMatch.LeastScore) return new("", null, "", [], best.Score);
        if (best.Index < 0 || best.Score < MinScore) return new(raw, null, raw, values, best.Score);
        var (id, display, _) = _entries[best.Index];
        // A missing or extra number means the roll was not read: never guess it.
        if (display.Count(c => c == '#') + Number().Matches(display).Count != values.Length) return new(raw, null, raw, values, best.Score);
        return new(raw, id, Fill(display, values), values, best.Score);
    }

    private static string Fill(string display, double[] values)
    {
        var next = 0;
        return Regex.Replace(display, @"\+?#|(?<![A-Za-z0-9])\d+(?:\.\d+)?(?![A-Za-z0-9])", m => (m.Value.StartsWith('+') ? "+" : "") + values[next++].ToString(CultureInfo.InvariantCulture));
    }

    private static int Distance(string a, string b)
    {
        var row = new int[b.Length + 1];
        for (var j = 0; j <= b.Length; j++) row[j] = j;
        for (var i = 1; i <= a.Length; i++)
        {
            var diagonal = row[0];
            row[0] = i;
            for (var j = 1; j <= b.Length; j++)
            {
                var above = row[j];
                row[j] = Math.Min(Math.Min(row[j], row[j - 1]) + 1, diagonal + (a[i - 1] == b[j - 1] ? 0 : 1));
                diagonal = above;
            }
        }
        return row[b.Length];
    }
}
