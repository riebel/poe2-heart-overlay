using System.Text.Json;

namespace HeartOverlay;

/// <summary>Checks without the game: --check reads saved option panels, --preview draws the overlay onto one of them,
/// --show puts the real overlay window over one on a second monitor for two seconds and photographs it.</summary>
internal static class Checks
{
    public static int Run(ModCatalog catalog, string folder, string output)
    {
        var failures = new List<string>();
        void Expect(bool ok, string what) { if (!ok) failures.Add(what); }

        ModMatch minions = catalog.Match("MIN10Ns HAVE 3% INCREASED ATTACK AND CAST SPEED"), mana = catalog.Match("Recover 1% of maximum Mana on Kill");
        Expect(minions.Ok && minions.Values is [3], "Minions roll");
        Expect(mana.Ok, "Mana on Kill");
        Expect(catalog.Match("90/0 INCREASED CRITICAL DAMAGE BONUS").Values is [9] && catalog.Match("100/0 INCREASED CRITICAL DAMAGE BONUS").Values is [10]
            && catalog.Match("90/6 INCREASED CRITICAL DAMAGE BONUS").Values is [9], "split percent sign");
        Expect(catalog.Match("10% reduced Slowing Potency of Debuffs on You").Text.StartsWith("10% reduced"), "reduced direction");
        Expect(!catalog.Match("% increased Skill Speed").Ok, "missing roll must not match");
        Expect(!catalog.Match("Place an item with an Unrevealed Desecrated Modifier").Ok, "help text must not match");

        var layout = new Layout(new(0, 0, 3840, 2160));
        Expect(layout.Button.Contains(1255, 1520), "Reveal button");
        for (var i = 0; i < 3; i++) Expect(layout.RowAt(new(1260, 978 + 12 + 80 + i * 160)) == i, $"row {i}");
        Expect(new Layout(new(1920, 0, 1920, 1080)).Button.Contains(1920 + 627, 760), "scaled Reveal button");

        // Other formats: the same distance from the middle, the inventory at the right edge.
        // At 32:9 black bars fill both sides from 2.4 on, 1248 each here.
        foreach (var (width, height, bar) in new[] { (5184, 2160, 0), (7680, 2160, 1248), (3456, 2160, 0), (2880, 2160, 0) })
        {
            var other = new Layout(new(100, 50, width, height));
            var shift = 100 + (width - 3840) / 2;
            Expect(other.Button.Contains(1255 + shift, 1570) && other.RowAt(new(1260 + shift, 1120)) == 0 && other.Title.X == 1080 + shift, $"places at {width}x{height}");
            Expect(other.Leaves(new(1495 + shift, 494)) && !other.Leaves(new(1255 + shift, 1570)) && !other.Leaves(new(100 + width - bar - 1320, 1000)) && !other.Leaves(new(100 + width - bar - 100, 1000)), $"closing the Well at {width}x{height}");
        }
        Expect(new Layout(new(0, 0, 5184, 2160)).Leaves(new(300, 1000)) && new Layout(new(0, 0, 7680, 2160)).Leaves(new(1400, 1000)) && !new Layout(new(0, 0, 7680, 2160)).Leaves(new(600, 1000)), "the world beside the Well, but not a black bar");

        // Measured on 25 Dec 2026: without a window at the edge, or with one at each side, the Well stands in the middle; with the character's window alone at the right.
        Layout middlePlace = new(new(0, 0, 3840, 2160), 1), rightPlace = new(new(0, 0, 3840, 2160), 2);
        Expect(middlePlace.Button.Contains(1920, 1520) && middlePlace.Title.Contains(1920, 444) && rightPlace.Button.Contains(2583, 1520) && rightPlace.RowAt(new(2583, 1070)) == 0, "the Well at the other places");
        Expect(new[] { layout, middlePlace, rightPlace }.All(l => l.Titles == layout.Titles && Layout.PlaceAt(Layout.Middle(l.Place)) == l.Place && l.Uses(new(l.Title.X + 178, 1520)) && !l.Others.Any(o => o.Uses(new(l.Title.X + 178, 1520)))), "one strip for all titles, and which place one belongs to");
        Expect(rightPlace.Leaves(new(3500, 1000)) && !rightPlace.Leaves(new(700, 1000)) && !middlePlace.Leaves(new(700, 1000)) && middlePlace.Leaves(new(2158, 444)), "closing the Well at the other places");
        Expect(!layout.Leaves(new(1256, 132)) && !layout.Leaves(new(3767, 132)) && !rightPlace.Leaves(new(3767, 132)), "the X of a window at the edge does not close the Well");
        Expect(GameKeys.Read(["[ACTION_KEYS]", "open_inventory_panel=66", "open_character_panel=67 2", "chat=13", "close_panels=32", "open_social_panel=0", "open_skill_panel=2", "name=open_inventory_panel=1"]).SequenceEqual([66, 67, 32]) && GameKeys.Read([]).SequenceEqual([0x49, 0x43]), "the player's keys from the game's settings");

        Expect(layout.Leaves(new(1495, 444)) && layout.Leaves(new(300, 1000)) && layout.Leaves(new(2100, 1000)), "closing the Well");
        Expect(!layout.Leaves(new(1255, 1520)) && !layout.Leaves(new(1260, 1070)) && !layout.Leaves(new(3000, 1500)) && !layout.Leaves(new(-500, 1000)), "clicks that do not close the Well");

        Expect(layout.MayReroll(new(1739, 1525)) && layout.MayReroll(new(1702, 1490)) && layout.MayReroll(new(1782, 1571)) && layout.MayReroll(new(1680, 1500)) && layout.Reroll.Contains(1739, 1525), "a click that may be the reroll");
        Expect(!layout.MayReroll(new(1255, 700)) && !layout.MayReroll(new(1600, 1520)) && !layout.MayReroll(new(1739, 1400)) && !layout.MayReroll(new(1255, 1520)) && !layout.MayReroll(new(1260, 1070)) && !layout.MayReroll(new(1495, 444)) && !layout.MayReroll(new(2100, 1000)), "clicks that cannot be the reroll");

        ModMatch[] Set(string a) => [catalog.Match($"{a}% increased Skill Speed"), catalog.Match("3% increased Cast Speed"), catalog.Match("Gain 1 Rage on Melee Hit")];
        var session = new Session();
        Expect(!session.Pick(0), "no pick before a read");
        for (var slot = 1; slot <= 4; slot++)
        {
            Expect(session.Slot == slot && session.Options is null, $"slot {slot}");
            session.Read(Set((slot + 3).ToString()));
            Expect(!session.Confirm() && session.Slot == slot, "confirm without a choice changes nothing");
            session.Pick(0); session.Pick(2);
            session.Read(Set((slot + 3).ToString()));
            Expect(session.Confirm(), "confirm");
            if (slot < 4) Expect(session.Taken[^1] == (slot, "Gain 1 Rage on Melee Hit"), "the last choice counts");
        }
        Expect(session.Slot == 1 && session.Taken.Count == 0, "next Heart after reveal 4");
        ModMatch[] partly = [.. Set("4")[..2], catalog.Match("% increased Skill Speed")];
        session.Read(partly); session.Pick(2); session.Read(Set("4"));
        Expect(session.Confirm() && session.Taken is [(1, "Gain 1 Rage on Melee Hit")], "an option read only the second time keeps the choice");
        session.Read(partly); session.Pick(2);
        Expect(session.Confirm() && session.Slot == 3, "an unread option still counts as a reveal");

        var reader = new OptionReader(catalog);
        Expect(Task.Run(() => HoverChecks.InventoryAsync(reader)).Result, "inventory hover reads the exact roll and rejects corrupted Hearts");
        using (var empty = new Bitmap(1051, 510)) Expect(Task.Run(() => reader.ReadAsync(empty)).Result.All(o => !o.Likely), "nothing to read");
        using (var known = new Bitmap(typeof(OptionReader).Assembly.GetManifestResourceStream("reroll.png")!)) using (var empty = new Bitmap(94, 94)) Expect(reader.Rerolls(known) && !reader.Rerolls(empty), "the reroll button");
        using (var known = new Bitmap(typeof(OptionReader).Assembly.GetManifestResourceStream("well-heart.png")!)) using (var arrows = new Bitmap(typeof(OptionReader).Assembly.GetManifestResourceStream("reroll.png")!)) using (var empty = new Bitmap(106, 106))
            Expect(OptionReader.IsHeart(reader.HeartLikeness(known)) && !OptionReader.IsHeart(reader.HeartLikeness(arrows)) && !OptionReader.IsHeart(reader.HeartLikeness(empty)), "the Heart in the Well");
        Expect(layout.Item.Contains(1257, 732) && middlePlace.Item.Contains(1920, 732) && rightPlace.Item.Contains(2583, 732), "the place for the item");
        foreach (var text in new[] { "Place an item with an Unrevealed Desecrated Modifier into the slot to reveal its options, then select one to be placed on the item.", "This item does not have a Desecrated Modifier." })
            Expect(!catalog.Match(text).Likely, "text of the empty Well");
        Expect(new[] { "THE WELL OF SOULS", "THE WELL OF", "WELL", "SOULS" }.All(OptionReader.Names), "the name of the Well");
        Expect(!new[] { "HEART OF THE WELL", "Heart of the Well", "OF THE WELL", "DIAMOND", "" }.Any(OptionReader.Names), "the name of a Heart is not the Well");
        // Optional pictures of the title's place, named open-… or closed-…. Of the whole strip: open-p1-… for the middle.
        var titles = Path.Combine(folder, "well");
        foreach (var file in Directory.Exists(titles) ? Directory.GetFiles(titles, "*.png") : [])
        {
            using var title = new Bitmap(file);
            var (name, well) = (Path.GetFileName(file), Task.Run(() => reader.WellAsync(title)).Result);
            Expect(well is not null == name.StartsWith("open"), $"title of the Well: {name}");
            if (name.StartsWith("open-p") && well is { } middle) Expect(Layout.PlaceAt(middle) == name[6] - '0', $"place of the Well: {name}, at {middle:0.00}");
        }
        // Optional pictures of the place for the reroll button, named button-… with it and anything else without.
        var corners = Path.Combine(folder, "reroll");
        foreach (var file in Directory.Exists(corners) ? Directory.GetFiles(corners, "*.png") : [])
        {
            using var corner = new Bitmap(file);
            Expect(reader.Rerolls(corner) == Path.GetFileName(file).StartsWith("button"), $"reroll button: {Path.GetFileName(file)}");
        }
        // Optional pictures of the place for the item, named heart-… with a Heart and anything else with another item or none.
        var items = Path.Combine(folder, "item");
        var likeness = (Directory.Exists(items) ? Directory.GetFiles(items, "*.png") : []).Order().ToDictionary(file => Path.GetFileName(file), file =>
        {
            using var item = new Bitmap(file);
            var alike = reader.HeartLikeness(item);
            Expect(OptionReader.IsHeart(alike) == Path.GetFileName(file).StartsWith("heart"), $"item in the Well: {Path.GetFileName(file)}, {alike:0.00}");
            return Math.Round(alike, 2);
        });
        var files = Directory.GetFiles(folder, "*.png").Order().Select(file =>
        {
            using var picture = new Bitmap(file);
            var options = Task.Run(() => reader.ReadAsync(picture)).Result;
            return new { file = Path.GetFileName(file), options = options.Select(o => new { o.Raw, o.Text, ok = o.Ok, score = Math.Round(o.Score, 2) }).ToArray() };
        }).ToArray();
        File.WriteAllText(output, JsonSerializer.Serialize(new { ocr = reader.Language, failures, likeness, files }, Program.Json));
        return failures.Count;
    }

