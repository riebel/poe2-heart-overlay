using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Text.RegularExpressions;

namespace HeartOverlay;

/// <summary>What to show next to one option. Warn: the option works against a modifier already taken.
/// Side: small, to the right of the title.</summary>
internal sealed record Tag(string Title, string Detail, bool Best, string? Note = null, bool Warn = false, string? Side = null);

/// <summary>Click-through window above the game: a frame around the best option and one tag beside each.</summary>
internal sealed partial class OverlayWindow : Form
{
    private const int TagGap = 26, TagWidth = 440;
    /// <summary>Between a text and the icon after it, as a share of the font size.</summary>
    private const float IconGap = 0.2f;

    /// <summary>The currency after an amount, as the price side writes it: "40c", "10c+", "4 div", "2.3+ div". A plus belongs to the amount.
    /// Or the place before the omen's name, which stays, or the mark for the overlay's own icon.</summary>
    [GeneratedRegex(@"(?<=\d)(\+?) ?(c|div)(\+?)(?!\w)|(?=Omen of Abyssal Echoes)|♥")]
    private static partial Regex IconPlaces();
    private static readonly Bitmap Chaos = Picture("chaos.png"), Divine = Picture("divine.png"), Omen = Picture("omen.png"), Heart = Picture("heart.png");
    private static Bitmap Picture(string name)
    {
        using var stream = typeof(OverlayWindow).Assembly.GetManifestResourceStream(name)!;
        using var picture = new Bitmap(stream);
        return new(picture);
    }

