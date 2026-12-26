using System.Drawing.Imaging;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace HeartOverlay;

/// <summary>Reads the three options from a picture of the option panel with the OCR built into Windows.</summary>
internal sealed class OptionReader(ModCatalog catalog)
{
    private readonly OcrEngine _engine = OcrEngine.TryCreateFromLanguage(new Language("en-US")) ?? OcrEngine.TryCreateFromUserProfileLanguages()
        ?? throw new InvalidOperationException("Windows has no language pack for text recognition.");
    public string Language => _engine.RecognizerLanguage.LanguageTag;

    /// <summary>Sizes to try on the same picture: at some sizes Windows drops a word, for example a leading "52%".</summary>
    private static readonly double[] Scales = [1, 1.5, 0.75, 2, 3];

    public async Task<ModMatch[]> ReadAsync(Bitmap picture)
    {
        ModMatch[]? options = null;
        foreach (var scale in Scales)
        {
            using var scaled = scale == 1 ? null : new Bitmap(picture, (int)(picture.Width * scale), (int)(picture.Height * scale));
            var read = await ReadOnceAsync(scaled ?? picture);
            options = options?.Zip(read, (old, now) => old.Ok || (!now.Ok && old.Score >= now.Score) ? old : now).ToArray() ?? read;
            // Nothing close to a modifier: the Well is not open or shows no options, other sizes will not help.
            if (options.All(o => o.Ok) || !options.Any(o => o.Likely)) break;
        }
        return options!;
    }

    /// <summary>Where the name of the Well stands in a picture of the title's places: its middle as a share of the width. null: nowhere.</summary>
    public async Task<double?> WellAsync(Bitmap titles)
    {
        // On small screens Windows reads the title only enlarged.
        foreach (var scale in titles.Height >= 60 ? (int[])[1, 2] : [1, 2, 3])
        {
            using var scaled = scale == 1 ? null : new Bitmap(titles, titles.Width * scale, titles.Height * scale);
            foreach (var line in (await RecognizeAsync(scaled ?? titles)).Lines.Where(l => Names(l.Text)))
            {
                // Something else may stand in the same line.
                var words = line.Words.Where(w => Names(w.Text)).DefaultIfEmpty(line.Words[0]).ToArray();
                return (words.Min(w => w.BoundingRect.Left) + words.Max(w => w.BoundingRect.Right)) / 2 / (scaled ?? titles).Width;
            }
        }
        return null;
    }
    /// <summary>One of the two words is enough, as Windows may drop the other. But a "Heart of the Well", for example in a trade, is not the Well.</summary>
    public static bool Names(string text) => string.Concat(text.Where(char.IsLetter)).ToUpperInvariant() is var letters
        && (letters.Contains("SOULS") || (letters.Contains("WELL") && !letters.Contains("HEART") && !letters.Contains("OFTHEWELL")));

    /// <summary>Whether a picture of the place for the omen's reroll button shows it: its two arrows, compared in shades alone.
    /// Measured on 41 pictures of the Well: 0.93 or more with the button, also at 720p, darker or a little beside its place, and less than 0.4 without.</summary>
    public bool Rerolls(Bitmap place) => Likeness(place, Arrows) >= 0.65;
    /// <summary>Whether a picture of the place for the item shows a Heart of the Well, and how much it looks like one: its icon is always the same, whatever it carries.</summary>
    public static bool IsHeart(double likeness) => likeness >= 0.8;
    public double HeartLikeness(Bitmap item) => Likeness(item, Heart);

    /// <summary>1: the same picture, also a little beside its place. 0: nothing in common, or an empty place.</summary>
    private static double Likeness(Bitmap place, double[,] wantedShades)
    {
        const int Beside = 3, Inner = Cells - 2 * Edge;
        var (shades, best) = (Shades(place), 0.0);
        for (var dy = -Beside; dy <= Beside; dy++)
            for (var dx = -Beside; dx <= Beside; dx++)
            {
                double Sum(Func<double, double, double> of) { var sum = 0.0; for (var y = Edge; y < Edge + Inner; y++) for (var x = Edge; x < Edge + Inner; x++) sum += of(shades[y + dy, x + dx], wantedShades[y, x]); return sum; }
                var (seen, known) = (Sum((s, _) => s) / (Inner * Inner), Sum((_, a) => a) / (Inner * Inner));
                var (spread, wanted) = (Sum((s, _) => (s - seen) * (s - seen)), Sum((_, a) => (a - known) * (a - known)));
                // Next to no difference in it is an empty place, whatever pattern the rest forms.
                if (spread < 36 * Inner * Inner) continue;
                best = Math.Max(best, Sum((s, a) => (s - seen) * (a - known)) / Math.Sqrt(spread * wanted));
            }
        return best;
    }
    private const int Cells = 24, Edge = 4;
    private static readonly double[,] Arrows = Known("reroll.png"), Heart = Known("well-heart.png");
    private static double[,] Known(string name)
    {
        using var stream = typeof(OptionReader).Assembly.GetManifestResourceStream(name)!;
        using var picture = new Bitmap(stream);
        return Shades(picture);
    }
    /// <summary>The brightness of a picture in squares, the same number at every size of the game.</summary>
    private static double[,] Shades(Bitmap picture)
    {
        var shades = new double[Cells, Cells];
        for (var y = 0; y < Cells; y++)
            for (var x = 0; x < Cells; x++)
            {
                int left = x * picture.Width / Cells, top = y * picture.Height / Cells, right = Math.Max(left + 1, (x + 1) * picture.Width / Cells), bottom = Math.Max(top + 1, (y + 1) * picture.Height / Cells);
                for (var py = top; py < bottom; py++) for (var px = left; px < right; px++) { var c = picture.GetPixel(px, py); shades[y, x] += (0.299 * c.R + 0.587 * c.G + 0.114 * c.B) / ((right - left) * (bottom - top)); }
            }
        return shades;
    }