    /// <summary>Stand-in prices for the drawing checks.</summary>
    private static Tag[] Sample(IReadOnlyList<ModMatch> options) => options.Select((o, i) => !o.Ok ? new Tag("?", "not recognized", false) : i == 2 ? new Tag("10 div", "84 offers", true, "List for 9 div", Rivals: "10 equal from 10 div") : i == 0 ? new Tag("20c", "price 2 h old", false, Warn: true, Chip: "bad fit") : new Tag("10c+", "not checked yet", false)).ToArray();
    private static Need[] Needs(Need good, Need best) => [good, best];
    private static Share[] Bar(double poor, double good, double best, string rare = "<1%") => [.. new[] { poor, good, best }.Select((p, i) => new Share(i, p, p < 0.01 ? rare : $"{p:0%}".Replace(" ", ""))).Where(p => p.Part > 0)];

    /// <summary>The whole way without the game: image, text recognition, price side, drawn overlay. taken: "1=text;2=text".</summary>
    public static int Price(ModCatalog catalog, int slot, string image, string target, string taken)
    {
        var layout = new Layout(new(0, 0, 3840, 2160));
        using var panel = new Bitmap(image);
        var options = Task.Run(() => new OptionReader(catalog).ReadAsync(panel)).Result;
        var chosen = taken.Split(';', StringSplitOptions.RemoveEmptyEntries).Select(t => (int.Parse(t[..1]), t[2..])).ToArray();
        var log = new System.Collections.Concurrent.ConcurrentQueue<string>();
        using var final = new ManualResetEventSlim();
        PriceAnswer? last = null;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        using (var pricer = new Pricer(background: false))
        {
            pricer.Logged += text => log.Enqueue(text);
            pricer.StatusChanged += text => log.Enqueue(text);
            pricer.Answered += answer => { last = answer; log.Enqueue($"{clock.ElapsedMilliseconds} ms {JsonSerializer.Serialize(answer, Program.Json)}"); if (answer.Final) final.Set(); };
            pricer.Ask(1, slot, chosen, options.Select(o => o.Text));
            final.Wait(TimeSpan.FromSeconds(90));
        }
        File.WriteAllLines(target + ".txt", log);
        if (last is null) return 1;
        using var screen = new Bitmap(3840, 2160);
        using var g = Graphics.FromImage(screen);
        g.Clear(Color.FromArgb(24, 40, 20));
        g.DrawImage(panel, layout.Options);
        var (overlay, position) = OverlayWindow.Render(layout, last.Header, last.Tags, pause: last.Pause(DateTimeOffset.Now));
        using (overlay) g.DrawImage(overlay, position);
        using var part = screen.Clone(new(700, 820, 1600, 780), screen.PixelFormat);
        part.Save(target);
        return last.Final ? 0 : 1;
    }