    public OverlayWindow()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
    }
    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get
        {
            var p = base.CreateParams;
            p.ExStyle |= Native.ExLayered | Native.ExTransparent | Native.ExNoActivate | Native.ExToolWindow | Native.ExTopmost;
            return p;
        }
    }

    protected override void WndProc(ref Message m)
    {
        // The picture is composed in screen pixels. On a monitor with another scaling WinForms would resize the window
        // back and drop its content.
        const int dpiChanged = 0x02E0;
        if (m.Msg != dpiChanged) base.WndProc(ref m);
    }

    /// <summary>frame: false when the tags are no options of the game, as for the omen. pause: a line above the header. An empty header shows that line alone, in the same place.
    /// spin: step of the animation while prices are still being searched, or -1. The frame is dashed until then: it may still move.
    /// reroll: frames the omen's button. fitted: makes the header as wide as its text and tells how wide that is.</summary>
    public void Display(Layout layout, string header, IReadOnlyList<Tag> tags, bool frame = true, string? pause = null, int spin = -1, bool reroll = false) => Present(Render(layout, header, tags, frame, pause, spin, reroll));

    /// <summary>One line at the bottom of the game, not beside the Well. Its box is as wide as the text, and the icon tells which program it comes from.</summary>
    public void Message(Layout layout, string text) => Present(RenderMessage(layout, text));
    public static (Bitmap Picture, Point Position) RenderMessage(Layout layout, string text)
    {
        var width = 0f;
        using var wide = Render(layout, "♥" + text, [], false, fitted: w => width = w).Picture;
        // Only the line itself, which stands to the right of the empty place of the options.
        var line = new Rectangle((int)MathF.Round(layout.Options.Width + TagGap * (float)layout.Scale), 0, (int)MathF.Ceiling(width), (int)Math.Ceiling(46 * layout.Scale));
        return (wide.Clone(line, wide.PixelFormat), new(layout.Message.X - line.Width / 2, layout.Message.Y));
    }

    private void Present((Bitmap Picture, Point Position) drawn)
    {
        var (picture, position) = drawn;
        using (picture)
        {
            Bounds = new(position, picture.Size);
            if (!Visible) Show();
            Native.Present(Handle, picture, position);
        }
    }

    public static (Bitmap Picture, Point Position) Render(Layout layout, string header, IReadOnlyList<Tag> tags, bool frame = true, string? pause = null, int spin = -1, bool reroll = false, Action<float>? fitted = null)
    {
        var s = (float)layout.Scale;
        var most = fitted is null ? TagWidth : 2 * TagWidth;
        var options = layout.Options;
        var line = (int)(56 * s);
        var headerHeight = pause is null ? line : 2 * line;
        var position = new Point(options.X, options.Y - headerHeight);
        var picture = new Bitmap(options.Width + (int)((TagGap + most + 8) * s), (reroll ? Math.Max(options.Bottom, layout.Reroll.Bottom) - options.Y : options.Height) + headerHeight, PixelFormat.Format32bppPArgb);
        using var g = Graphics.FromImage(picture);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        using var big = new Font("Segoe UI", 38 * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var small = new Font("Segoe UI", 24 * s, FontStyle.Regular, GraphicsUnit.Pixel);
        using var clip = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisCharacter };
        clip.FormatFlags |= StringFormatFlags.NoWrap | StringFormatFlags.MeasureTrailingSpaces;
        Color green = Color.FromArgb(92, 224, 120), grey = Color.FromArgb(170, 175, 170), white = Color.FromArgb(235, 235, 235), orange = Color.FromArgb(240, 170, 90), blue = Color.FromArgb(110, 190, 255);
        var left = options.Width + TagGap * s;
        if (pause is not null)
        {
            Box(new(left, 0, TagWidth * s, 46 * s), Color.FromArgb(225, 44, 32, 16), orange, 2);
            Write(pause, small, orange, left + 14 * s, 7 * s);
        }
        var top = headerHeight - line;
        if (header.Length > 0)
        {
            var wide = most * s;
            if (fitted is not null) fitted(wide = Math.Min(wide, MathF.Ceiling(Width(Parts(header), small) + 28 * s)));
            Box(new(left, top, wide, 46 * s), Color.FromArgb(225, 20, 24, 20), reroll ? green : spin < 0 ? Color.FromArgb(70, 76, 70) : blue, 2);
            Write(header, small, reroll ? green : white, left + 14 * s, top + 7 * s, spin < 0 ? 0 : 40);
            if (spin >= 0) Spinner(left + (TagWidth - 26) * s, top + 23 * s);
        }
        if (reroll)
        {
            var button = layout.Reroll;
            button.Offset(-position.X, -position.Y);
            Box(button, Color.Transparent, green, 6);
        }
        for (var i = 0; i < tags.Count; i++)
        {
            var row = layout.Row(i);
            row.Offset(-position.X, -position.Y);
            var tag = tags[i];
            if (tag.Best && frame) Box(row, Color.Transparent, green, 6, spin >= 0);
            var box = new RectangleF(left, row.Y + 14 * s, TagWidth * s, row.Height - 28 * s);
            Box(box, tag.Best ? Color.FromArgb(235, 24, 62, 34) : Color.FromArgb(225, 24, 28, 24), tag.Best ? green : Color.FromArgb(80, 86, 80), tag.Best ? 4 : 2);
            var reserved = 0;
            if (tag.Side is { Length: > 0 } side)
            {
                var width = Width(Parts(side), small);
                reserved = (int)(width / s) + 4;
                Write(side, small, grey, box.Right - width - 12 * s, box.Y + 17 * s);
            }
            Write(tag.Title, big, tag.Best ? green : white, box.X + 16 * s, box.Y + 6 * s, reserved);
            Write(tag.Detail, small, grey, box.X + 16 * s, box.Y + 58 * s);
            if (tag.Note is { Length: > 0 } note) Write(note, small, tag.Warn ? orange : tag.Best ? green : grey, box.X + 16 * s, box.Y + 91 * s);
        }
        return (picture, position);

        // Eight dots in a circle, the brightest one runs around.
        void Spinner(float x, float y)
        {
            for (var i = 0; i < 8; i++)
            {
                var age = (spin - i) % 8;
                if (age < 0) age += 8;
                using var brush = new SolidBrush(Color.FromArgb(Math.Max(45, 255 - age * 34), blue));
                double angle = i * Math.PI / 4, size = (age == 0 ? 7 : 5.5) * s;
                g.FillEllipse(brush, (float)(x + Math.Sin(angle) * 12 * s - size / 2), (float)(y - Math.Cos(angle) * 12 * s - size / 2), (float)size, (float)size);
            }
        }
        void Write(string text, Font font, Color color, float x, float y, int reserved = 0)
        {
            // A long line gets smaller before it loses its end.
            var room = (most - 28 - reserved) * s;
            var parts = Parts(text);
            var needed = Width(parts, font);
            using var smaller = needed > room ? new Font(font.FontFamily, font.Size * Math.Max(0.75f, room / needed * 0.99f), font.Style, GraphicsUnit.Pixel) : null;
            y += (font.Height - (smaller ?? font).Height) / 2f;
            using var brush = new SolidBrush(color);
            var used = smaller ?? font;
            var end = x + room;
            x += used.Size / 6;
            foreach (var (part, icon) in parts)
            {
                if (x >= end) break;
                if (part.Length > 0) g.DrawString(part, used, brush, new RectangleF(x, y, end - x, font.Height * 1.2f), clip);
                x += Length(part, used);
                if (icon is null) continue;
                // Beside the digits: their middle is 0.73 of the font size below the top of the line.
                var size = IconSize(icon, used);
                using var smooth = new ImageAttributes();
                smooth.SetWrapMode(WrapMode.TileFlipXY);
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                x += Gap(part, used);
                g.DrawImage(icon, new Rectangle((int)MathF.Round(x), (int)MathF.Round(y + used.Size * 0.73f - size.Height / 2f), size.Width, size.Height), 0, 0, icon.Width, icon.Height, GraphicsUnit.Pixel, smooth);
                x += size.Width;
            }
        }
        // Text and the icon after it, if any.
        static List<(string Text, Bitmap? Icon)> Parts(string text)
        {
            var parts = new List<(string, Bitmap?)>();
            var at = 0;
            var space = "";
            foreach (Match match in IconPlaces().Matches(text))
            {
                var icon = match.Groups[2].Value switch { "c" => Chaos, "div" => Divine, _ => match.Value == "♥" ? Heart : Omen };
                parts.Add((space + text[at..match.Index] + match.Groups[1].Value + match.Groups[3].Value, icon));
                at = match.Index + match.Length;
                space = icon == Omen || icon == Heart ? " " : "";
            }
            parts.Add((space + text[at..], null));
            return parts;
        }
        // A little larger beside small text, where the two are harder to tell apart.
        Size IconSize(Bitmap icon, Font font)
        {
            var height = MathF.Round(font.Size * (font.Size < 30 * s ? 1.25f : 1.1f));
            return new((int)MathF.Round(height * icon.Width / icon.Height), (int)height);
        }
        static float Gap(string before, Font font) => before.Length == 0 ? 0 : font.Size * IconGap;
        float Length(string text, Font font) => text.Length == 0 ? 0 : g.MeasureString(text, font, PointF.Empty, clip).Width;
        // With a sixth of the font size free on both sides.
        float Width(List<(string Text, Bitmap? Icon)> parts, Font font) => font.Size / 3 + parts.Sum(p => Length(p.Text, font) + (p.Icon is null ? 0 : Gap(p.Text, font) + IconSize(p.Icon, font).Width));
        void Box(RectangleF r, Color fill, Color line, float width, bool dashed = false)
        {
            // On whole pixels: otherwise a bright line gets a seam that a dark one does not show, and looks wider.
            width = Math.Max(1, MathF.Round(width * s));
            r = RectangleF.FromLTRB(MathF.Round(r.Left), MathF.Round(r.Top), MathF.Round(r.Right), MathF.Round(r.Bottom));
            r.Inflate(-width / 2, -width / 2);
            // The same corner outside, however wide the line is.
            var d = 24 * s - width;
            var before = g.PixelOffsetMode;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            using var path = new GraphicsPath();
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            using var brush = new SolidBrush(fill);
            using var pen = new Pen(line, width);
            if (dashed) pen.DashPattern = [5, 3];
            g.FillPath(brush, path);
            g.DrawPath(pen, path);
            g.PixelOffsetMode = before;
        }
    }
}
