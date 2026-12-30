using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace HeartOverlay;

/// <summary>What to show next to one option. Chip: on the frame. Warn: the option works against a modifier already taken. Source: not drawn, for the log only.
/// Before the last reveal: Most: what the Heart can still become. Bar: how likely it ends up in each zone. Needs: what is missing for that.
/// At the last one: Rivals: offers that lower the price to ask, or the cheapest one above it with rolls as good. Note: what to do with the Heart. Reforge: it is not worth listing.</summary>
internal sealed record Tag(string Title, string Detail, bool Best, string? Note = null, bool Warn = false, string? Chip = null, string? Source = null,
    Most? Most = null, Share[]? Bar = null, Need[]? Needs = null, string? Rivals = null, bool Reforge = false);
/// <summary>Zone: 0 poor, 1 good, 2 best. The same colours in the bar and beside it.</summary>
internal sealed record Most(string Text, int Zone);
/// <param name="Part">Of 1.</param>
internal sealed record Share(int Zone, [property: JsonPropertyName("share")] double Part, string Text);
/// <summary>One of these modifiers is missing, or with All every one of them. More: others would do as well.</summary>
internal sealed record Need(int Zone, string Amount, string[] Mods, bool All = false, bool More = false);

/// <summary>Best: the modifier that would make the Heart worth most. Unless too many prices are missing: what the omen's reroll brings on average, and how likely it ends as Reforge, no better than the best option or better.</summary>
internal sealed record Retry(Need Best, string? Average = null, Share[]? Bar = null);

/// <summary>Click-through window above the game: a frame around the best option and one tag beside each.</summary>
internal sealed partial class OverlayWindow : Form
{
    private const int TagGap = 26, TagWidth = 440;
    /// <summary>Between a text and the icon after it, as a share of the font size.</summary>
    private const float IconGap = 0.2f;

    /// <summary>The currency after an amount, as the price side writes it: "40c", "10c+", "4 div", "2.3+ div". A plus belongs to the amount.
    /// Or the place before the omen's name, which stays.</summary>
    [GeneratedRegex(@"(?<=\d)(\+?) ?(c|div)(\+?)(?!\w)|(?=Omen of Abyssal Echoes)")]
    private static partial Regex IconPlaces();
    private static readonly Bitmap Chaos = Picture("chaos.png"), Divine = Picture("divine.png"), Omen = Picture("omen.png"), Heart = Picture("heart.png");
    /// <summary>Poor, good, best: the colour of the bar, of a number on it and of a number beside it.</summary>
    private static readonly (Color Fill, Color Ink, Color Text)[] Zones = [(Color.FromArgb(138, 125, 110), Color.White, Color.FromArgb(201, 187, 169)),
        (Color.FromArgb(195, 206, 211), Color.FromArgb(20, 32, 26), Color.FromArgb(219, 229, 233)), (Color.FromArgb(242, 197, 75), Color.FromArgb(42, 30, 0), Color.FromArgb(247, 210, 105))];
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
        _fade.Tick += (_, _) => Fade();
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
    /// reroll: frames the omen's button. likely: dashed, as live prices may still say otherwise. retry: what the omen can bring, in a box beside its button.</summary>
    public void Display(Layout layout, string header, IReadOnlyList<Tag> tags, bool frame = true, string? pause = null, int spin = -1, bool reroll = false, bool likely = false, Retry? retry = null) => Present(Render(layout, header, tags, frame, pause, spin, reroll, likely, retry));

    /// <summary>One line at the bottom of the game, not beside the Well. Its box is as wide as the text, and the icon tells which program it comes from.</summary>
    public void Message(Layout layout, string text)
    {
        DropMessage();
        (_message, _messageAt) = RenderMessage(layout, text);
        (_leaving, _fadeSince) = (false, Environment.TickCount64);
        Bounds = new(_messageAt, _message.Size);
        // Drawn before it is shown, or the last picture would flash up.
        Fade();
        if (!Visible) Show();
        _fade.Start();
    }
    /// <summary>Lets the message fade out, after which the window hides. False when no message is shown.</summary>
    public bool EndMessage()
    {
        if (_message is null) return false;
        if (!_leaving) (_leaving, _fadeSince) = (true, Environment.TickCount64);
        _fade.Start();
        return true;
    }