    /// <summary>Draws answers of the price side, one per line in a file, over a picture of the game or of the options alone. Each goes to a picture of its own, numbered from 1.</summary>
    public static int Draw(string answers, string image, string target)
    {
        using var picture = new Bitmap(image);
        var whole = picture.Width >= 1600;
        var layout = new Layout(whole ? new(Point.Empty, picture.Size) : new(0, 0, 3840, 2160));
        foreach (var (line, i) in File.ReadLines(answers).Select((l, i) => (l, i + 1)))
        {
            var answer = JsonSerializer.Deserialize<PriceAnswer>(line, JsonSerializerOptions.Web)!;
            using var screen = new Bitmap(layout.Client.Width, layout.Client.Height);
            using var g = Graphics.FromImage(screen);
            g.Clear(Color.FromArgb(24, 40, 20));
            g.DrawImage(picture, whole ? layout.Client : layout.Options);
            var (overlay, position) = OverlayWindow.Render(layout, answer.Header, answer.Tags, !answer.Omen, spin: answer.Final ? -1 : 3, reroll: answer.Reroll, likely: answer.Likely, retry: answer.Retry);
            using (overlay) g.DrawImage(overlay, position);
            screen.Save(Path.ChangeExtension(target, $".{i}.png"));
        }
        return 0;
    }

