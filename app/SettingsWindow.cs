namespace HeartOverlay;

/// <summary>Click a field, press the key, save. isFree: whether no other program holds the key. findLog: the game's log for a chosen folder, or for none.</summary>
internal sealed class SettingsWindow : Form
{
    private readonly KeyBox _read, _new;
    private readonly Label _message = new() { AutoSize = true, ForeColor = Color.Firebrick, MaximumSize = new(360, 0), Margin = new(3, 6, 3, 6) };
    private readonly Label _place = new() { AutoSize = true, ForeColor = SystemColors.GrayText, MaximumSize = new(360, 0), Margin = new(3, 0, 3, 8) };
    private readonly CheckBox _updates, _tell, _hover;
    private readonly NumericUpDown _reforge = new() { Maximum = Settings.MostDivines, DecimalPlaces = 1, Increment = 0.1m, Width = 170, TextAlign = HorizontalAlignment.Center };
    private string _folder;
    public Settings Chosen => new(_read.Value, _new.Value, _folder, _updates.Checked, Math.Round(_reforge.Value, 1, MidpointRounding.AwayFromZero), _tell.Checked, _hover.Checked);

    public SettingsWindow(Settings settings, Func<Keys, bool> isFree, Func<string, string?> findLog)
    {
        (Text, Icon) = ("Heart Overlay settings", Environment.ProcessPath is { } path ? Icon.ExtractAssociatedIcon(path) : null);
        (FormBorderStyle, MaximizeBox, MinimizeBox, StartPosition) = (FormBorderStyle.FixedDialog, false, false, FormStartPosition.CenterScreen);
        (AutoScaleMode, AutoScaleDimensions) = (AutoScaleMode.Dpi, new(96, 96));
        (AutoSize, AutoSizeMode, Padding, Font) = (true, AutoSizeMode.GrowAndShrink, new(14), new("Segoe UI", 10));
        _read = new(settings.ReadAgain, Say);
        _new = new(settings.NewHeart, Say);
        _folder = settings.GameFolder;
        _reforge.Value = settings.ReforgeUpTo;
        _updates = new() { Text = "Install new versions automatically", AutoSize = true, Checked = settings.AutoUpdate, Margin = new(6, 6, 3, 6) };
        _tell = new() { Text = "Tell the price server which mod combinations have no price yet", AutoSize = true, Checked = settings.TellMissing, Margin = new(6, 0, 3, 6) };
        _hover = new() { Text = "Show saved Heart prices on hover (local screen reading, beta)", AutoSize = true, Checked = settings.HoverPrices, Margin = new(6, 0, 3, 6) };
        var grid = new TableLayoutPanel { AutoSize = true, ColumnCount = 2, Location = new(14, 14) };
        void Row(string text, Control field) { grid.Controls.Add(new Label { Text = text, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new(3, 8, 24, 8) }); grid.Controls.Add(field); }
        void Wide(Control control) { grid.Controls.Add(control); grid.SetColumnSpan(control, 2); }
        Wide(new Label { Text = "Click a field and press the key you want. The keys only work while the game is in front.", AutoSize = true, MaximumSize = new(360, 0), Margin = new(3, 0, 3, 10) });
        Row("Read the options again", _read);
        Row("Start a new Heart", _new);
        Row("Reforge up to (divines)", _reforge);
        var choose = new Button { Text = "Choose...", Width = 170, Height = _read.Height + 4 };
        Row("Folder of Path of Exile 2", choose);
        Wide(_place);
        Wide(_updates);
        Wide(_tell);
        Wide(_hover);
        Wide(_message);
        void ShowPlace() => _place.Text = findLog(_folder) is { } log ? $"Found: {Path.GetDirectoryName(Path.GetDirectoryName(log))}" : "Not found. Please choose the folder, so that the overlay knows when you are at the Well.";
        ShowPlace();
        choose.Click += (_, _) =>
        {
            using var dialog = new FolderBrowserDialog { Description = "Folder of Path of Exile 2", UseDescriptionForTitle = true, ShowNewFolderButton = false };
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            if (GameLog.InFolder(dialog.SelectedPath) is null) { Say("Path of Exile 2 has not been started from this folder yet: there is no logs\\Client.txt in it."); return; }
            _folder = dialog.SelectedPath;
            Say(null);
            ShowPlace();
        };
        var save = new Button { Text = "Save", AutoSize = true };
        var cancel = new Button { Text = "Cancel", AutoSize = true, DialogResult = DialogResult.Cancel };
        var standard = new Button { Text = "Defaults", AutoSize = true };
        standard.Click += (_, _) => { var values = new Settings(); (_read.Value, _new.Value, _folder, _updates.Checked, _reforge.Value, _tell.Checked, _hover.Checked) = (values.ReadAgain, values.NewHeart, values.GameFolder, values.AutoUpdate, values.ReforgeUpTo, values.TellMissing, values.HoverPrices); Say(null); ShowPlace(); };
        save.Click += (_, _) =>
        {
            if (_read.Value == _new.Value) { Say("Both fields have the same key."); return; }
            if (new[] { _read.Value, _new.Value }.FirstOrDefault(k => !isFree(k)) is var taken and not Keys.None) { Say($"Another program already uses {Settings.Name(taken)}. Please choose a different key."); return; }
            DialogResult = DialogResult.OK;
        };
        var buttons = new FlowLayoutPanel { AutoSize = true, Anchor = AnchorStyles.Right, Margin = new(0, 6, 0, 0) };
        buttons.Controls.AddRange(standard, cancel, save);
        Wide(buttons);
        Wide(new Label { Text = $"Heart Overlay v{Updates.Current} · by Riebel", AutoSize = true, ForeColor = SystemColors.GrayText, Font = new("Segoe UI", 8), Margin = new(3, 8, 3, 0) });
        Controls.Add(grid);
        CancelButton = cancel;
        ActiveControl = save;
    }

    private void Say(string? text) => _message.Text = text ?? "";

    /// <summary>Shows a key and takes the next one pressed.</summary>
    private sealed class KeyBox : TextBox
    {
        private readonly Action<string?> _say;
        private Keys _value;
        public KeyBox(Keys value, Action<string?> say)
        {
            _say = say;
            (ReadOnly, BackColor, Width, TextAlign, ShortcutsEnabled) = (true, SystemColors.Window, 170, HorizontalAlignment.Center, false);
            Value = value;
        }
        [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
        public Keys Value { get => _value; set { _value = value; Text = Settings.Name(value); } }
        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            // Moving on, closing and holding only a modifier stay what they are.
            if ((keyData & Keys.KeyCode) is Keys.Tab or Keys.Escape or Keys.ControlKey or Keys.ShiftKey or Keys.Menu || keyData == (Keys.Alt | Keys.F4)) return base.ProcessCmdKey(ref msg, keyData);
            var refusal = Settings.Refusal(keyData);
            _say(refusal);
            if (refusal is null) Value = keyData;
            return true;
        }
    }
}
