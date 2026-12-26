namespace HeartOverlay;

/// <summary>NotifyIcon can position its popup in the taskbar. Clamp the final, DPI-scaled size
/// to the work area of the monitor where the user opened it, including negative origins.</summary>
internal sealed class TrayMenu : ContextMenuStrip
{
    private Point _anchor;

    protected override void OnOpening(System.ComponentModel.CancelEventArgs e)
    {
        _anchor = Cursor.Position;
        base.OnOpening(e);
    }

    protected override void OnOpened(EventArgs e)
    {
        base.OnOpened(e);
        // Moving to a different display can finish resizing the items after Opened.
        AdjustPosition();
        if (Visible && IsHandleCreated) BeginInvoke(AdjustPosition);
    }

    private void AdjustPosition()
    {
        if (IsDisposed || !Visible) return;
        var work = Screen.FromPoint(_anchor).WorkingArea;
        var target = Fit(Bounds, work, Math.Max(4, DeviceDpi / 20));
        if (target != Location) Location = target;
    }

    internal static Point Fit(Rectangle menu, Rectangle work, int gap)
    {
        static int FitAxis(int current, int start, int space, int length, int gap)
        {
            var margin = Math.Min(gap, Math.Max(0, (space - length) / 2));
            return Math.Clamp(current, start + margin, Math.Max(start + margin, start + space - length - margin));
        }
        return new(FitAxis(menu.X, work.X, work.Width, menu.Width, gap), FitAxis(menu.Y, work.Y, work.Height, menu.Height, gap));
    }
}