    public static int Preview(ModCatalog catalog, string image, string target)
    {
        var layout = new Layout(new(0, 0, 3840, 2160));
        using var panel = new Bitmap(image);
        using var screen = new Bitmap(3840, 2160);
        using var g = Graphics.FromImage(screen);
        g.Clear(Color.FromArgb(24, 40, 20));
        g.DrawImage(panel, layout.Options);
        using var region = screen.Clone(layout.Options, screen.PixelFormat);
        var options = Task.Run(() => new OptionReader(catalog).ReadAsync(region)).Result;
        var (overlay, position) = OverlayWindow.Render(layout, "Reveal 4/4 · search paused", Sample(options), pause: new PriceAnswer(0, "", [], true, LockedUntil: DateTimeOffset.Now.AddSeconds(372).ToUnixTimeMilliseconds()).Pause(DateTimeOffset.Now));
        using (overlay) g.DrawImage(overlay, position);
        using var part = screen.Clone(new(700, 820, 1600, 780), screen.PixelFormat);
        part.Save(target);
        g.Clear(Color.FromArgb(24, 40, 20));
        g.DrawImage(panel, layout.Options);
        (overlay, position) = OverlayWindow.Render(layout, "Reveal 4/4 · checking your mods", Sample(options), spin: 3);
        using (overlay) g.DrawImage(overlay, position);
        using var busy = screen.Clone(new(700, 820, 1600, 780), screen.PixelFormat);
        busy.Save(Path.ChangeExtension(target, ".busy.png"));
        g.Clear(Color.FromArgb(24, 40, 20));
        (overlay, position) = OverlayWindow.Render(layout, "", [], false, new Notice(DateTimeOffset.Now.AddSeconds(372).ToUnixTimeMilliseconds(), Rest: true).Line(DateTimeOffset.Now));
        using (overlay) g.DrawImage(overlay, position);
        foreach (var (name, header, gaps) in new[] { ("omen", "Omen of Abyssal Echoes", ""), ("omen-long", "Omen of Abyssal Echoes · live search failed", "close · some prices missing"), ("omen-checking", "Omen of Abyssal Echoes · checking", "some prices missing") })
        {
            var (advice, _) = OverlayWindow.Render(layout, header, [new("Not worth it", "adds about 1.1 div, costs 2.4 div", false, gaps)], false);
            using (advice) advice.Save(Path.ChangeExtension(target, $".{name}.png"));
        }
        using var alone = screen.Clone(new(700, 820, 1600, 780), screen.PixelFormat);
        alone.Save(Path.ChangeExtension(target, ".notice.png"));
        foreach (var (name, text) in new[] { ("running", "Heart Overlay v0.20.10 is running"), ("update", "Heart Overlay updating to v0.20.10"), ("updated", "Heart Overlay updated to v0.20.10"), ("version", "Heart Overlay v0.20.10 is out · right-click the tray icon to update") })
        {
            g.Clear(Color.FromArgb(24, 40, 20));
            (overlay, position) = OverlayWindow.RenderMessage(layout, text);
            using (overlay) g.DrawImage(overlay, position);
            using var message = screen.Clone(new(1570, 1809, 700, 300), screen.PixelFormat);
            message.Save(Path.ChangeExtension(target, $".{name}.png"));
        }
        g.Clear(Color.FromArgb(24, 40, 20));
        g.DrawImage(panel, layout.Options);
        var both = new Need(2, "6–25 div", ["Extra Chaos", "Rage on Hit"], true);
        (overlay, position) = OverlayWindow.Render(layout, "Reveal 1/4", [new("10c", "", true, Chip: "Ø 22c · best chance", Most: new("25 div", 2), Bar: Bar(0.63, 0.35, 0.02), Needs: Needs(new(1, "1 div", ["Extra Fire", "Extra Cold", "Extra Chaos", "Skill Speed"]), both)),
            new("10c", "", false, Chip: "Ø 21c", Most: new("25 div", 2), Bar: Bar(0.77, 0.21, 0.02), Needs: Needs(new(1, "1.6 div", ["Extra Fire", "Life on Kill"], true, true), both)),
            new("1.1+ div", "", false, Warn: true, Chip: "Ø 10.4+ div · bad fit", Most: new("38 div", 2), Bar: Bar(0.6, 0.37, 0.03), Needs: Needs(new(1, "1.3–1.9 div", ["Extra Chaos", "Ice Crystal", "Minion Phys Reduction", "Life on Poison Kill"]), new(2, "8.5–38 div", ["Extra Fire", "Extra Lightning", "Extra Cold", "Cooldown"])))]);
        using (overlay) g.DrawImage(overlay, position);
        using var average = screen.Clone(new(700, 820, 1600, 780), screen.PixelFormat);
        average.Save(Path.ChangeExtension(target, ".average.png"));
        // Full HD: the smallest the icons get.
        var half = new Layout(new(0, 0, 1920, 1080));
        using (var hd = new Bitmap(1920, 1080))
        {
            using var small = Graphics.FromImage(hd);
            small.Clear(Color.FromArgb(24, 40, 20));
            small.DrawImage(panel, half.Options);
            (overlay, position) = OverlayWindow.Render(half, "Reveal 4/4 · final price 15 div", [new("40c", "price 2 h old", false), new("1.1 div", "72 offers", true, "Reforge", Chip: "best demand", Rivals: "2 equal from 1.1 div", Reforge: true), new("20c", "", false, Chip: "Ø 6.2 div", Most: new("20 div", 2), Bar: Bar(0.33, 0.34, 0.33), Needs: Needs(new(1, "1 div", ["Ice Crystal", "Minion Revive", "Thorns Crit", "Evasion"]), new(2, "10–20 div", ["Extra Chaos", "Extra Lightning", "Extra Fire", "Cooldown"])))]);
            using (overlay) small.DrawImage(overlay, position);
            using var corner = hd.Clone(new(350, 410, 800, 390), hd.PixelFormat);
            corner.Save(Path.ChangeExtension(target, ".fullhd.png"));
        }
        g.Clear(Color.Black);
        (overlay, position) = OverlayWindow.Render(layout, "Final price 1.1 div · reroll now", [new("1.1 div", "72 offers", false), new("1.1 div", "72 offers", false), new("1.1 div", "72 offers", false)], reroll: true);
        using (overlay) g.DrawImage(overlay, position);
        using var reroll = screen.Clone(new(597, 376, 1794, 1371), screen.PixelFormat);
        reroll.Save(Path.ChangeExtension(target, ".reroll.png"));
        g.Clear(Color.Black);
        (overlay, position) = OverlayWindow.Render(layout, "Reroll likely · searching live 1/3", [new("20c", "price 2 h old", false), new("20c", "price 2 h old", false), new("1 div", "price 2 h old", false)], spin: 3, reroll: true, likely: true);
        using (overlay) g.DrawImage(overlay, position);
        using var likely = screen.Clone(new(597, 376, 1794, 1371), screen.PixelFormat);
        likely.Save(Path.ChangeExtension(target, ".likely.png"));
        return 0;
    }

