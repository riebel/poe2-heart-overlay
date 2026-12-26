using System.Drawing.Imaging;
using System.Text.RegularExpressions;

namespace HeartOverlay;

/// <summary>Local history only. An old reforge decision is never an instruction to destroy an item.</summary>
internal sealed class SavedPrices
{
    private readonly Dictionary<string, (string[] Mods, HeartHistory.Heart Heart)> _items = [];
    // Preserve number boundaries. Otherwise 9% could match the end of 59%, or 1.5 become 15.
    internal static string Clean(string text) => Regex.Replace(
        Regex.Replace(text.ToUpperInvariant().Replace(',', '.'), @"(?<=\d)0/[06]", "%"),
        @"[^\p{L}\d.]", "");
    internal static bool Title(string text) => Clean(text) is "HEARTOFTHEWELL" or "HEARTOFTHEWELLDIAMOND";
    internal static bool Excluded(string clean) => clean.Contains("CORRUPTED") || clean.Contains("UNREVEALED");

    public SavedPrices(IEnumerable<HeartHistory.Heart> history)
    {
        foreach (var h in history)
        {
            var mods = h.Mods.Select(Clean).Order(StringComparer.Ordinal).ToArray();
            if (mods.Length != 4 || mods.Distinct().Count() != 4 || mods.Any(m => m.Length < 6 || !m.Any(char.IsDigit))) continue;
            _items[string.Join('|', mods)] = (mods, h);
        }
    }

    public HeartHistory.Heart? Find(string body)
    {
        var lines = body.Split('\n').Select(Clean).Where(l => l.Length > 0).ToArray();
        if (lines.Any(Excluded)) return null;
        // A modifier may wrap. Keep line boundaries so "Limited to: 1" cannot change
        // the first roll, and a short modifier cannot match the start of a longer one.
        var candidates = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < lines.Length; i++)
        {
            string joined = "";
            for (var j = i; j < Math.Min(lines.Length, i + 3); j++) candidates.Add(joined += lines[j]);
        }
        HeartHistory.Heart? found = null;
        foreach (var (mods, heart) in _items.Values)
        {
            if (!mods.All(candidates.Contains)) continue;
            if (found is not null) return null;
            found = heart;
        }
        return found;
    }

    public static string Price(HeartHistory.Heart heart)
    {
        var advice = heart.Advice;
        if (advice.StartsWith("List ", StringComparison.Ordinal)) return advice.Split('·')[0].Trim();
        if (!Regex.IsMatch(heart.Estimate, @"^\d+(\.\d+)?\+?\s*(div|c)\+?$")) return "Check price";
        // Versions up to 0.1.39 also saved "Keep · …", which told the player neither a price nor what to do.
        return advice == "Reforge" ? $"{heart.Estimate}  ·  Reforge" : heart.Estimate;
    }
}

