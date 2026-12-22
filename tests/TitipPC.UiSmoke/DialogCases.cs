using System.Windows;
using ParentalControl.Agent;
using ParentalControl.Core.Platform;


namespace ParentalControl.UiSmoke;

internal static class DialogCases
{
    // Worst case: well over 400 characters, so the first 400 are always there.
    private static readonly string LongMessage = string.Concat(Enumerable.Repeat(
        "Kerjakan PR matematika dulu sebelum main game, lalu makan malam bersama keluarga. ", 6));

    public static IEnumerable<(string Name, Func<FrameworkElement> Build)> All()
    {
        // Penting: Oke and Buka chat, closes by itself after 60 s.
        yield return ("prompt", () => new PromptDialogWindow(1, "Apakah sudah selesai belajarnya?", "important", 60, null, true, (_, _, _) => { }, () => { }));

        // Penting when the chat is off: one button.
        yield return ("prompt-no-chat", () => new PromptDialogWindow(4, "Apakah sudah selesai belajarnya?", "important", 60, null, false, (_, _, _) => { }));

        // Mendesak, worst case: a long message and twelve long options.
        yield return ("prompt-urgent", () => new PromptDialogWindow(2, LongMessage.Substring(0, 400), "urgent", 0,
            [
                "Belum selesai", "Sebentar lagi", "Tugas sekolah belum",
                "Sedang mengerjakan PR", "Belum makan malam", "Sudah main tadi",
                "Lampu belum dimatikan", "Tunggu sampai selesai", "Nanti saja dulu",
                "Sedang ada tamu", "Sudah lewat jam", "Alasan lain di sini"
            ], true, (_, _, _) => { }));

        // Mendesak without answer options: only the free text.
        yield return ("prompt-urgent-free", () => new PromptDialogWindow(3, "Apakah sudah selesai belajarnya?", "urgent", 0, null, true, (_, _, _) => { }));

        // Worst case: a 30 character requester name with no place to break.
        const string requester = "NamaAnakYangSangatPanjangSekal";
        yield return ("turn-asking", () => new TurnDialogWindow(new TurnDto(1, "ASKING", requester, false, 299, 0), _ => { }));
        yield return ("turn-forced", () => new TurnDialogWindow(new TurnDto(2, "COUNTDOWN", requester, true, 0, 600), _ => { }));

        // Link window: a made-up URL on a placeholder domain; the state is set by hand, as the service would drive it.
        const string linkUrl = "https://pc.example.com/link#ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        LinkWindow Link(Action<LinkWindow> state)
        {
            var window = new LinkWindow(new LinkApi(() => Task.FromResult(new LinkStart(null, default, "agent.link.err_generic")), () => Task.FromResult<LinkStatus?>(null)));
            state(window);
            return window;
        }
        yield return ("link-waiting", () => Link(w => w.ShowCode(linkUrl, DateTime.Now.AddSeconds(95), "123456", "pc.example.com")));
        yield return ("link-linked", () => Link(w => w.ShowLinked("Android Chrome")));
        yield return ("link-expired", () => Link(w => w.ShowExpired()));
        yield return ("link-offline", () => Link(w => w.ShowError("agent.link.err_offline")));
        yield return ("link-not-paired", () => Link(w => w.ShowError("agent.link.err_not_paired")));

        // Opened by itself: Required has a note and no "Nanti", Remind has "Nanti".
        LinkWindow LinkAuto(LinkWindowMode mode)
        {
            var window = new LinkWindow(new LinkApi(() => Task.FromResult(new LinkStart(null, default, "agent.link.err_generic")), () => Task.FromResult<LinkStatus?>(null)), mode);
            window.ShowCode(linkUrl, DateTime.Now.AddSeconds(95), "123456", "pc.example.com");
            return window;
        }
        yield return ("link-required", () => LinkAuto(LinkWindowMode.Required));
        yield return ("link-remind", () => LinkAuto(LinkWindowMode.Remind));

        // The cover: full screen when real, rendered at its design size here.
        LinkCoverWindow Cover(Action<LinkCoverWindow> state)
        {
            var window = new LinkCoverWindow(new LinkApi(() => Task.FromResult(new LinkStart(null, default, "agent.link.err_generic")), () => Task.FromResult<LinkStatus?>(null)));
            state(window);
            return window;
        }
        yield return ("link-cover", () => Cover(w => { w.ShowCode(linkUrl, DateTime.Now.AddSeconds(95), "123456", "pc.example.com"); w.SetLogoffSeconds(165); }));
        yield return ("link-cover-offline", () => Cover(w => { w.ShowError("agent.link.err_offline"); w.SetLogoffSeconds(40); }));

        // Notice cards in the corner: each variant, and the worst case (long text, a long unbreakable name, four cards so "+1" shows).
        NoticeCardWindow Notices(params AgentNotice[] list)
        {
            var window = new NoticeCardWindow(_ => { }, () => null);
            foreach (var n in list) window.AddWithoutShowing(n);
            return window;
        }
        yield return ("notice-info", () => Notices(new AgentNotice("n1", "info", "Waktu layar", "Permintaan tambahan waktu disetujui: +30 menit.")));
        yield return ("notice-warning", () => Notices(new AgentNotice("n2", "warning", "Sisa waktu", "Sisa waktu layar harian Anda tinggal 15 menit lagi.")));
        yield return ("notice-sticky", () => Notices(new AgentNotice("n3", "sticky", "Sisa waktu", "Sisa waktu layar tinggal 1 menit. Simpan pekerjaanmu sekarang.")));
        // The sign-in card: one title-less info card, text in the child's language (the case runs once per language).
        yield return ("notice-signin", () => Notices(new AgentNotice("si", "info", "",
            PopupText.SignInCard(Program.Lang, "Dreitama", 29 * 60 + 3, new TimeOnly(19, 19)))));
        yield return ("notice-signin-long", () => Notices(new AgentNotice("si2", "info", "",
            PopupText.SignInCard(Program.Lang, "NamaAnakYangSangatPanjangSekaliTanpaSpasi", 4 * 3600 + 26 * 60, new TimeOnly(23, 59)))));
        yield return ("notice-chat", () => Notices(new AgentNotice("n4", "info", "Bunda Sari", "Halo, sudah makan? 📷 Foto", "chat", 7, 70, "Bunda Sari")));
        yield return ("notice-chat-merged", () =>
        {
            var window = new NoticeCardWindow(_ => { }, () => null);
            for (var i = 0; i < 3; i++)
                window.AddWithoutShowing(new AgentNotice($"m{i}", "info", "NamaPengirimYangSangatPanjangSekali", "Pesan ke-" + i, "chat", 9, 90 + i, "NamaPengirimYangSangatPanjangSekali"));
            return window;
        });
        yield return ("notice-stack", () => Notices(
            new AgentNotice("s1", "info", "Satu", "Kerjakan PR matematika dulu sebelum main game, lalu makan malam bersama keluarga. Kerjakan PR matematika dulu sebelum main game."),
            new AgentNotice("s2", "warning", "Dua", "Sisa waktu layar harian Anda tinggal 15 menit lagi."),
            new AgentNotice("s3", "sticky", "Tiga", "Sisa waktu layar tinggal 1 menit."),
            new AgentNotice("s4", "info", "Empat", "Pesan terakhir.")));

        yield return ("widget-settings", () => new FullscreenSettingsWindow(new WidgetSettings()));
    }
}