    /// <summary>Draws the settings window without showing it, and checks which keys are taken.</summary>
    public static int SettingsWindow(string target)
    {
        using var window = new SettingsWindow(new(), _ => true, _ => @"C:\Program Files (x86)\Grinding Gear Games\Path of Exile 2\logs\Client.txt") { StartPosition = FormStartPosition.Manual, Location = new(-20000, -20000), ShowInTaskbar = false };
        window.Show();
        Application.DoEvents();
        using var picture = new Bitmap(window.Width, window.Height);
        window.DrawToBitmap(picture, new(Point.Empty, window.Size));
        picture.Save(target);
        Keys[] good = [Keys.F7, Keys.Control | Keys.R, Keys.Shift | Keys.F9, Keys.Insert], bad = [Keys.R, Keys.Shift | Keys.R, Keys.Escape, Keys.D1, Keys.Enter, Keys.Alt | Keys.F4];
        var changed = new Settings(Keys.Control | Keys.R, Keys.Shift | Keys.F9, @"D:\Games\PoE 2", false, 1.5m, false, true);
        // In a folder of its own: the user's settings stay as they are.
        var own = Directory.CreateTempSubdirectory("heart-overlay-");
        Settings loaded, before;
        decimal[] converted;
        try { var file = Path.Combine(own.FullName, "settings.json"); new Settings().Save(file); changed.Save(file); loaded = Settings.Load(file);
            // Written by a version that did not know the limit yet.
            File.WriteAllText(file, "{\"ReadAgain\":\"F7\",\"NewHeart\":\"F8\",\"GameFolder\":\"\",\"AutoUpdate\":false}"); before = Settings.Load(file);
            // The limit in chaos from before.
            converted = [.. new[] { 25, 0, 40, 1, 5000 }.Select(chaos => { File.WriteAllText(file, $"{{\"ReforgeUpTo\":{chaos}}}"); return Settings.Load(file).ReforgeUpTo; })]; }
        finally { own.Delete(true); }
        return good.All(k => Settings.Refusal(k) is null) && bad.All(k => Settings.Refusal(k) is not null) && loaded == changed && before == new Settings(AutoUpdate: false) && converted.SequenceEqual([1, 0, 1.6m, 0.1m, 1]) ? 0 : 1;
    }

