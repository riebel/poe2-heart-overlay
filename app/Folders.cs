namespace HeartOverlay;

/// <summary>Where the overlay keeps its data: next to the program in the portable version, otherwise in the user's local application data.</summary>
internal static class Folders
{
    /// <summary>This file next to the program makes it portable.</summary>
    public const string PortableMark = "portable.txt", PortableData = "userdata";
    public static bool IsPortable { get; } = File.Exists(Path.Combine(AppContext.BaseDirectory, PortableMark));
    public static string Data { get; } = Environment.GetEnvironmentVariable("HEART_DATA_DIR") is { Length: > 0 } chosen ? chosen
        : IsPortable ? Path.Combine(AppContext.BaseDirectory, PortableData)
        : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HeartOverlay");
    public static string Log => Path.Combine(Data, "log");
}
