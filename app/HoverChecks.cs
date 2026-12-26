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
            // Room for the longest modifier, about 1820 pixels wide.
            && HoverPrices.Capture(game, new(3713, 1596)).Contains(new Rectangle(1830, 913, 1820, 644))
            && HoverPrices.Capture(game, new(127, 1596)).Contains(new Rectangle(190, 913, 1820, 644))
            && HoverPrices.Capture(game, new(2555, 1596)).Contains(new Rectangle(1645, 913, 1820, 644))
            && HoverPrices.Scale(2160, 0) == 1 && AtWell();
    }

    // Wherever the tooltip opens, the label must not cover the title, the options or their prices.
    private static bool AtWell()
    {
        foreach (var game in new Rectangle[] { new(0, 0, 3840, 2160), new(-1920, 40, 1920, 1080), new(0, 0, 3440, 1440) })
            for (var place = 0; place < Layout.Places; place++)
                for (var (x, y) = (0, 0); y < 2100; (x, y) = x < game.Width ? (x + 60, y) : (0, y + 30))
                {
                    double s = game.Height / 2160.0;
                    var well = new Layout(game, place);
                    Rectangle[] clear = [well.Titles, OverlayWindow.Area(well)];
                    var size = new Size((int)(438 * s), (int)(120 * s));
                    var title = new Point(game.Left + x, game.Top + (int)(y * s));
                    var label = new Rectangle(HoverPrices.Place(game, title, size, clear), size);
                    if (!game.Contains(label) || clear.Any(label.IntersectsWith)) return false;
                    // Away from the Well it stays beside the tooltip.
                    if (HoverPrices.Place(game, title, size, []).Y != Math.Min(title.Y, game.Bottom - size.Height)) return false;
                }
        return true;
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
        return book.Find("Limited to: 1\n" + text) == newer && book.Find(text.Replace("Skill Speed", "Skill\nSpeed")) == newer && book.Find(text.Replace("9%", "90/6")) == newer &&
            book.Find(text.Replace("Skill Speed", "Skill Speed while moving")) is null && book.Find(text) == newer && book.Find(text.Replace("9%", "19%")) is null &&
            book.Find(text.Replace("8%", "18%")) is null && book.Find(text.Replace("3%", "2%")) is null && book.Find(text + "\nCorrupted") is null &&
            book.Find(string.Join("\n", mods.Skip(1))) is null && SavedPrices.Price(h) == "10c  ·  check price" &&
            SavedPrices.Price(h with { Advice = "Keep · near limit" }) == "10c  ·  Keep · near limit" &&
            SavedPrices.Price(newer) == "List for 5 div" && !SavedPrices.Title("The Well of Souls") && SavedPrices.Title("HEART OF THE WELL");
    }

    // Similar brightness in the background and letters leaves colour as the useful signal.
    internal static async Task<bool> InventoryAsync(OptionReader reader)
    {
        string[] mods = ["1% increased Movement Speed", "Gain 10% of Damage as Extra Cold Damage",
            "Gain 7% of Damage as Extra Chaos Damage", "2% increased Cast Speed"];
        var heart = new HeartHistory.Heart("2026-01-02T03:04:05", mods, "List for 5 div");
        var other = heart with { Mods = mods.Select(m => m.Replace("7%", "9%")).ToArray() };
        var prices = new SavedPrices([heart, other]);
        using var image = new Bitmap(960, 440);
        using var font = new Font("Segoe UI", 30, GraphicsUnit.Pixel);
        using var centered = new StringFormat { Alignment = StringAlignment.Center };
        using var ink = new SolidBrush(Color.FromArgb(136, 136, 255));
        using (var g = Graphics.FromImage(image))
        {
            g.Clear(Color.Black);
            g.DrawString("HEART OF THE WELL", font, Brushes.Orange, 480, 30, centered);
            g.FillRectangle(Brushes.Gray, 0, 100, image.Width, 240);
            for (int i = 0; i < mods.Length; i++)
                g.DrawString(mods[i], font, ink, 480, 115 + i * 55, centered);
        }
        if ((await reader.TooltipAsync(image, prices))?.Heart != heart) return false;
        using (var g = Graphics.FromImage(image))
            g.DrawString("CORRUPTED", font, Brushes.Red, 480, 365, centered);
        return await reader.TooltipAsync(image, prices) is null;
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
