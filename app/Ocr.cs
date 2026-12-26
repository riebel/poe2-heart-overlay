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
            .Select(l => string.Join(" ", l.Words.Where(w => Math.Abs(w.BoundingRect.Left + w.BoundingRect.Width / 2 - x) <= 30 * h).Select(w => w.Text)))
            .Where(s => s.Length > 0).ToArray();
        // The colour pass hides the red status line. Check it on the original first.
        if (body.Any(line => SavedPrices.Excluded(SavedPrices.Clean(line)))) return null;

        var area = Rectangle.Intersect(new(Point.Empty, image.Size), Rectangle.FromLTRB(
            (int)(x - 30 * h), (int)(y + h), (int)(x + 30 * h), (int)(y + 32 * h)));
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