    /// <summary>Finding the game's log, tried out in an empty folder. The result is written to found.txt there.</summary>
    public static int Places(string folder)
    {
        string Install(string name, int minutesAgo)
        {
            var log = Path.Combine(Directory.CreateDirectory(Path.Combine(folder, name, "logs")).FullName, "Client.txt");
            File.WriteAllText(log, "");
            File.SetLastWriteTimeUtc(log, DateTime.UtcNow.AddMinutes(-minutesAgo));
            return log;
        }
        var older = Install("older", 60);
        var newer = Install("new er", 5);
        string[] places = [Path.Combine(folder, "older"), Path.Combine(folder, "missing"), Path.Combine(folder, "new er")];
        const string steam = "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"C:\\\\Program Files (x86)\\\\Steam\"\n\t}\n\t\"1\"\n\t{\n\t\t\"path\"\t\t\"E:\\\\Spiele\"\n\t}\n}";
        (string Name, bool Ok)[] results = [
            ("the most recently used installation wins", GameLog.Newest(places) == newer),
            ("the user's choice goes first", GameLog.Find(places[0]) == older),
            ("the folder logs may be chosen too", GameLog.InFolder(Path.Combine(places[0], "logs")) == older),
            ("nothing found is no error", GameLog.Newest([places[1], ""]) is null),
            ("Steam libraries on other drives", GameLog.SteamLibraries(steam).SequenceEqual([@"C:\Program Files (x86)\Steam", @"E:\Spiele"])),
            ("Epic", GameLog.EpicFolder("{\"DisplayName\":\"Path of Exile 2\",\"InstallLocation\":\"F:\\\\PoE2\"}") == @"F:\PoE2" && GameLog.EpicFolder("{\"DisplayName\":\"Other\",\"InstallLocation\":\"F:\"}") is null),
            ("a damaged entry of Epic is skipped", new[] { "[]", "", "{", "{\"DisplayName\":7}", "{\"DisplayName\":\"\\uD800\"}", "{\"DisplayName\":\"Path of Exile 2\",\"InstallLocation\":[]}" }.All(m => GameLog.EpicFolder(m) is null)),
            ("saved prices require all four rolls and the Heart title", HoverChecks.Match()),
            ("tray menu fits the work area and hover captures edge tooltips", HoverChecks.Placement()),
            .. Early()];
        results = [.. results, .. Update(folder)];
        File.WriteAllLines(Path.Combine(folder, "found.txt"), results.Select(r => $"{(r.Ok ? "ok" : "FAILED")} {r.Name}").Append($"this computer: {GameLog.Find() ?? "none"}"));
        return results.All(r => r.Ok) ? 0 : 1;
    }

