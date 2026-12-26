using System.Text.Json;

namespace HeartOverlay;

/// <summary>Read confirmed Hearts for hover prices, including older logs with separate picks and prices.</summary>
internal static class HeartHistory
{
    internal sealed record Heart(string At, string[] Mods, string Advice, string Estimate = "");

    internal static IEnumerable<Heart> ReadHearts(TextReader log)
    {
        var mods = new List<string>();
        var picked = "";
        int index = -1;
        string[] advice = [], estimates = [];
        while (log.ReadLine() is { } line)
        {
            Heart? heart = null;
            try
            {
                using var doc = JsonDocument.Parse(line);
                var e = doc.RootElement.GetProperty("entry");
                switch (e.GetProperty("type").GetString())
                {
                    case "reset": mods.Clear(); estimates = []; advice = []; picked = ""; break;
                    case "read": estimates = []; advice = []; picked = ""; break;
                    case "prices":
                        estimates = e.GetProperty("Tags").EnumerateArray().Select(t => t.GetProperty("Title").GetString() ?? "").ToArray();
                        advice = e.GetProperty("Tags").EnumerateArray().Select(t =>
                            t.TryGetProperty("Note", out var note) && note.GetString() is { Length: > 0 } text ? text :
                            t.GetProperty("Title").GetString() ?? "").ToArray();
                        break;
                    case "pick":
                        index = e.GetProperty("row").GetInt32() - 1;
                        picked = e.GetProperty("mod").GetString() ?? "";
                        break;
                    case "confirm":
                        int slot = e.GetProperty("slot").GetInt32();
                        if (slot == 1) mods.Clear();
                        if (mods.Count == slot - 1 && picked.Length > 0) mods.Add(picked);
                        if (slot == 4 && doc.RootElement.GetProperty("at").GetString() is { Length: >= 19 } at)
                        {
                            if (e.TryGetProperty("mods", out var confirmed) && confirmed.GetArrayLength() == 4)
                            {
                                var estimate = e.TryGetProperty("estimate", out var price) ? price.GetString() ?? "" : "";
                                var note = e.TryGetProperty("advice", out var hint) ? hint.GetString() : null;
                                heart = new(at, [.. confirmed.EnumerateArray().Select(m => m.GetString() ?? "")], note ?? estimate, estimate);
                            }
                            else if (mods.Count == 4) heart = new(at, [.. mods], advice.ElementAtOrDefault(index) ?? "", estimates.ElementAtOrDefault(index) ?? "");
                        }
                        picked = "";
                        break;
                }
            }
            catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException) { continue; }
            if (heart is not null) yield return heart;
        }
    }
}