    /// <summary>Shorter than the time between two looks at the game, so that the next message finds an empty place.</summary>
    private const int FadeMs = 250;
    private readonly System.Windows.Forms.Timer _fade = new() { Interval = 15 };
    private Bitmap? _message;
    private Point _messageAt;
    private bool _leaving;
    private long _fadeSince;
    private void Fade()
    {
        if (_message is null) { _fade.Stop(); return; }
        var t = Math.Clamp((Environment.TickCount64 - _fadeSince) / (float)FadeMs, 0, 1);
        var share = t * t * (3 - 2 * t);
        Native.Present(Handle, _message, _messageAt, (byte)MathF.Round(255 * (_leaving ? 1 - share : share)));
        if (t < 1) return;
        _fade.Stop();
        if (_leaving) Hide();
    }
    private void DropMessage() { _fade.Stop(); _message?.Dispose(); _message = null; }
    protected override void OnVisibleChanged(EventArgs e) { base.OnVisibleChanged(e); if (!Visible) DropMessage(); }

    public static (Bitmap Picture, Point Position) RenderMessage(Layout layout, string text)
    {
        var s = (float)layout.Scale;
        using var font = new Font("Segoe UI Semibold", 19 * s, FontStyle.Regular, GraphicsUnit.Pixel);
        using var format = new StringFormat(StringFormat.GenericTypographic);
        format.FormatFlags |= StringFormatFlags.NoWrap;
        var length = Drawn(text, font);
        // As many rows above the capitals as below them.
        var capital = Capital(font);
        int height = (int)MathF.Round(36 * s), side = (int)MathF.Round(16 * s), gap = (int)MathF.Round(8 * s), iconHeight = (int)MathF.Round(25 * s), iconWidth = iconHeight * Heart.Width / Heart.Height;
        height += (height - capital.Rows) % 2;
        var picture = new Bitmap(side + iconWidth + gap + (int)MathF.Ceiling(length) + side, height, PixelFormat.Format32bppPArgb);
        using var g = Graphics.FromImage(picture);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        // Round at both ends, like the chips on the boxes.
        using (var path = new GraphicsPath())
        using (var fill = new SolidBrush(Color.FromArgb(230, 32, 38, 31)))
        using (var edge = new Pen(Color.FromArgb(76, 84, 75), 2 * s))
        {
            var d = height - 2 * s;
            path.AddArc(s, s, d, d, 90, 180);
            path.AddArc(picture.Width - s - d, s, d, d, 270, 180);
            path.CloseFigure();
            g.FillPath(fill, path);
            g.DrawPath(edge, path);
        }
        DrawIcon(g, Heart, new(side, (height - iconHeight) / 2, iconWidth, iconHeight));
        using var brush = new SolidBrush(Color.FromArgb(235, 235, 235));
        g.DrawString(text, font, brush, side + iconWidth + gap, (height - capital.Rows) / 2 - capital.Top, format);
        return (picture, new(layout.Message.X - picture.Width / 2, layout.Message.Y - height / 2));
    }

    private void Present((Bitmap Picture, Point Position) drawn)
    {
        DropMessage();
        var (picture, position) = drawn;
        using (picture)
        {
            Bounds = new(position, picture.Size);
            // Drawn before it is shown, or the last picture would flash up: the frame of the reveal before, on any option.
            Native.Present(Handle, picture, position);
            // An answer may come while another program is in front: the picture is ready, FollowGame shows it with the game.
            if (!Visible && Native.GameInFront() is not null) Show();
        }
    }

    /// <summary>The options with the boxes beside them, at whichever side these are.</summary>
    public static Rectangle Area(Layout layout) => Rectangle.Inflate(layout.Options, (int)((TagGap + TagWidth + 8) * layout.Scale), (int)(112 * layout.Scale));

