namespace HeartOverlay;

/// <summary>LockedUntil: no live searches until then (Unix milliseconds), because GGG refuses them or, with Rest, to avoid that. Resumes: this answer is completed by itself afterwards.
/// Reroll: the omen's button gets the frame, no option does.</summary>
internal sealed record PriceAnswer(int Id, string Header, Tag[] Tags, bool Final, bool Omen = false, double? LockedUntil = null, bool Resumes = false, bool Reroll = false, bool Rest = false, bool Likely = false)
{
    /// <summary>The line above the header, or null without a pause.</summary>
    public string? Pause(DateTimeOffset now) => Countdown(LockedUntil, now, Rest)
        ?? (Resumes && LockedUntil is { } until && until > now.AddMinutes(-1).ToUnixTimeMilliseconds() ? $"{(Rest ? "Break" : "Lock")} over · searching soon" : null);

    public static string? Countdown(double? until, DateTimeOffset now, bool rest)
    {
        if (until is not { } end) return null;
        var left = DateTimeOffset.FromUnixTimeMilliseconds((long)end) - now;
        return left > TimeSpan.Zero ? $"{(rest ? "Short break" : "Live search locked")} · {(int)left.TotalMinutes}:{left.Seconds:00} left" : null;
    }
}

/// <summary>A warning at the Well before a reveal: live searches are paused or nearly used up. Empty: nothing to say.</summary>
internal sealed record Notice(double? LockedUntil = null, string? Text = null, bool Rest = false, bool Away = false)
{
    public string? Line(DateTimeOffset now) => PriceAnswer.Countdown(LockedUntil, now, Rest) ?? Text;
}
