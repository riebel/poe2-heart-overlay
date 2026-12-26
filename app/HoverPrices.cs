using System.Drawing.Imaging;
using System.Text.RegularExpressions;

namespace HeartOverlay;

/// <summary>Local history only. An old reforge decision is never an instruction to destroy an item.</summary>
internal sealed class SavedPrices
{
    private readonly Dictionary<string, (string[] Mods, SalesJournal.Heart Heart)> _items = [];
    // Preserve number boundaries. Otherwise 9% could match the end of 59%, or 1.5 become 15.
    internal static string Clean(string text) => Regex.Replace(
        Regex.Replace(text.ToUpperInvariant().Replace(',', '.'), @"(?<=\d)0/0", "%"),
        @"[^\p{L}\d.]", "");
    internal static bool Title(string text) => Clean(text) == "HEARTOFTHEWELL";

    public SavedPrices(IEnumerable<SalesJournal.Heart> history)
    {
        foreach (var h in history)
        {
            var mods = h.Mods.Select(Clean).Order(StringComparer.Ordinal).ToArray();
            if (mods.Length != 4 || mods.Distinct().Count() != 4 || mods.Any(m => m.Length < 6 || !m.Any(char.IsDigit))) continue;
            _items[string.Join('|', mods)] = (mods, h);
        }
    }

    public SalesJournal.Heart? Find(string body)
    {
        var text = Clean(body);
        if (text.Contains("CORRUPTED") || text.Contains("UNREVEALED")) return null;
        SalesJournal.Heart? found = null;
        foreach (var (mods, heart) in _items.Values)
        {
            if (!mods.All(m => Matches(text, m))) continue;
            if (found is not null) return null;
            found = heart;
        }
        return found;
    }

    private static bool Matches(string text, string mod)
    {
        var i = text.IndexOf(mod, StringComparison.Ordinal);
        if (i < 0 || (i > 0 && char.IsDigit(mod[0]) && (char.IsDigit(text[i - 1]) || text[i - 1] == '.'))) return false;
        int end = i + mod.Length;
        return end == text.Length || !char.IsDigit(mod[^1]) || !char.IsDigit(text[end]);
    }

    public static string Price(SalesJournal.Heart heart)
    {
        var advice = heart.Advice;
        if (advice.StartsWith("List ", StringComparison.Ordinal)) return advice.Split('·')[0].Trim();
        return Regex.IsMatch(heart.Estimate, @"^\d+(\.\d+)?\+?\s*(div|c)\+?$") ? $"{heart.Estimate}  ·  check price" : "Check price";
    }
}

/// <summary>Opt-in. One crop after the mouse settles over inventory/stash, recheck while visible.
/// Never write pixels, tooltip text or OCR output to disk. Stay out of the way of the Well.</summary>
internal sealed class HoverPrices(OptionReader reader, string log) : IDisposable
{
    private readonly OverlayWindow _badge = new();
    private SavedPrices? _cache;
    private Point? _point;
    private int _attempt, _generation;
    private bool _reading, _disposed;
    private long _next;
    public void Invalidate()
    {
        _generation++;
        _point = null;
        if (!_disposed && _badge.Visible) _badge.Hide();
    }
    public void Changed() { _cache = null; Invalidate(); }
    public void Dispose() { Invalidate(); _disposed = true; _badge.Dispose(); }

    public async Task Tick(bool enabled)
    {
        if (!enabled || _disposed)
        {
            if (_point.HasValue) Invalidate();
            return;
        }
        var point = Cursor.Position;
        if (Native.GameInFront() is not { } client || !client.Contains(point)
            || Math.Abs(point.X - client.Left - client.Width / 2) < client.Width * 0.12
            || Native.WindowFromPoint(point) != Native.GetForegroundWindow())
        {
            if (_point.HasValue) Invalidate();
            return;
        }
        if (_point != point)
        {
            Invalidate();
            _point = point;
            _attempt = 0;
            _next = Environment.TickCount64 + 230;
            return;
        }
        if (_reading || Environment.TickCount64 < _next || (_attempt >= 2 && !_badge.Visible)) return;
        _reading = true;
        var generation = _generation;
        try
        {
            if (_cache is null)
            {
                using var input = new StreamReader(new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite));
                _cache = new(SalesJournal.ReadHearts(input));
            }
            int radius = (int)(client.Height * .55);
            var area = Rectangle.Intersect(client, new(point.X - radius, point.Y - radius, radius * 2, radius * 2));
            if (area.Width < 120 || area.Height < 100) return;
            using var crop = Native.Photo(area);
            double scale = Math.Min(1.5, 1440.0 / Math.Max(crop.Width, crop.Height));
            using var image = new Bitmap(crop, (int)(crop.Width * scale), (int)(crop.Height * scale));
            var hit = await reader.TooltipAsync(image, _cache);
            if (_disposed || generation != _generation) return;
            _attempt++;
            if (hit is not { } match || Cursor.Position != point || Native.GameInFront() != client)
            {
                _badge.Hide();
                return;
            }
            var title = new Point(area.X + (int)(match.Title.X / scale), area.Y + (int)(match.Title.Y / scale));
            Show(client, title, match.Heart);
        }
        catch (Exception) { if (!_disposed) { _badge.Hide(); _attempt = 2; } }
        finally { _reading = false; if (generation == _generation) _next = Environment.TickCount64 + (_badge.Visible ? 950 : 400); }
    }

    private void Show(Rectangle client, Point title, SalesJournal.Heart heart)
    {
        float size = Math.Clamp(client.Height / 65f, 14f, 32f);
        using var font = new Font("Segoe UI", size, FontStyle.Bold, GraphicsUnit.Pixel);
        using var small = new Font("Segoe UI", size * .78f, GraphicsUnit.Pixel);
        using var gold = new SolidBrush(Color.FromArgb(245, 208, 122));
        using var border = new Pen(Color.FromArgb(163, 128, 69));
        string price = SavedPrices.Price(heart), date = "Saved  ·  " + heart.At[..16].Replace('T', ' ');
        int width = Math.Max(TextRenderer.MeasureText(price, font).Width, TextRenderer.MeasureText(date, small).Width) + (int)(size * 2);
        int height = (int)(size * 3.6);
        if (width > client.Width || height > client.Height) return;
        using var image = new Bitmap(width, height, PixelFormat.Format32bppPArgb);
        using var g = Graphics.FromImage(image);
        g.Clear(Color.FromArgb(248, 20, 19, 23));
        g.DrawRectangle(border, 0, 0, width - 1, height - 1);
        g.DrawString(price, font, gold, size * .7f, size * .4f);
        g.DrawString(date, small, Brushes.Gainsboro, size * .7f, size * 1.95f);
        int gap = (int)(client.Height * .23);
        var x = title.X < client.Left + client.Width / 2 ? title.X + gap : title.X - gap - width;
        var pos = new Point(Math.Clamp(x, client.Left, client.Right - width), Math.Clamp(title.Y, client.Top, client.Bottom - height));
        _badge.Bounds = new Rectangle(pos, image.Size);
        Native.Present(_badge.Handle, image, pos);
        if (!_badge.Visible) _badge.Show();
    }
}