    /// <summary>Choices made before the options were read, and options that could not be read.</summary>
    private static (string Name, bool Ok)[] Early()
    {
        ModMatch Known(string text) => new(text, text, text, [], 1);
        ModMatch Unknown() => new("x", null, "x", [], 0.6);
        var session = new Session();
        session.Read([Known("a"), Known("b"), Known("c")]);
        session.Pick(1);
        session.Drop();
        var dropped = !session.Confirm() && session.Slot == 1 && session.Taken.Count == 0;
        session.ConfirmUnread();
        var counted = session.Slot == 2 && session.Taken.SequenceEqual([(1, "")]) && session.Options is null;
        session.Read([Unknown(), Unknown(), Unknown()]);
        session.Pick(0);
        var unread = session.Confirm() && session.Slot == 3;
        session.Read([Known("a"), Unknown(), Unknown()]);
        session.Pick(0);
        session.MayBeNew();
        session.Read([Known("a"), Unknown(), Unknown()]);
        var same = session.Picked == 0;
        session.Read([Known("a") with { Text = "a, another roll" }, Unknown(), Unknown()]);
        same &= session.Picked == 0;
        session.MayBeNew();
        session.Read([Unknown(), Known("d"), Known("e")]);
        var rerolled = session.Picked == -1;
        session.ConfirmUnread();
        session.ConfirmUnread();
        return [
            ("options that are gone cannot be confirmed", dropped),
            ("a choice made before the options were read counts", counted && unread),
            ("the choice stays with another roll read, after a click on reroll only for the same options", same && rerolled),
            ("after the fourth one a new Heart begins", session.Slot == 1 && session.Taken.Count == 0)];
    }

