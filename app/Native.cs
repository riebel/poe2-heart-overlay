using System.Runtime.InteropServices;
using System.Text;

namespace HeartOverlay;

internal static class Native
{
    public const int WmInput = 0x00FF, WmHotkey = 0x0312;
    public const int ExLayered = 0x80000, ExTransparent = 0x20, ExNoActivate = 0x08000000, ExToolWindow = 0x80, ExTopmost = 0x8;

    [StructLayout(LayoutKind.Sequential)] private struct RawInputDevice { public ushort UsagePage, Usage; public uint Flags; public IntPtr Target; }
    [StructLayout(LayoutKind.Sequential)] private struct RawInputHeader { public uint Type, Size; public IntPtr Device, WParam; }
    [StructLayout(LayoutKind.Sequential)] private struct RawMouse { public ushort Flags; private ushort _pad; public ushort ButtonFlags, ButtonData; public uint RawButtons; public int X, Y; public uint Extra; }
    [StructLayout(LayoutKind.Sequential)] private struct RawInput { public RawInputHeader Header; public RawMouse Mouse; }
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] private struct Blend { public byte Op, Flags, Alpha, Format; }

    [DllImport("user32.dll", SetLastError = true)] private static extern bool RegisterRawInputDevices(RawInputDevice[] devices, uint count, uint size);
    [DllImport("user32.dll")] private static extern uint GetRawInputData(IntPtr handle, uint command, out RawInput data, ref uint size, uint headerSize);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll", SetLastError = true)] private static extern bool BitBlt(IntPtr target, int x, int y, int width, int height, IntPtr source, int sourceX, int sourceY, int operation);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool UpdateLayeredWindow(IntPtr window, IntPtr screen, ref Point position, ref Size size, IntPtr source, ref Point origin, int key, ref Blend blend, int flags);

    /// <summary>Passive mouse input: unlike a hook it cannot delay the mouse or change a click.</summary>
    public static void ListenToMouse(IntPtr window)
    {
        const uint inputSink = 0x100;
        RawInputDevice[] devices = [new() { UsagePage = 1, Usage = 2, Flags = inputSink, Target = window }];
        if (!RegisterRawInputDevices(devices, 1, (uint)Marshal.SizeOf<RawInputDevice>())) throw new System.ComponentModel.Win32Exception();
    }
    public static bool IsLeftRelease(IntPtr handle)
    {
        var size = (uint)Marshal.SizeOf<RawInput>();
        var read = GetRawInputData(handle, 0x10000003, out var data, ref size, (uint)Marshal.SizeOf<RawInputHeader>());
        return read != uint.MaxValue && data.Header.Type == 0 && (data.Mouse.ButtonFlags & 0x0002) != 0;
    }

    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    /// <summary>Escape is down or was pressed since the last call. Only looks, the game still gets the key.</summary>
    public static bool EscapePressed() => GetAsyncKeyState((int)Keys.Escape) != 0;

    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint kind);
    /// <summary>W, A, S and D by their place on the keyboard, whatever is printed on them, and the arrows.</summary>
    private static readonly int[] Walking = [.. new uint[] { 0x11, 0x1E, 0x1F, 0x20 }.Select(place => (int)MapVirtualKey(place, 1)), (int)Keys.Up, (int)Keys.Left, (int)Keys.Down, (int)Keys.Right];
    /// <summary>The bits of the keys to walk with.</summary>
    public const int WalkBits = 0xFF;
    /// <summary>Which keys to walk with, and after them which of the game's keys for its windows, are down or were pressed since the last call, one bit each. Asks for no other key.</summary>
    public static int HeldKeys(int[] windows) => Walking.Concat(windows).Select((key, i) => GetAsyncKeyState(key) != 0 ? 1 << i : 0).Sum();

    /// <summary>Client area of the game in screen pixels, or null while another window is in front.</summary>
    public static Rectangle? GameInFront()
    {
        var window = GetForegroundWindow();
        var title = new StringBuilder(64);
        if (GetWindowText(window, title, title.Capacity) == 0 || title.ToString() != "Path of Exile 2") return null;
        var origin = Point.Empty;
        return GetClientRect(window, out var r) && r.Bottom > 0 && ClientToScreen(window, ref origin) ? new(origin.X, origin.Y, r.Right, r.Bottom) : null;
    }

    /// <summary>Screen pixels including the overlay itself, so it has to be hidden before the options are read.</summary>
    public static Bitmap Photo(Rectangle area)
    {
        var picture = new Bitmap(area.Width, area.Height);
        using var g = Graphics.FromImage(picture);
        IntPtr screen = GetDC(IntPtr.Zero), target = g.GetHdc();
        try { if (!BitBlt(target, 0, 0, area.Width, area.Height, screen, area.X, area.Y, 0x40CC0020)) throw new System.ComponentModel.Win32Exception(); }
        finally { g.ReleaseHdc(target); ReleaseDC(IntPtr.Zero, screen); }
        return picture;
    }

    public static void Present(IntPtr window, Bitmap picture, Point position, byte alpha = 255)
    {
        IntPtr screen = GetDC(IntPtr.Zero), memory = CreateCompatibleDC(screen), bitmap = picture.GetHbitmap(Color.FromArgb(0)), old = SelectObject(memory, bitmap);
        try
        {
            var size = picture.Size;
            var origin = Point.Empty;
            var blend = new Blend { Alpha = alpha, Format = 1 };
            if (!UpdateLayeredWindow(window, screen, ref position, ref size, memory, ref origin, 0, ref blend, 2)) throw new System.ComponentModel.Win32Exception();
        }
        finally { SelectObject(memory, old); DeleteObject(bitmap); DeleteDC(memory); ReleaseDC(IntPtr.Zero, screen); }
    }
}