/// <summary>Opt-in. One crop after the mouse settles over inventory/stash, recheck while visible.
/// Never write pixels, tooltip text or OCR output to disk. Works at the open Well too, but never covers its title, its options or their prices.</summary>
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

    // A long modifier makes the tooltip wider: from the last inventory column the one for
    // charms starts 76% of the screen height away, and there are longer ones. A crop that
    // cuts off its roll finds nothing. Leave room both above and below the cursor.
    internal static Rectangle Capture(Rectangle client, Point point)
    {
        int inward = client.Height, outward = (int)(client.Height * .50), half = client.Height / 2;
        int left = point.X < client.Left + client.Width / 2 ? outward : inward;
        return Rectangle.Intersect(client, new(point.X - left, point.Y - half, inward + outward, half * 2));
    }

    internal static double Scale(int height, int attempt) =>
        Math.Clamp((attempt == 0 ? 2160.0 : 2592.0) / height, .5, 2.4);

    private static bool Moved(Point a, Point b) => Math.Abs(a.X - b.X) > 3 || Math.Abs(a.Y - b.Y) > 3;

    /// <summary>Beside the tooltip, or above it where that would cover something of the Well: its title and options are read from the screen. With no room there either at the top edge.</summary>
    internal static Point Place(Rectangle client, Point title, Size size, IReadOnlyList<Rectangle> keepClear)
    {
        int gap = (int)(client.Height * .32), above = (int)(client.Height * .03);
        Point Fit(int x, int y) => new(Math.Clamp(x, client.Left, client.Right - size.Width), Math.Clamp(y, client.Top, client.Bottom - size.Height));
        var beside = Fit(title.X < client.Left + client.Width / 2 ? title.X + gap : title.X - gap - size.Width, title.Y);
        bool Free(Point at) => !keepClear.Any(new Rectangle(at, size).IntersectsWith);
        if (Free(beside)) return beside;
        var over = Fit(title.X - size.Width / 2, title.Y - above - size.Height);
        return Free(over) ? over : Fit(title.X - size.Width / 2, client.Top);
    }

    /// <summary>keepClear: what the label must not cover. middle: also in the middle of the game, where the Well holds a Heart.</summary>
    public async Task Tick(bool enabled, IReadOnlyList<Rectangle> keepClear, bool middle = false)
    {
        if (!enabled || _disposed)
        {
            if (_point.HasValue) Invalidate();
            return;
        }
        var point = Cursor.Position;
        if (Native.GameInFront() is not { } client || !client.Contains(point)
            || (!middle && Math.Abs(point.X - client.Left - client.Width / 2) < client.Width * 0.12)
            || Native.WindowFromPoint(point) != Native.GetForegroundWindow())
        {
            if (_point.HasValue) Invalidate();
            return;
        }
        if (_point is not { } last || Moved(last, point))
        {
            Invalidate();
            _point = point;
            _attempt = 0;
            _next = Environment.TickCount64 + 230;
            return;
        }
        if (_reading || Environment.TickCount64 < _next || (_attempt >= 2 && !_badge.Visible)) return;
        // The options of the Well come first; the next tick tries again.
        if (reader.Busy) return;
        _reading = true;
        var generation = _generation;
        try
        {
            if (_cache is null)
            {
                using var input = new StreamReader(new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite));
                _cache = new(HeartHistory.ReadHearts(input));
            }
            var area = Capture(client, point);
            if (area.Width < 120 || area.Height < 100) return;
            using var crop = Native.Photo(area);
            // The label itself is in the picture. Windows could read it as part of the title's line.
            if (_badge.Visible)
            {
                using var g = Graphics.FromImage(crop);
                var label = _badge.Bounds;
                label.Offset(-area.X, -area.Y);
                g.FillRectangle(Brushes.Black, label);
            }
            double scale = Scale(client.Height, _attempt % 2);
            using var image = scale == 1 ? null : new Bitmap(crop, (int)(crop.Width * scale), (int)(crop.Height * scale));
            var hit = await reader.TooltipAsync(image ?? crop, _cache);
            if (_disposed || generation != _generation) return;
            if (hit is not { } match || Moved(Cursor.Position, point) || Native.GameInFront() != client)
            {
                _attempt++;
                _badge.Hide();
                return;
            }
            // Keep the successful scale for as long as this tooltip stays open.
            var title = new Point(area.X + (int)(match.Title.X / scale), area.Y + (int)(match.Title.Y / scale));
            Show(client, title, match.Heart, keepClear);
        }
        catch (Exception) { if (!_disposed) { _badge.Hide(); _attempt = 2; } }
        finally { _reading = false; if (generation == _generation) _next = Environment.TickCount64 + (_badge.Visible ? 950 : 400); }
    }

    private void Show(Rectangle client, Point title, HeartHistory.Heart heart, IReadOnlyList<Rectangle> keepClear)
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
        var pos = Place(client, title, image.Size, keepClear);
        _badge.Bounds = new Rectangle(pos, image.Size);
        Native.Present(_badge.Handle, image, pos);
        if (!_badge.Visible) _badge.Show();
    }
}
