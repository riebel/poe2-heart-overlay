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

    /// <summary>Whether a picture of the title's place shows the name of the Well.</summary>
    public async Task<bool> IsWellAsync(Bitmap title)
    {
        // On small screens Windows reads the title only enlarged.
        foreach (var scale in new[] { 1, 2, 3 })
        {
            using var scaled = scale == 1 ? null : new Bitmap(title, title.Width * scale, title.Height * scale);
            var letters = string.Concat((await RecognizeAsync(scaled ?? title)).Text.Where(char.IsLetter)).ToUpperInvariant();
            if (letters.Contains("WELL") || letters.Contains("SOULS")) return true;
        }
        return false;
    }

    /// <summary>Windows reads one picture at a time and fails on a second one meanwhile: two clicks in a row can ask for both.</summary>
    private readonly SemaphoreSlim _one = new(1);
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
