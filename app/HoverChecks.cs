using System.Text.Json;
using System.Text.RegularExpressions;

namespace HeartOverlay;

internal static class HoverChecks
{
    internal static bool Placement()
    {
        foreach (var area in new Rectangle[] { new(0, 0, 3840, 2100), new(-3840, 0, 3840, 2088), new(3840, 72, 3840, 2088), new(60, -1080, 1860, 1080) })
        {
            foreach (var anchor in new Point[] { new(area.Right - 100, area.Bottom - 180), new(area.Left - 30, area.Top - 20) })
            {
                var menu = new Rectangle(anchor, new Size(218, 228));
                var fitted = new Rectangle(TrayMenu.Fit(menu, area, 6), menu.Size);
                if (!Rectangle.Inflate(area, -6, -6).Contains(fitted)) return false;
            }
        }
        var game = new Rectangle(0, 0, 3840, 2160);
        return HoverPrices.Capture(game, new(3713, 1596)).Contains(new Rectangle(2473, 913, 1351, 644))
            && HoverPrices.Capture(game, new(127, 1596)).Contains(new Rectangle(16, 913, 1351, 644))
            && HoverPrices.Scale(2160, 0) == 1;
    }

    internal static bool Match()
    {
        string[] mods = ["8% increased Skill Speed", "Gain 1 Rage on Melee Hit", "3% increased Cast Speed", "Gain 9% of Damage as Extra Fire Damage"];
        var h = new HeartHistory.Heart("2026-01-02T03:04:05", mods, "Reforge", "10c");
        var newer = h with { At = "2026-01-02T04:05:06", Advice = "List for 5 div · quick 4 div" };
        using var sample = new StringReader(JsonSerializer.Serialize(new { at = newer.At,
            entry = new { type = "confirm", slot = 4, mods, estimate = newer.Estimate, advice = newer.Advice } }));
        var saved = HeartHistory.ReadHearts(sample).Single();
        if (saved.Advice != newer.Advice || !saved.Mods.SequenceEqual(mods) || saved.Estimate != newer.Estimate) return false;
        var book = new SavedPrices([h, newer]);
        string text = string.Join("\n", mods.Reverse());
        return book.Find("Limited to: 1\n" + text) == newer && book.Find(text.Replace("Skill Speed", "Skill\nSpeed")) == newer &&
            book.Find(text.Replace("Skill Speed", "Skill Speed while moving")) is null && book.Find(text) == newer && book.Find(text.Replace("9%", "19%")) is null &&
            book.Find(text.Replace("8%", "18%")) is null && book.Find(text.Replace("3%", "2%")) is null && book.Find(text + "\nCorrupted") is null &&
            book.Find(string.Join("\n", mods.Skip(1))) is null && SavedPrices.Price(h) == "10c  ·  check price" &&
            SavedPrices.Price(h with { Advice = "Keep · near limit" }) == "10c  ·  Keep · near limit" &&
            SavedPrices.Price(newer) == "List for 5 div" && !SavedPrices.Title("The Well of Souls") && SavedPrices.Title("HEART OF THE WELL");
    }

    // Test the same Windows recognizer on synthetic tooltips without printing any item or log text.
    public static int Run(ModCatalog catalog, string log, string output)
    {
        using var input = File.OpenText(log);
        var all = HeartHistory.ReadHearts(input).ToArray();
        var prices = new SavedPrices(all);
        var reader = new OptionReader(catalog);
        int matched = 0, rejected = 0, recognized = 0, wrong = 0;
        using var font = new Font("Segoe UI", 24, FontStyle.Regular, GraphicsUnit.Pixel);
        using var centered = new StringFormat { Alignment = StringAlignment.Center };
        foreach (var heart in all)
        {
            var body = string.Join("\n", heart.Mods.Reverse());
            if (prices.Find(body) == heart) matched++;
            if (prices.Find(Regex.Replace(body, @"\d+", "999")) is null) rejected++;
            using var picture = new Bitmap(1120, 420);
            using var g = Graphics.FromImage(picture);
            g.Clear(Color.Black);
            g.DrawString("Heart of the Well", font, Brushes.Gold, 560, 35, centered);
            int y = 110;
            foreach (var mod in heart.Mods.Reverse())
            {
                g.DrawString(mod, font, Brushes.LightBlue, new Rectangle(80, y, 960, 62), centered);
                y += 67;
            }
            var hit = Task.Run(() => reader.TooltipAsync(picture, prices)).Result;
            if (hit is not null) { if (hit.Value.Heart == heart) recognized++; else wrong++; }
        }
        File.WriteAllText(output, JsonSerializer.Serialize(new { total = all.Length, matched, rejected, recognized, wrong }));
        return Match() && all.Length > 0 && matched == all.Length && rejected == all.Length && recognized > 0 && wrong == 0 ? 0 : 1;
    }
}
