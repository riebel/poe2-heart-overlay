namespace HeartOverlay;

/// <summary>Places of the Well of Souls window inside the game, measured at 3840x2160 with the inventory open.
/// The Well stands in the middle of what the windows at both edges leave free, so its distance from the middle of the picture is the same in every format.
/// place: 0 with a window at the right only, such as the inventory, 1 with none or one at each side, 2 with one at the left only.</summary>
internal sealed class Layout(Rectangle client, int place = 0)
{
    private readonly double _scale = client.Height / 2160.0;
    /// <summary>Left edge of a 16:9 picture in the middle of the game.</summary>
    private readonly double _left = client.X + (client.Width - client.Height * 16 / 9.0) / 2 + place * Step * client.Height / 2160.0;
    /// <summary>From one place to the next: half the width of a window at the edge.</summary>
    private const int Step = 663;
    public const int Places = 3;
    private static readonly Rectangle OptionsRef = new(730, 971, 1051, 510);
    private static readonly Rectangle ButtonRef = new(1075, 1470, 366, 106);
    private static readonly Rectangle RerollRef = new(1692, 1478, 94, 94);
    private static readonly Rectangle ItemRef = new(1204, 679, 106, 106);
    private static readonly Rectangle TitleRef = new(1080, 410, 355, 68);
    private static readonly Rectangle CloseRef = new(1465, 414, 60, 60);
    /// <summary>The whole window with its frame, and how far from the right edge the game world is surely visible (the inventory starts further right).</summary>
    private static readonly Rectangle WellRef = new(600, 320, 1270, 1300);
    private const int WorldRight = 3840 - 2350;
    /// <summary>The game draws nothing wider than this and leaves black bars at both sides (seen at 32:9).</summary>
    private const double Widest = 2.4;
    private readonly Rectangle _picture = Rectangle.Inflate(client, -Math.Max(0, (int)Math.Round((client.Width - Widest * client.Height) / 2)), 0);
    private const int Border = 12;

    public double Scale => _scale;
    public int Place => place;
    /// <summary>The game's window it was made for.</summary>
    public Rectangle Client => client;
    public Rectangle Options => ToScreen(OptionsRef);
    /// <summary>Middle of a message that has nothing to do with the Well: at the bottom, level with the buttons above flasks and skills.</summary>
    public Point Message => new(client.X + client.Width / 2, client.Y + (int)Math.Round(1959 * _scale));
    public Rectangle Button => ToScreen(ButtonRef);
    /// <summary>Around the button with the two arrows, there only with an active Omen of Abyssal Echoes.</summary>
    public Rectangle Reroll => ToScreen(RerollRef);
    /// <summary>The middle of the place for the item: where a Heart lies.</summary>
    public Rectangle Item => ToScreen(ItemRef);
    /// <summary>The words "The Well of Souls", there as long as the window is open.</summary>
    public Rectangle Title => ToScreen(TitleRef);
    /// <summary>The strip with all places where the title can stand.</summary>
    public Rectangle Titles => ToScreen(new(TitleRef.X - place * Step, TitleRef.Y, TitlesWidth, TitleRef.Height));
    private const int TitlesWidth = 355 + (Places - 1) * Step;
    /// <summary>Middle of the title in the strip, as a share of its width, and the place that belongs to one.</summary>
    public static double Middle(int place) => (TitleRef.Width / 2.0 + place * Step) / TitlesWidth;
    public static int PlaceAt(double middle) => Math.Clamp((int)Math.Round((middle * TitlesWidth - TitleRef.Width / 2.0) / Step), 0, Places - 1);
    /// <summary>The same Well at the other places.</summary>
    public IEnumerable<Layout> Others => Enumerable.Range(0, Places).Where(p => p != place).Select(p => new Layout(client, p));
    public Rectangle Close => ToScreen(CloseRef);
    /// <summary>Something of the Well that a click does something to.</summary>
    public bool Uses(Point point) => Button.Contains(point) || Options.Contains(point) || Close.Contains(point) || MayReroll(point);
    public Rectangle Row(int index)
    {
        var height = (OptionsRef.Height - 2 * Border) / 3;
        var row = ToScreen(new(OptionsRef.X + Border, OptionsRef.Y + Border + index * height, OptionsRef.Width - 2 * Border, height));
        // Ends where the next one begins: rounding must not leave a line between them that belongs to none.
        row.Height = client.Y + (int)Math.Round((OptionsRef.Y + Border + (index + 1) * height) * _scale) - row.Y;
        return row;
    }
    /// <summary>Index of the option under a point, or -1.</summary>
    public int RowAt(Point point)
    {
        for (var i = 0; i < 3; i++) if (Row(i).Contains(point)) return i;
        return -1;
    }
    /// <summary>The X of the Well, or the game world beside it: walking away closes the Well. In the middle there may be windows at both sides, so no place is surely the world.</summary>
    public bool Leaves(Point point) => Close.Contains(point) || (_picture.Contains(point) && !ToScreen(WellRef).Contains(point) && !ClosesWindow(point)
        && (place == 0 ? point.X < _picture.Right - WorldRight * _scale : place == 2 && point.X > _picture.Left + WorldRight * _scale));
    /// <summary>The place for the X of a window at the edge, whether one is open there or not.</summary>
    public bool ClosesWindow(Point point) => Math.Abs(point.Y - client.Y - 132 * _scale) < 40 * _scale
        && (Math.Abs(point.X - _picture.Left - 1256 * _scale) < 40 * _scale || Math.Abs(_picture.Right - point.X - 73 * _scale) < 40 * _scale);
    /// <summary>On the omen's reroll button or right beside it, but on no option.</summary>
    public bool MayReroll(Point point) => ToScreen(Rectangle.Inflate(RerollRef, 30, 30)).Contains(point) && !Options.Contains(point);
    private Rectangle ToScreen(Rectangle r) => new((int)Math.Round(_left + r.X * _scale), client.Y + (int)Math.Round(r.Y * _scale),
        (int)Math.Round(r.Width * _scale), (int)Math.Round(r.Height * _scale));
}
