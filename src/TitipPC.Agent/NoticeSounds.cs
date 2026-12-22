using System.Media;
using System.Runtime.InteropServices;
using ParentalControl.Core.Platform;

namespace ParentalControl.Agent;

/// <summary>
/// Plays the Windows sound of a notice card. Soft = the "Notification.IM" event sound when it is registered, else the Asterisk
/// sound; Alert = the Exclamation sound (the same one the Penting/Mendesak dialog plays). Never throws.
/// </summary>
public static class NoticeSounds
{
    private const uint SND_ALIAS = 0x00010000, SND_ASYNC = 0x0001, SND_NODEFAULT = 0x0002;

    [DllImport("winmm.dll", EntryPoint = "PlaySoundW", CharSet = CharSet.Unicode)]
    private static extern bool PlaySound(string sound, IntPtr module, uint flags);

    /// <summary>The checks and the UI smoke run turn this off so a test run is silent (PARENTAL_CONTROL_NO_SOUND=1 does the same).</summary>
    public static bool Enabled { get; set; } = Environment.GetEnvironmentVariable("PARENTAL_CONTROL_NO_SOUND") != "1";

    public static void Play(NoticeSound sound)
    {
        if (!Enabled || sound == NoticeSound.None) return;
        try
        {
            if (sound == NoticeSound.Alert) { SystemSounds.Exclamation.Play(); return; }
            // SND_NODEFAULT: when the event is not registered the call fails instead of playing the default beep.
            if (!PlaySound("Notification.IM", IntPtr.Zero, SND_ALIAS | SND_ASYNC | SND_NODEFAULT)) SystemSounds.Asterisk.Play();
        }
        catch
        {
            /* a PC without a sound device stays silent */
        }
    }
}