    /// <summary>Reading GitHub's answer and changing the files, without a network.</summary>
    private static (string Name, bool Ok)[] Update(string folder)
    {
        const string from = "https://github.com/a/b/releases/download/";
        var sum = new string('a', 64);
        string Answer(string tag, string url, string digest) => JsonSerializer.Serialize(new { tag_name = tag, assets = new[] { new { name = "HeartOverlay-9-setup.exe", browser_download_url = url, digest } } });
        Release? Read(string tag, string url = from + "v9/x.exe", string? digest = null, string? package = "-setup.exe") => Updates.Read(Answer(tag, url, digest ?? "sha256:" + sum), new(1, 2, 0), package, from);
        string Side(string name, params (string File, string Text)[] files)
        {
            var side = Path.Combine(folder, name);
            foreach (var (file, text) in files) { Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(side, file))!); File.WriteAllText(Path.Combine(side, file), text); }
            return side;
        }
        var fresh = Side("fresh", ("a.txt", "new"), (@"in\b.txt", "new"), ("c.txt", "new"));
        var old = Side("old", ("a.txt", "old"), (@"in\b.txt", "old"), (@"userdata\keep.txt", "mine"));
        string[] files = ["a.txt", @"in\b.txt", "c.txt"];
        bool failed;
        // A file in use: nothing may change.
        using (File.Open(Path.Combine(old, @"in\b.txt"), FileMode.Open, FileAccess.Read, FileShare.Read)) failed = !Updates.Swap(fresh, old, files);
        string Text(string file) => File.ReadAllText(Path.Combine(old, file));
        var restored = Text("a.txt") == "old" && Text(@"in\b.txt") == "old" && !File.Exists(Path.Combine(old, "c.txt"));
        // The new file is in use when the old one has to come back: the old one must not be lost.
        var place = Path.Combine(old, "a.txt");
        File.Move(place, place + ".old");
        bool kept;
        using (var other = File.Open(place, FileMode.CreateNew, FileAccess.Write, FileShare.None)) kept = !Updates.Restore(place, 2) && File.ReadAllText(place + ".old") == "old";
        kept &= Updates.Restore(place) && Text("a.txt") == "old";
        // A file missing since a failed update comes back, also when the next try fails as well.
        File.Move(place, place + ".old");
        using (File.Open(Path.Combine(old, @"in\b.txt"), FileMode.Open, FileAccess.Read, FileShare.Read)) kept &= !Updates.Swap(fresh, old, files) && Text("a.txt") == "old" && Text(@"in\b.txt") == "old";
        var swapped = Updates.Swap(fresh, old, files);
        return [
            ("a newer version is offered with its file", Read("v1.3.0") is { Download: from + "v9/x.exe" } found && found.Sha256 == sum && found.Version == new Version(1, 3, 0)),
            ("the same and older versions are not", Read("v1.2") is null && Read("1.1.9") is null && Read("nightly") is null),
            ("a file from elsewhere or without a checksum is not installed", Read("v2.0", "https://example.com/x.exe") is { Download: null } && Read("v2.0", digest: "") is { Download: null }),
            ("a build of one's own only tells", Read("v2.0", package: null) is { Download: null }),
            ("a failed update leaves the old version", failed && restored),
            ("a file that cannot be put back at once is not lost", kept),
            ("an update replaces the files and keeps the user's data", swapped && files.All(f => Text(f) == "new") && Text(@"userdata\keep.txt") == "mine" && Directory.GetFiles(old, "*", SearchOption.AllDirectories).Length == 4)];
    }

    public static int Show(ModCatalog catalog, string image, string target)
    {
        var screen = Screen.AllScreens.FirstOrDefault(s => !s.Primary) ?? Screen.PrimaryScreen!;
        var layout = new Layout(screen.Bounds);
        using var panel = new Bitmap(image);
        using var scaled = new Bitmap(panel, layout.Options.Size);
        using var game = new Backdrop { Bounds = layout.Options, BackgroundImage = scaled };
        using var overlay = new OverlayWindow();
        var front = Native.GetForegroundWindow();
        game.Show();
        game.Bounds = layout.Options;
        Wait(400);
        using var picture = Native.Photo(layout.Options);
        var options = Task.Run(() => new OptionReader(catalog).ReadAsync(picture)).Result;
        overlay.Display(layout, "Reveal 4/4 · search paused", Sample(options));
        Wait(300);
        // Losing and regaining the focus must not lose the picture.
        overlay.Visible = false;
        Wait(200);
        overlay.Visible = true;
        Wait(1000);
        var area = Rectangle.Inflate(layout.Options, 40, 60);
        area.Width += (int)(470 * layout.Scale);
        using var result = Native.Photo(area);
        var framed = Enumerable.Range(0, result.Height).Any(y => result.GetPixel(result.Width / 3, y) is { G: > 200, R: < 120, B: < 150 });
        result.Save(target);
        var row = layout.Row(1);
        var clickThrough = Native.WindowFromPoint(new(row.X + 5, row.Y + 5)) == game.Handle;
        File.WriteAllText(target + ".txt", $"monitor {screen.Bounds}, read {options.Count(o => o.Ok)}/3, click-through {clickThrough}, frame visible {framed}, focus unchanged {front == Native.GetForegroundWindow()}");
        return framed && clickThrough ? 0 : 1;

        static void Wait(int ms) { var end = Environment.TickCount64 + ms; while (Environment.TickCount64 < end) { Application.DoEvents(); Thread.Sleep(10); } }
    }

    /// <summary>Stands in for the game window; never takes the focus.</summary>
    private sealed class Backdrop : Form
    {
        public Backdrop() { FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; ShowInTaskbar = false; BackgroundImageLayout = ImageLayout.None; }
        protected override bool ShowWithoutActivation => true;
        protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= Native.ExNoActivate | Native.ExToolWindow | Native.ExTopmost; return p; } }
    }
}