    public static (Bitmap Picture, Point Position) Render(Layout layout, string header, IReadOnlyList<Tag> tags, bool frame = true, string? pause = null, int spin = -1, bool reroll = false, bool likely = false, Retry? retry = null)
    {
        var s = (float)layout.Scale;
        var options = layout.Options;
        var line = (int)(56 * s);
        var headerHeight = pause is null ? line : 2 * line;
        // Left of the options where the right side has no room: far right in a narrow picture.
        var beside = (int)((TagGap + TagWidth + 8) * s);
        var mirrored = options.Right + beside > layout.Client.Right;
        var position = new Point(options.X - (mirrored ? beside : 0), options.Y - headerHeight);
        var right = mirrored ? Math.Max(options.Right, layout.Reroll.Right) + (int)(8 * s) : options.Right + beside;
        var picture = new Bitmap(right - position.X, (reroll || retry is not null ? Math.Max(options.Bottom, layout.Reroll.Bottom) - options.Y : options.Height) + headerHeight, PixelFormat.Format32bppPArgb);
        using var g = Graphics.FromImage(picture);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        using var big = new Font("Segoe UI", 32 * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var middle = new Font("Segoe UI", 27 * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var small = new Font("Segoe UI", 24 * s, FontStyle.Regular, GraphicsUnit.Pixel);
        using var told = new Font("Segoe UI", 22 * s, FontStyle.Bold, GraphicsUnit.Pixel);
        using var text = new Font("Segoe UI", 20 * s, FontStyle.Regular, GraphicsUnit.Pixel);
        using var strong = new Font("Segoe UI Semibold", 20 * s, FontStyle.Regular, GraphicsUnit.Pixel);
        using var tiny = new Font("Segoe UI Semibold", 19 * s, FontStyle.Regular, GraphicsUnit.Pixel);
        using var clip = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisCharacter };
        clip.FormatFlags |= StringFormatFlags.NoWrap | StringFormatFlags.MeasureTrailingSpaces;
        Color green = Color.FromArgb(92, 224, 120), grey = Color.FromArgb(170, 175, 170), white = Color.FromArgb(235, 235, 235), orange = Color.FromArgb(240, 170, 90), blue = Color.FromArgb(110, 190, 255);
        var left = mirrored ? 8 * s : options.Width + TagGap * s;
        if (pause is not null)
        {
            Box(new(left, 0, TagWidth * s, 46 * s), Color.FromArgb(225, 44, 32, 16), orange, 2);
            Write(pause, small, orange, left + 14 * s, 7 * s);
        }
        var above = headerHeight - line;
        if (header.Length > 0)
        {
            Box(new(left, above, TagWidth * s, 46 * s), Color.FromArgb(225, 20, 24, 20), reroll ? green : spin < 0 ? Color.FromArgb(70, 76, 70) : blue, 2);
            Write(header, small, reroll ? green : white, left + 14 * s, above + 7 * s, spin < 0 ? 0 : 40);
            if (spin >= 0) Spinner(left + (TagWidth - 26) * s, above + 23 * s);
        }
        if (reroll)
        {
            var button = layout.Reroll;
            button.Offset(-position.X, -position.Y);
            Box(button, Color.Transparent, green, 6, likely);
        }
        if (retry is not null)
        {
            var box = new RectangleF(left, layout.Reroll.Y - position.Y, TagWidth * s, layout.Reroll.Height);
            Box(box, Color.FromArgb(225, 24, 28, 24), Color.FromArgb(80, 86, 80), 2);
            float x = box.X + 16 * s, end = box.Right - 16 * s, first = box.Y + 30 * s, second = box.Y + 66 * s;
            if (retry is { Average: { } average, Bar: { Length: > 0 } bar })
            {
                var at = Line($"Ø {average}", middle, white, x, first, end);
                Bar(bar, new(Math.Max(box.X + 196 * s, at + 10 * s), first - 13 * s, 0, 26 * s), end);
                Line(" · best possible roll", text, grey, Missing(retry.Best, x, second, end), second, end);
            }
            else
            {
                Line("best possible roll", text, grey, x, first, end);
                Missing(retry.Best, x, second, end);
            }
        }
        for (var i = 0; i < tags.Count; i++)
        {
            var row = layout.Row(i);
            row.Offset(-position.X, -position.Y);
            var tag = tags[i];
            if (tag.Best && frame) Box(row, Color.Transparent, green, 6, spin >= 0);
            var box = new RectangleF(left, row.Y + 14 * s, TagWidth * s, row.Height - 28 * s);
            var reforge = tag.Best && tag.Reforge;
            Box(box, reforge ? Color.FromArgb(235, 43, 38, 32) : tag.Best ? Color.FromArgb(235, 24, 62, 34) : Color.FromArgb(225, 24, 28, 24), tag.Best ? green : Color.FromArgb(80, 86, 80), tag.Best ? 4 : 2);
            // The first line is centred in this height.
            float x = box.X + 16 * s, end = box.Right - 16 * s, first = box.Y + 33 * s;
            if (tag.Bar is { Length: > 0 } bar)
            {
                // In the colour of the part that brings nothing more: the player sees what the Heart stays at.
                var at = Line(tag.Title, middle, Zones[0].Text, x, first, end);
                if (tag.Most is { } most) at = Line(most.Text, middle, Zones[most.Zone].Text, Arrow(at + 7 * s, first), first, end);
                // The bars of all three options stand below each other, unless a long price needs the room.
                Bar(bar, new(Math.Max(box.X + 196 * s, at + 10 * s), first - 13 * s, 0, 26 * s), end);
            }
            else Line(tag.Title, big, tag.Best && !frame ? green : white, x, first, end);
            float y = box.Y + 77 * s, next = 30 * s;
            foreach (var need in tag.Needs ?? []) { Missing(need, x, y, end); y += next; }
            if (tag.Detail.Length > 0)
            {
                var at = Line(tag.Detail, text, grey, x, y, end);
                if (tag.Rivals is { } rivals) Line(rivals, strong, white, Line(" · ", text, grey, at, y, end), y, end);
            }
            if (tag.Note is { Length: > 0 } note) Line(note, told, reforge ? Color.FromArgb(211, 189, 164) : tag.Best ? green : grey, x, box.Y + 107 * s, end);
            if (tag.Chip is { Length: > 0 } chip) Chip(chip, tag, box);
        }
        return (picture, position);

        float Missing(Need need, float x, float y, float end)
        {
            var side = 16 * s;
            Fill(new(x, y - side / 2, side, side), 4 * s, Zones[need.Zone].Fill);
            var at = Line(need.Amount, strong, Zones[need.Zone].Text, x + 24 * s, y, end) + 8 * s;
            return Line(Names(need, end - at), text, Color.FromArgb(228, 233, 225), at, y, end);
        }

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
        // Every one of them, or as many as there is room for. Those with "Extra" share the word.
        string Names(Need need, float room)
        {
            if (need.All) return string.Join(" + ", need.Mods) + (need.More ? " …" : "");
            for (var count = need.Mods.Length; ; count--)
            {
                var named = need.Mods[..count];
                string[] extra = [.. named.Where(m => m.StartsWith("Extra ")).Select(m => m[6..])], others = [.. named.Where(m => !m.StartsWith("Extra "))];
                var line = string.Join(", ", extra.Length > 0 ? ["Extra " + string.Join("/", extra), .. others] : others) + (need.More || count < need.Mods.Length ? " …" : "");
                if (count <= 1 || Length(line, text) <= room) return line;
            }
        }
        // Unlike a header, what stands in the boxes keeps its size, so that all three look alike. Centred at y; returns where it ends.
        float Line(string line, Font font, Color color, float x, float y, float end)
        {
            using var brush = new SolidBrush(color);
            var capital = Capital(font);
            var top = MathF.Round(y - capital.Rows / 2f) - capital.Top;
            foreach (var (part, icon) in Parts(line))
            {
                if (x >= end) break;
                if (part.Length > 0) g.DrawString(part, font, brush, new RectangleF(x, top, end - x, font.Height * 1.2f), clip);
                x += Length(part, font);
                if (icon is null) continue;
                var size = IconSize(icon, font);
                x += Gap(part, font);
                DrawIcon(g, icon, new((int)MathF.Round(x), (int)MathF.Round(y - size.Height / 2f), size.Width, size.Height));
                x += size.Width;
            }
            return x;
        }
        float Wide(string line, Font font) => Parts(line).Sum(p => Length(p.Text, font) + (p.Icon is null ? 0 : Gap(p.Text, font) + IconSize(p.Icon, font).Width));
        // From now to what is possible. Returns where the text after it begins.
        float Arrow(float x, float y)
        {
            using var brush = new SolidBrush(Color.FromArgb(154, 163, 154));
            float length = 18 * s, head = 8 * s, half = 5.5f * s, line = Math.Max(1, MathF.Round(3 * s));
            g.FillRectangle(brush, x, y - line / 2, length - head + 1, line);
            g.FillPolygon(brush, [new PointF(x + length - head, y - half), new(x + length, y), new(x + length - head, y + half)]);
            return x + length + 7 * s;
        }
        void Bar(Share[] parts, RectangleF place, float end)
        {
            float gap = Math.Max(1, MathF.Round(2 * s)), room = end - place.X - gap * (parts.Length - 1);
            var narrow = new HashSet<Share>();
            // A rare chance keeps just enough room for its number.
            float Least(Share part) => Length(part.Text, tiny) + 12 * s;
            float Width(Share part) => narrow.Contains(part) ? Least(part) : (room - narrow.Sum(Least)) * (float)(part.Part / parts.Where(p => !narrow.Contains(p)).Sum(p => p.Part));
            while (narrow.Count < parts.Length - 1 && parts.FirstOrDefault(p => !narrow.Contains(p) && Width(p) < Least(p)) is { } small) narrow.Add(small);
            var x = place.X;
            foreach (var (part, index) in parts.Select((p, i) => (p, i)))
            {
                var width = Width(part);
                Fill(new(x, place.Y, width, place.Height), 7 * s, Zones[part.Zone].Fill, index == 0, index == parts.Length - 1);
                Line(part.Text, tiny, Zones[part.Zone].Ink, x + (width - Length(part.Text, tiny)) / 2, place.Y + place.Height / 2, x + width + 4 * s);
                x += width + gap;
            }
        }
        void Chip(string line, Tag tag, RectangleF box)
        {
            float height = 28 * s, width = Wide(line, tiny) + 22 * s, middle = box.Y + 1 * s;
            // Whole pixels, so that the edge is as wide on every side.
            var place = new RectangleF(MathF.Round(box.Right - 18 * s - width), MathF.Round(middle - height / 2), MathF.Round(width), MathF.Round(height));
            var edge = Math.Max(1, MathF.Round(2 * s));
            var (fill, border, ink) = tag.Warn ? (Color.FromArgb(42, 36, 26), orange, orange) : tag.Best ? (green, green, Color.FromArgb(12, 36, 18)) : (Color.FromArgb(32, 38, 31), Color.FromArgb(76, 84, 75), Color.FromArgb(196, 204, 194));
            Fill(place, height / 2, border);
            place.Inflate(-edge, -edge);
            Fill(place, place.Height / 2, fill);
            Line(line, tiny, ink, place.X + 9 * s, place.Y + place.Height / 2, place.Right);
        }
        // Without a line around it. Corners may stay square on one side.
        void Fill(RectangleF r, float radius, Color color, bool roundLeft = true, bool roundRight = true)
        {
            r = RectangleF.FromLTRB(MathF.Round(r.Left), MathF.Round(r.Top), MathF.Round(r.Right), MathF.Round(r.Bottom));
            var before = g.PixelOffsetMode;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            var d = Math.Min(2 * radius, r.Height);
            using var path = new GraphicsPath();
            if (roundLeft) { path.AddArc(r.X, r.Bottom - d, d, d, 90, 90); path.AddArc(r.X, r.Y, d, d, 180, 90); } else path.AddLine(r.X, r.Bottom, r.X, r.Y);
            if (roundRight) { path.AddArc(r.Right - d, r.Y, d, d, 270, 90); path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); } else path.AddLine(r.Right, r.Y, r.Right, r.Bottom);
            path.CloseFigure();
            using var brush = new SolidBrush(color);
            g.FillPath(brush, path);
            g.PixelOffsetMode = before;
        }
        void Write(string text, Font font, Color color, float x, float y, int reserved = 0)
        {
            // A long line gets smaller before it loses its end.
            var room = (TagWidth - 28 - reserved) * s;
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
                // Beside the digits.
                var size = IconSize(icon, used);
                x += Gap(part, used);
                DrawIcon(g, icon, new((int)MathF.Round(x), (int)MathF.Round(y + used.Size * DigitMiddle - size.Height / 2f), size.Width, size.Height));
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
                var icon = match.Groups[2].Value switch { "c" => Chaos, "div" => Divine, _ => Omen };
                parts.Add((space + text[at..match.Index] + match.Groups[1].Value + match.Groups[3].Value, icon));
                at = match.Index + match.Length;
                space = icon == Omen ? " " : "";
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
        // Small digits need relatively more of it.
        float Gap(string before, Font font) => before.Length == 0 ? 0 : font.Size * (font.Size < 25 * s ? 1.5f : 1) * IconGap;
        float Length(string text, Font font) => Drawn(text, font);
        // With a sixth of the font size free on both sides.
        float Width(List<(string Text, Bitmap? Icon)> parts, Font font) => font.Size / 3 + parts.Sum(p => Length(p.Text, font) + (p.Icon is null ? 0 : Gap(p.Text, font) + IconSize(p.Icon, font).Width));
        void Box(RectangleF r, Color fill, Color line, float width, bool dashed = false) => OverlayWindow.Box(g, s, r, fill, line, width, dashed);
    }

    /// <summary>The middle of the digits below the top of a line, as a share of the font size.</summary>
    private const float DigitMiddle = 0.73f;
    private static readonly Dictionary<(string Text, string Name, float Size, FontStyle Style), float> Lengths = [];
    /// <summary>How long a text gets. Small letters fitted to whole pixels end up shorter than Windows measures them, by 9 pixels in 100 at Full HD, so it is drawn and looked at.</summary>
    private static float Drawn(string text, Font font)
    {
        if (text.Length == 0) return 0;
        var key = (text, font.Name, font.Size, font.Style);
        if (Lengths.TryGetValue(key, out var known)) return known;
        // A countdown brings a new text every second.
        if (Lengths.Count > 1000) Lengths.Clear();
        // The mark at the end makes spaces count.
        return Lengths[key] = Ink(text + "|") - Ink("|");

        int Ink(string line)
        {
            using var format = new StringFormat(StringFormat.GenericTypographic);
            format.FormatFlags |= StringFormatFlags.NoWrap;
            using var picture = new Bitmap((int)(font.Size * (line.Length + 2) * 1.2f) + 4, font.Height + 2, PixelFormat.Format32bppPArgb);
            using (var g = Graphics.FromImage(picture))
            {
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.DrawString(line, font, Brushes.White, 2, 0, format);
            }
            var data = picture.LockBits(new(Point.Empty, picture.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
            try
            {
                for (var x = picture.Width - 1; x >= 0; x--)
                    for (var y = 0; y < picture.Height; y++)
                        if (Marshal.ReadByte(data.Scan0, y * data.Stride + x * 4 + 3) > 100) return x + 1;
                return 0;
            }
            finally { picture.UnlockBits(data); }
        }
    }
    private static readonly Dictionary<(string Name, float Size, FontStyle Style), (int Top, int Rows)> Capitals = [];
    /// <summary>Where a capital really is when text is drawn at 0: small letters are fitted to whole pixels, so no share of the size tells it. Digits are as high.</summary>
    private static (int Top, int Rows) Capital(Font font)
    {
        var key = (font.Name, font.Size, font.Style);
        if (Capitals.TryGetValue(key, out var known)) return known;
        using var letter = new Bitmap(font.Height * 2, font.Height * 2, PixelFormat.Format32bppPArgb);
        using (var g = Graphics.FromImage(letter))
        {
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            using var format = new StringFormat(StringFormat.GenericTypographic);
            g.DrawString("H", font, Brushes.White, 2, 0, format);
        }
        int[] rows = [.. Enumerable.Range(0, letter.Height).Where(y => Enumerable.Range(0, letter.Width).Any(x => letter.GetPixel(x, y).A > 127))];
        return Capitals[key] = rows.Length == 0 ? (0, font.Height) : (rows[0], rows[^1] - rows[0] + 1);
    }
    private static void DrawIcon(Graphics g, Bitmap icon, Rectangle place)
    {
        using var smooth = new ImageAttributes();
        smooth.SetWrapMode(WrapMode.TileFlipXY);
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.DrawImage(icon, place, 0, 0, icon.Width, icon.Height, GraphicsUnit.Pixel, smooth);
    }
    private static void Box(Graphics g, float s, RectangleF r, Color fill, Color line, float width, bool dashed = false)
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