    /// <summary>Windows reads one picture at a time and fails on a second one meanwhile: two clicks in a row can ask for both.</summary>
    private readonly SemaphoreSlim _one = new(1);
    public bool Busy => _one.CurrentCount == 0;
    private async Task<OcrResult> RecognizeAsync(Bitmap picture)
    {
        await _one.WaitAsync();
        try { return await RecognizeAloneAsync(picture); }
        finally { _one.Release(); }
    }
    private async Task<OcrResult> RecognizeAloneAsync(Bitmap picture)
    {
        using var stream = new InMemoryRandomAccessStream();
        picture.Save(stream.AsStream(), ImageFormat.Bmp);
        stream.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(stream);
        using var bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
        return await _engine.RecognizeAsync(bitmap);
    }

    /// <summary>How far the longest modifier may reach to each side of the title's middle, in heights of the title.</summary>
    private const int TooltipReach = 36;

    internal async Task<(Point Title, HeartHistory.Heart Heart)?> TooltipAsync(Bitmap image, SavedPrices prices)
    {
        var lines = (await RecognizeAsync(image)).Lines;
        var titles = lines.Where(l => SavedPrices.Title(l.Text)).ToArray();
        if (titles.Length != 1) return null;
        var words = titles[0].Words;
        var y = words.Min(w => w.BoundingRect.Top);
        var x = (words.Min(w => w.BoundingRect.Left) + words.Max(w => w.BoundingRect.Right)) / 2;
        var h = words.Max(w => w.BoundingRect.Height);
        var body = lines.Where(l => l.Words[0].BoundingRect.Top > y + h * .5 && l.Words[0].BoundingRect.Top < y + 32 * h)
            .OrderBy(l => l.Words[0].BoundingRect.Top)
            .Select(l => string.Join(" ", l.Words.Where(w => Math.Abs(w.BoundingRect.Left + w.BoundingRect.Width / 2 - x) <= TooltipReach * h).Select(w => w.Text)))
            .Where(s => s.Length > 0).ToArray();
        // The colour pass hides the red status line. Check it on the original first.
        if (body.Any(line => SavedPrices.Excluded(SavedPrices.Clean(line)))) return null;

        var area = Rectangle.Intersect(new(Point.Empty, image.Size), Rectangle.FromLTRB(
            (int)(x - TooltipReach * h), (int)(y + h), (int)(x + TooltipReach * h), (int)(y + 32 * h)));
        if (area.Width <= 0 || area.Height <= 0) return null;
        var mods = await ReadModifiersAsync(image, area);
        // Other text colours can leave only short fragments of antialiased edges.
        // Use one complete reading, never stitch rolls from the two passes together.
        var heart = MatchTooltip(mods.Count(line => SavedPrices.Clean(line).Length >= 6) >= 4 ? mods : body, prices);
        return heart is null ? null : (new Point((int)x, (int)y), heart);
    }

    // On the translucent inventory background Windows can read 7% as 90/0 at
    // both scales. Render blue-purple text as dark ink on white using B - G.
    private async Task<string[]> ReadModifiersAsync(Bitmap image, Rectangle area)
    {
        using var filtered = new Bitmap(area.Width, area.Height);
        using (var attributes = new ImageAttributes())
        using (var g = Graphics.FromImage(filtered))
        {
            attributes.SetColorMatrix(new ColorMatrix([
                [0, 0, 0, 0, 0], [3, 3, 3, 0, 0], [-3, -3, -3, 0, 0],
                [0, 0, 0, 1, 0], [1.35f, 1.35f, 1.35f, 0, 1]
            ]));
            g.DrawImage(image, new Rectangle(Point.Empty, area.Size), area.X, area.Y, area.Width, area.Height, GraphicsUnit.Pixel, attributes);
        }
        return (await RecognizeAsync(filtered)).Lines.OrderBy(l => l.Words[0].BoundingRect.Top).Select(l => l.Text).ToArray();
    }

    private HeartHistory.Heart? MatchTooltip(string[] body, SavedPrices prices)
    {
        var heart = prices.Find(string.Join("\n", body));
        if (heart is null)
        {
            // Game small caps can read as CAIN or AITACK. The same catalogue as the
            // Well repairs letters only, with every number taken from the actual line.
            var normalized = body.Select(line =>
            {
                if (!line.Any(char.IsDigit) || line.Length > 150) return line;
                var match = catalog.Match(line);
                return match.Ok && match.Score >= .88 ? match.Text : line;
            });
            heart = prices.Find(string.Join("\n", normalized));
        }
        return heart;
    }

    private async Task<ModMatch[]> ReadOnceAsync(Bitmap picture)
    {
        var result = await RecognizeAsync(picture);
        var rows = new[] { "", "", "" };
        foreach (var line in result.Lines)
        {
            var box = line.Words[0].BoundingRect;
            rows[Math.Clamp((int)((box.Y + box.Height / 2) / picture.Height * 3), 0, 2)] += " " + line.Text;
        }
        return rows.Select(catalog.Match).ToArray();
    }
}
