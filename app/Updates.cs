using System.Diagnostics;
using System.IO.Compression;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;

namespace HeartOverlay;

/// <summary>A newer version. Without a download this copy cannot replace itself and only tells about it.</summary>
internal sealed record Release(Version Version, string? Download, string? Sha256);

/// <summary>
/// Asks GitHub for the newest release, downloads it and hands over to it. The setup replaces an installed copy;
/// the portable version is replaced by the new one, started from the unpacked archive.
/// </summary>
internal static class Updates
{
    private const string Program = "HeartOverlay.exe";
    private const long MaxBytes = 400L * 1024 * 1024;
    private static string Built(string key) => Assembly.GetExecutingAssembly().GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == key)?.Value ?? "";
    /// <summary>"owner/name", set by build.ps1. Empty in a build of one's own: nothing is asked.</summary>
    private static readonly string Repository = Built("Repository");
    /// <summary>Only in builds that try out the update itself: a local server in place of GitHub.</summary>
    private static readonly string TestServer = Built("UpdateServer");
    private static string Api => TestServer.Length > 0 ? TestServer : "https://api.github.com";
    private static string Site => TestServer.Length > 0 ? TestServer : "https://github.com";
    public static bool Possible => Repository.Length > 0;
    public static string Home => $"{Site}/{Repository}";
    public static string Page => $"{Home}/releases/latest";
    public static Version Current => Short(Assembly.GetExecutingAssembly().GetName().Version!);
    /// <summary>The name both the program and its setup know a running overlay by.</summary>
    public static string InstanceName => Built("InstanceName") is { Length: > 0 } name ? name : "HeartOverlay.SingleInstance";

    private static string Own => Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory);
    private static string Folder => Path.Combine(Folders.Data, "update");
    private static string AttemptPath => Path.Combine(Folders.Data, "update-attempt.json");
    private sealed record Attempt(string Version, DateTime At);

    /// <summary>The end of the file name of the release this copy came from, or null for a build of one's own.</summary>
    private static string? Package => Folders.IsPortable ? "-portable.zip" : File.Exists(Path.Combine(Own, "unins000.exe")) ? "-setup.exe" : null;

    private static HttpClient Client(TimeSpan timeout)
    {
        var client = new HttpClient { Timeout = timeout };
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("heart-overlay", Current.ToString()));
        return client;
    }

    public static async Task<Release?> NewerAsync()
    {
        using var client = Client(TimeSpan.FromSeconds(15));
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        using var answer = await client.GetAsync($"{Api}/repos/{Repository}/releases/latest");
        // No release yet.
        if (answer.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        answer.EnsureSuccessStatusCode();
        return Read(await answer.Content.ReadAsStringAsync(), Current, Package, $"{Site}/{Repository}/releases/download/");
    }

    /// <summary>GitHub's answer. Only a file of this repository with a checksum is good enough to be installed.</summary>
    public static Release? Read(string answer, Version current, string? package, string from)
    {
        using var release = JsonDocument.Parse(answer);
        if (Text(release.RootElement, "tag_name") is not { } tag || !Version.TryParse(tag.TrimStart('v', 'V'), out var parsed) || Short(parsed) is not { } version || version <= current) return null;
        if (package is not null && release.RootElement.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
            foreach (var asset in assets.EnumerateArray())
                if (Text(asset, "name")?.EndsWith(package, StringComparison.OrdinalIgnoreCase) == true && Text(asset, "browser_download_url") is { } url && url.StartsWith(from, StringComparison.OrdinalIgnoreCase)
                    && Text(asset, "digest") is { Length: 71 } digest && digest.StartsWith("sha256:")) return new(version, url, digest[7..]);
        return new(version, null, null);

        static string? Text(JsonElement element, string name) => element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }
    /// <summary>1.2 and 1.2.0.0 both become 1.2.0.</summary>
    private static Version Short(Version version) => new(version.Major, version.Minor, Math.Max(0, version.Build));

    /// <summary>An update that did not work is not repeated at every start.</summary>
    public static bool TriedToday(Version version)
    {
        try { return File.Exists(AttemptPath) && JsonSerializer.Deserialize<Attempt>(File.ReadAllText(AttemptPath)) is { } last && last.Version == version.ToString() && DateTime.Now - last.At < TimeSpan.FromDays(1); }
        catch (Exception error) when (error is JsonException or IOException) { return false; }
    }

    public static void Remember(Version version) => File.WriteAllText(AttemptPath, JsonSerializer.Serialize(new Attempt(version.ToString(), DateTime.Now)));

    /// <summary>Downloads and checks the release. Returns the program that carries out the update.</summary>
    public static async Task<string> DownloadAsync(Release release, CancellationToken stop)
    {
        CleanUp();
        Directory.CreateDirectory(Folder);
        var file = Path.Combine(Folder, Folders.IsPortable ? "new.zip" : "setup.exe");
        // The client's own limit ends with the headers: a connection that falls silent afterwards would be waited for forever.
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(stop);
        limit.CancelAfter(TimeSpan.FromMinutes(20));
        using (var client = Client(Timeout.InfiniteTimeSpan))
        using (var answer = await client.GetAsync(release.Download, HttpCompletionOption.ResponseHeadersRead, limit.Token))
        {
            answer.EnsureSuccessStatusCode();
            if (answer.Content.Headers.ContentLength is null or > MaxBytes) throw new InvalidDataException("The download has an unexpected size.");
            await using var target = File.Create(file);
            await answer.Content.CopyToAsync(target, limit.Token);
        }
        await using (var written = File.OpenRead(file))
            if (!Convert.ToHexString(await SHA256.HashDataAsync(written)).Equals(release.Sha256, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("The download is damaged: its checksum is wrong.");
        if (!Folders.IsPortable) return file;
        var unpacked = Path.Combine(Folder, "new");
        await Task.Run(() => ZipFile.ExtractToDirectory(file, unpacked));
        File.Delete(file);
        return Path.Combine(unpacked, "HeartOverlay", Program) is var program && File.Exists(program) ? program : throw new InvalidDataException("The archive does not contain the overlay.");
    }

    /// <summary>Starts the update. It waits until this overlay has ended, so end it right afterwards.</summary>
    public static void Start(Release release, string program)
    {
        Remember(release.Version);
        var start = new ProcessStartInfo(program) { UseShellExecute = false, WorkingDirectory = Path.GetTempPath() };
        // A desktop icon the user has deleted stays deleted.
        foreach (var argument in Folders.IsPortable ? ["--replace", Own] : new[] { "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/UPDATE", "/MERGETASKS=!desktopicon", $"/DIR={Own}" }) start.ArgumentList.Add(argument);
        using var _ = Process.Start(start);
    }

    /// <summary>Runs in the new portable version: takes the place of the old one in its folder and starts there. The user's data stays.</summary>
    public static int Replace(string target)
    {
        if (!File.Exists(Path.Combine(target, Program)) || !File.Exists(Path.Combine(target, Folders.PortableMark))) return 1;
        for (var until = DateTime.Now.AddSeconds(40); Running(); Thread.Sleep(200)) if (DateTime.Now > until) return 1;
        Thread.Sleep(500);
        var files = Directory.GetFiles(Own, "*", SearchOption.AllDirectories).Select(f => Path.GetRelativePath(Own, f)).Where(f => !f.StartsWith(Folders.PortableData + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            // The program itself last: if the computer goes off in between, there is still one to start.
            .OrderBy(f => f.Equals(Program, StringComparison.OrdinalIgnoreCase)).ToArray();
        var done = Swap(Own, target, files);
        using var _ = Process.Start(new ProcessStartInfo(Path.Combine(target, Program)) { UseShellExecute = false, WorkingDirectory = target, Arguments = done ? "--updated" : "" });
        return done ? 0 : 1;
    }

    /// <summary>First puts all new files and a copy of the old ones next to them, then each new one takes its place in a single step:
    /// there is a whole file at any time. If anything fails, the old files come back.</summary>
    public static bool Swap(string source, string target, string[] files)
    {
        var places = files.Select(f => Path.Combine(target, f)).ToArray();
        List<string> moved = [], stuck = [];
        try
        {
            foreach (var (file, place) in files.Zip(places))
            {
                Directory.CreateDirectory(Path.GetDirectoryName(place)!);
                // Left by an update that could not put it back.
                if (!File.Exists(place) && File.Exists(place + ".old")) File.Move(place + ".old", place);
                File.Copy(Path.Combine(source, file), place + ".new", true);
                if (File.Exists(place)) File.Copy(place, place + ".old", true);
            }
            foreach (var place in places)
            {
                File.Move(place + ".new", place, true);
                moved.Add(place);
            }
            return true;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            stuck.AddRange(moved.Where(place => !Restore(place)));
            return false;
        }
        finally
        {
            foreach (var place in places)
            {
                Quietly(() => File.Delete(place + ".new"));
                // The only copy of a file that could not be put back stays.
                if (File.Exists(place) && !stuck.Contains(place)) Quietly(() => File.Delete(place + ".old"));
            }
        }
    }
    /// <summary>Puts the old file back, or removes one that was not there before. A virus scanner may hold the new one for a moment.</summary>
    public static bool Restore(string place, int tries = 50)
    {
        while (true)
        {
            try { if (File.Exists(place + ".old")) File.Move(place + ".old", place, true); else File.Delete(place); return true; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { if (--tries <= 0) return false; }
            Thread.Sleep(200);
        }
    }

    private static bool Running() { if (!Mutex.TryOpenExisting(InstanceName, out var running)) return false; running.Dispose(); return true; }

    /// <summary>Removes what the last update left behind.</summary>
    public static void CleanUp() => Quietly(() => { if (Directory.Exists(Folder)) Directory.Delete(Folder, true); });
    private static void Quietly(Action work) { try { work(); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* next time */ } }
}
