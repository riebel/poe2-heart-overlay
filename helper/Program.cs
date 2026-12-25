namespace HeartHelper;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        // For trying it out: another program's name instead of the game's, and the seconds to wait after it has ended.
        var (game, rest) = args is ["--try", var name, var seconds] ? (name, TimeSpan.FromSeconds(int.Parse(seconds))) : ("PathOfExile", TimeSpan.FromMinutes(10));
        using var single = new Mutex(true, $"HeartHelper.SingleInstance.{game}", out var first);
        if (!first) { MessageBox.Show("The Heart Helper is already running. Its icon is next to the clock.", "Heart Helper"); return; }
        Application.Run(new HelperApp(game, rest));
    }
}
