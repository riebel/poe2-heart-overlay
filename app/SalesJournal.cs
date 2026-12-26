using System.Globalization;
using System.Text.Json;

namespace HeartOverlay;

/// <summary>Manual sale records keyed by the confirmation time. No game chat or account access.</summary>
internal sealed class SalesJournal : Form
{
    internal sealed record Heart(string At, string[] Mods, string Advice, string Estimate = "");
    internal sealed record Sale(decimal? Listed, decimal? Sold, decimal? Cost, decimal? Hours);
    private readonly string _file = Path.Combine(Folders.Data, "sales.json");
    private readonly Dictionary<string, Sale> _sales;
    private readonly DataGridView _grid = new()
    {
        Dock = DockStyle.Fill, AllowUserToAddRows = false, AllowUserToDeleteRows = false,
        RowHeadersVisible = false, MultiSelect = false, AutoSizeRowsMode = DataGridViewAutoSizeRowsMode.AllCells,
        SelectionMode = DataGridViewSelectionMode.CellSelect, BackgroundColor = SystemColors.Window
    };
    private readonly Label _summary = new() { AutoSize = true, Padding = new(0, 10, 0, 10) };

    public SalesJournal()
    {
        Text = "Heart Overlay · Sales journal";
        ClientSize = new(1100, 650);
        MinimumSize = new(830, 420);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Padding = new(15);
        _sales = File.Exists(_file) ? JsonSerializer.Deserialize<Dictionary<string, Sale>>(File.ReadAllText(_file)) ?? [] : [];
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3 };
        layout.RowStyles.Add(new(SizeType.AutoSize));
        layout.RowStyles.Add(new(SizeType.Percent, 100));
        layout.RowStyles.Add(new(SizeType.AutoSize));
        layout.Controls.Add(new Label { AutoSize = true, Text = "Enter prices in divines. Include the Heart and any Omen in cost. Leave unsold Hearts blank. Changes save locally on leaving a cell.", Padding = new(0, 0, 0, 12) });
        layout.Controls.Add(_grid);
        layout.Controls.Add(_summary);
        Controls.Add(layout);
        void Column(string name, int width, bool edit = false)
        {
            var c = _grid.Columns[_grid.Columns.Add(name, name)];
            c.ReadOnly = !edit;
            c.Width = width;
            c.SortMode = DataGridViewColumnSortMode.NotSortable;
            if (edit) c.DefaultCellStyle.BackColor = Color.FromArgb(235, 246, 255);
        }
        Column("Crafted", 140);
        Column("Modifiers", 330);
        _grid.Columns[1].AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill;
        _grid.Columns[1].DefaultCellStyle.WrapMode = DataGridViewTriState.True;
        Column("Advice", 205);
        foreach (var name in new[] { "Listed", "Sold", "Cost", "Hours" }) Column(name, 78, true);
        Column("Net", 76);
        var path = Path.Combine(Folders.Log, "overlay-log.jsonl");
        if (File.Exists(path))
        {
            using var log = new StreamReader(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite));
            foreach (var h in ReadHearts(log).Reverse())
            {
                var s = _sales.GetValueOrDefault(h.At);
                var index = _grid.Rows.Add(h.At[..19].Replace('T', ' '), string.Join(Environment.NewLine, h.Mods), h.Advice,
                    s?.Listed?.ToString() ?? "", s?.Sold?.ToString() ?? "", s?.Cost?.ToString() ?? "", s?.Hours?.ToString() ?? "", (s?.Sold - s?.Cost)?.ToString() ?? "");
                _grid.Rows[index].Tag = h.At;
            }
        }
        _grid.CellValidating += ValidateSale;
        _grid.CellEndEdit += (_, e) => _grid.Rows[e.RowIndex].ErrorText = "";
        FormClosing += (_, e) =>
        {
            if (!_grid.EndEdit() || !ValidateChildren()) e.Cancel = true;
        };
        Summary();
    }

    private void ValidateSale(object? sender, DataGridViewCellValidatingEventArgs e)
    {
        if (e.RowIndex < 0 || e.ColumnIndex is < 3 or > 6) return;
        var row = _grid.Rows[e.RowIndex];
        var key = (string)row.Tag!;
        var value = e.FormattedValue?.ToString()?.Trim() ?? "";
        decimal? number = null;
        if (value.Length > 0)
        {
            if (!decimal.TryParse(value.Replace(',', '.'), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var n) || n > 1000000000)
            {
                e.Cancel = true;
                row.ErrorText = "Enter a non-negative number or clear the cell.";
                return;
            }
            number = n;
        }
        var previous = _sales.GetValueOrDefault(key) ?? new Sale(null, null, null, null);
        var updated = e.ColumnIndex switch
        {
            3 => previous with { Listed = number }, 4 => previous with { Sold = number },
            5 => previous with { Cost = number }, _ => previous with { Hours = number }
        };
        if (updated == previous) return;
        try
        {
            var next = new Dictionary<string, Sale>(_sales) { [key] = updated };
            File.WriteAllText(_file + ".tmp", JsonSerializer.Serialize(next));
            File.Move(_file + ".tmp", _file, true);
            _sales[key] = updated;
            row.Cells[7].Value = updated.Sold - updated.Cost;
            Summary();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            e.Cancel = true;
            MessageBox.Show(this, ex.Message, "Sale could not be saved");
        }
    }

    private void Summary()
    {
        var sold = _sales.Values.Where(s => s.Sold.HasValue).ToArray();
        var closed = sold.Where(s => s.Cost.HasValue).ToArray();
        var totals = closed.Sum(s => s.Sold - s.Cost) ?? 0;
        var ratio = sold.Where(s => s.Listed > 0).Average(s => s.Sold / s.Listed);
        var hours = sold.Average(s => s.Hours);
        _summary.Text = $"{sold.Length} sold   ·   Net for {closed.Length} with cost recorded   {totals:0.##} div"
            + (ratio.HasValue ? $"   ·   Average sale / list   {ratio:P0}" : "")
            + (hours.HasValue ? $"   ·   Average time to sell   {hours:0.#} h" : "");
    }

    internal static IEnumerable<Heart> ReadHearts(TextReader log)
    {
        var mods = new List<string>();
        var picked = "";
        int index = -1;
        string[] advice = [], estimates = [];
        while (log.ReadLine() is { } line)
        {
            Heart? heart = null;
            try
            {
                using var doc = JsonDocument.Parse(line);
                var e = doc.RootElement.GetProperty("entry");
                switch (e.GetProperty("type").GetString())
                {
                    case "reset": mods.Clear(); estimates = []; advice = []; picked = ""; break;
                    case "read": estimates = []; advice = []; picked = ""; break;
                    case "prices":
                        estimates = e.GetProperty("Tags").EnumerateArray().Select(t => t.GetProperty("Title").GetString() ?? "").ToArray();
                        advice = e.GetProperty("Tags").EnumerateArray().Select(t =>
                            t.TryGetProperty("Note", out var note) && note.GetString() is { Length: > 0 } text ? text :
                            t.GetProperty("Title").GetString() ?? "").ToArray();
                        break;
                    case "pick":
                        index = e.GetProperty("row").GetInt32() - 1;
                        picked = e.GetProperty("mod").GetString() ?? "";
                        break;
                    case "confirm":
                        int slot = e.GetProperty("slot").GetInt32();
                        if (slot == 1) mods.Clear();
                        if (mods.Count == slot - 1 && picked.Length > 0) mods.Add(picked);
                        if (slot == 4 && doc.RootElement.GetProperty("at").GetString() is { Length: >= 19 } at)
                        {
                            if (e.TryGetProperty("mods", out var confirmed) && confirmed.GetArrayLength() == 4)
                            {
                                var estimate = e.TryGetProperty("estimate", out var price) ? price.GetString() ?? "" : "";
                                var note = e.TryGetProperty("advice", out var hint) ? hint.GetString() : null;
                                heart = new(at, [.. confirmed.EnumerateArray().Select(m => m.GetString() ?? "")], note ?? estimate, estimate);
                            }
                            else if (mods.Count == 4) heart = new(at, [.. mods], advice.ElementAtOrDefault(index) ?? "", estimates.ElementAtOrDefault(index) ?? "");
                        }
                        picked = "";
                        break;
                }
            }
            catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException) { continue; }
            if (heart is not null) yield return heart;
        }
    }
}
