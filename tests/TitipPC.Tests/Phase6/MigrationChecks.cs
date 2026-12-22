using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Data.Sqlite;
using TitipPC.Core;
using TitipPC.Core.Data;
using TitipPC.Core.Migration;
using TitipPC.Core.Models;
using TitipPC.Core.Setup;
using TitipPC.Core.Vps;
using TitipPC.Service;
using TitipPC.Tests.Phase4;

namespace TitipPC.Tests.Phase6;

/// <summary>Moving a 2.x install: the copy, every way it can fail, the marker, the 30-day clean-up. All on scratch folders.</summary>
internal static class MigrationChecks
{
    private const string Secret = "pc-secret-for-the-move";
    private const int PaddingEvents = 40;
    private static readonly List<string> Lines = [];

    public static void Run()
    {
        var before = Environment.GetEnvironmentVariable("TITIPPC_DATA_DIR");
        try
        {
            var old = MakeOldInstall(out var oldPaths);
            PlantedDataFolder(old);
            RecreatedPartialFolder(old);
            PreparedDataFolder();
            SetupLogsAreOutOfReach();
            InstallerSteps();
            CopyIsCompleteAndSourceUntouched(old, oldPaths);
            EveryFailureLeavesTheSourceUsable(old);
            MarkerStates(old);
            SecretEntropy(old);
            Cleanup();
            UserFiles();
            Commands(old);
            Health();
            Console.WriteLine("✅ 2.x Migration Checks Passed.");
        }
        finally
        {
            Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", before);
        }
    }

    // ── a 2.x data folder as a killed service leaves it: the newest rows only in the write-ahead log ──

    private static string MakeOldInstall(out List<string> capturePaths)
    {
        var live = TestTemp.NewDir("mig-live");
        var old = TestTemp.NewDir("mig-old");
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", live);
        DatabaseManager.Initialize();
        var user = UserRepository.Upsert("S-1-5-21-1-2-3-4001", "MigChild", true);
        var today = DateOnly.FromDateTime(DateTime.Now);
        UsageRepository.SetUsage(user.Id, today, 42);
        ScheduleRepository.SaveDaySchedule(new DaySchedule { UserId = user.Id, DayOfWeek = DayOfWeek.Monday, DailyMinutes = 90, ScheduleStart = new TimeOnly(8, 0), ScheduleEnd = new TimeOnly(20, 0) });
        using (var usage = DatabaseManager.CreateConnection())
        {
            // A row 2.x recorded for its own process.
            using var row = usage.CreateCommand();
            row.CommandText = $"INSERT INTO app_usage (user_id, date, process_name, minutes) VALUES ({user.Id}, '{today:yyyy-MM-dd}', '{LegacyNames.AgentProcess}', 3)";
            row.ExecuteNonQuery();
        }
        for (var i = 0; i < PaddingEvents; i++) EventRepository.LogEvent(user.Sid, EventType.LOGIN, "row " + i);
        SettingsRepository.Set(SettingsRepository.KeyVpsSecret, Protect(Secret, LegacyNames.VpsSecretEntropy));

        capturePaths = [];
        var folder = Path.Combine(old, "captures", user.Id.ToString());
        Directory.CreateDirectory(folder);
        Directory.CreateDirectory(Path.Combine(live, "captures"));
        Directory.CreateDirectory(Path.Combine(old, "logs"));
        File.WriteAllText(Path.Combine(old, "logs", "Service-1.log"), "old log");
        for (var i = 0; i < 3; i++)
        {
            var bytes = new byte[200 + i];
            RandomNumberGenerator.Fill(bytes);
            var path = Path.Combine(folder, $"shot{i}.jpg");
            File.WriteAllBytes(path, bytes);
            // One row in other letter case, as Windows paths allow.
            var stored = i == 2 ? path.ToUpperInvariant() : path;
            capturePaths.Add(path);
            ScreenCaptureRepository.Add(new ScreenCaptureRecord { UserId = user.Id, Timestamp = DateTime.Now, FilePath = stored, Width = 4, Height = 3, FileSizeBytes = bytes.Length, TriggerType = "MANUAL" });
        }
        ScreenCaptureRepository.Add(new ScreenCaptureRecord { UserId = user.Id, Timestamp = DateTime.Now, FilePath = @"D:\elsewhere\x.jpg", Width = 4, Height = 3, FileSizeBytes = 1, TriggerType = "MANUAL" });

        // Keep a connection open so nothing is checkpointed, and take the files as they are on disk.
        using (var holder = DatabaseManager.CreateConnection())
        {
            using var command = holder.CreateCommand();
            command.CommandText = "PRAGMA wal_autocheckpoint=0; INSERT INTO app_settings (key, value) VALUES ('only_in_wal', 'yes');";
            command.ExecuteNonQuery();
            foreach (var name in new[] { "data.db", "data.db-wal" })
            {
                using var input = new FileStream(Path.Combine(live, name), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var output = File.Create(Path.Combine(old, name));
                input.CopyTo(output);
            }
        }
        SqliteConnection.ClearAllPools();
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", null);

        Debug.Assert(new FileInfo(Path.Combine(old, "data.db-wal")).Length > 0, "The seed has a write-ahead log");
        var alone = TestTemp.NewDir("mig-alone");
        File.Copy(Path.Combine(old, "data.db"), Path.Combine(alone, "data.db"));
        Debug.Assert(Scalar(alone, "SELECT COUNT(*) FROM sqlite_master WHERE name='app_settings'") == 0
            || Scalar(alone, "SELECT COUNT(*) FROM app_settings WHERE key='only_in_wal'") == 0, "The last row is not in data.db itself");
        return old;
    }

    // ── a standard user may create folders in C:\ProgramData, before the upgrade does ──

    private static string Plant(string? markerState, string? parent = null)
    {
        var dir = parent ?? NewTarget();
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "data.db"), "planted");
        if (markerState != null)
            new MigrationMarker { Source = @"C:\x", State = markerState, Time = DateTime.Now, CompletedAt = DateTime.Now }.Write(dir);
        return dir;
    }

    private static string SetAsideOf(string dir) => Directory.GetDirectories(Path.GetDirectoryName(dir)!, Path.GetFileName(dir) + ".aside-*").Single();

    private static void PlantedDataFolder(string old)
    {
        foreach (var state in new[] { null, MigrationMarker.Complete, MigrationMarker.Unverified })
        {
            var planted = Plant(state);
            var first = true;
            // Only the folder found at the start is the stranger's; what the migration makes afterwards is its own.
            var code = Migration(old, planted, trusted: dir => dir != planted || !(first && !(first = false))).Run();
            Debug.Assert(code == MigrationCode.Ok && Scalar(planted, "SELECT COUNT(*) FROM events") == PaddingEvents,
                $"A planted folder (marker {state ?? "none"}) does not stand in for the data");
            Debug.Assert(File.ReadAllText(Path.Combine(SetAsideOf(planted), "data.db")) == "planted", "It is set aside, not deleted");
        }

        var idle = Plant(MigrationMarker.Complete);
        Debug.Assert(Migration(TestTemp.NewDir("mig-nothing"), idle, trusted: _ => false).Run() == MigrationCode.Ok, "nothing to move");
        Debug.Assert(!Directory.Exists(idle) && File.Exists(Path.Combine(SetAsideOf(idle), "data.db")), "Also set aside when there is nothing to move");

        var precious = Plant(null, TestTemp.NewDir("mig-precious-data"));
        var link = NewTarget();
        Junction(link, precious);
        Debug.Assert(!FolderTrust.IsTrusted(link), "A junction is never trusted");
        Debug.Assert(Migration(old, link, trusted: dir => (File.GetAttributes(dir) & FileAttributes.ReparsePoint) == 0).Run() == MigrationCode.Ok, "moved");
        Debug.Assert((File.GetAttributes(link) & FileAttributes.ReparsePoint) == 0 && Scalar(link, "SELECT COUNT(*) FROM events") == PaddingEvents, "A real folder replaces the junction");
        Debug.Assert(File.ReadAllText(Path.Combine(precious, "data.db")) == "planted", "Its target is untouched");

        // The real rule: the owner is SYSTEM or Administrators, which a standard user cannot make it.
        Debug.Assert(FolderTrust.IsTrusted(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Microsoft")), "A folder of the system is trusted");
        var mine = TestTemp.NewDir("mig-mine");
        var owner = (SecurityIdentifier)new DirectoryInfo(mine).GetAccessControl().GetOwner(typeof(SecurityIdentifier))!;
        var elevated = owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid) || owner.IsWellKnown(WellKnownSidType.LocalSystemSid);
        Debug.Assert(FolderTrust.IsTrusted(mine) == elevated, "A folder a user made is not trusted, owner " + owner);
        Debug.Assert(!FolderTrust.IsTrusted(mine + "-missing"), "A missing folder is not trusted");
    }

    private static void RecreatedPartialFolder(string old)
    {
        // Between clearing a leftover and making the folder again, someone else makes it.
        var target = NewTarget();
        var code = Migration(old, target, stage: s =>
        {
            if (s != "cleared") return;
            Directory.CreateDirectory(target + ".partial");
            File.WriteAllText(Path.Combine(target + ".partial", "theirs"), "x");
        }).Run();
        Debug.Assert(code == MigrationCode.CannotSecure && !Directory.Exists(target), "A partial folder that is not empty is refused, got " + code);

        var foreign = NewTarget();
        Debug.Assert(Migration(old, foreign, trusted: dir => !dir.EndsWith(".partial", StringComparison.Ordinal)).Run() == MigrationCode.CannotSecure, "Another owner is refused");

        var precious = TestTemp.NewDir("mig-precious-partial");
        var linked = NewTarget();
        var secured = false;
        code = Migration(old, linked, secure: _ => secured = true,
            trusted: dir => (File.GetAttributes(dir) & FileAttributes.ReparsePoint) == 0,
            stage: s => { if (s == "cleared") Junction(linked + ".partial", precious); }).Run();
        Debug.Assert(code == MigrationCode.CannotSecure && !secured, "A junction is refused before its target's permissions are touched, got " + code);
        Debug.Assert(!Directory.Exists(linked + ".partial") && !Directory.EnumerateFileSystemEntries(precious).Any(), "The link is removed, the target untouched");
    }

    private static void PreparedDataFolder()
    {
        var secured = new List<string>();
        MigrationCode Prepare(string dir, bool trusted) => MigrationFrom2x.PrepareDataFolder(dir, Lines.Add, _ => trusted, d => { secured.Add(d); return true; });

        var fresh = NewTarget();
        Debug.Assert(Prepare(fresh, true) == MigrationCode.Ok && Directory.Exists(fresh) && secured.Contains(fresh), "Made and locked");
        var genuine = Plant(null);
        Debug.Assert(Prepare(genuine, true) == MigrationCode.Ok && File.Exists(Path.Combine(genuine, "data.db")) && secured.Contains(genuine), "A genuine folder is kept");

        var planted = Plant(MigrationMarker.Complete);
        var first = true;
        Debug.Assert(MigrationFrom2x.PrepareDataFolder(planted, Lines.Add, _ => !(first && !(first = false)), _ => true) == MigrationCode.Ok, "prepared");
        Debug.Assert(!Directory.EnumerateFileSystemEntries(planted).Any() && File.Exists(Path.Combine(SetAsideOf(planted), "data.db")), "A planted folder is set aside and a new one made");

        Debug.Assert(MigrationFrom2x.PrepareDataFolder(NewTarget(), Lines.Add, _ => true, _ => false) == MigrationCode.CannotSecure, "Without the ACL it fails");
        Debug.Assert(MigrationCommand.IsCommand(MigrationCommand.PrepareData), "The installer can run it");
    }

    private static string Installer() => File.ReadAllText(Path.Combine(TitipPC.Tests.Phase2c.TestPaths.RepoRoot(), "installer", "TitipPC.iss")).Replace("\r\n", "\n");

    private static void SetupLogsAreOutOfReach()
    {
        // Under C:\Windows a standard user can make neither a folder nor a junction for SYSTEM to write through.
        var windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        Debug.Assert(ProductNames.SetupLogDirectory.Equals(Path.Combine(windows, "Logs", "TitipPC"), StringComparison.OrdinalIgnoreCase), "Setup logs: " + ProductNames.SetupLogDirectory);
        Debug.Assert(Installer().Contains("#define SetupLogDir    \"{win}\\Logs\\TitipPC\""), "The installer uses the same folder");
    }

    /// <summary>The installer cannot run here (CI runs it); these are the orders that must not be lost in an edit.</summary>
    private static void InstallerSteps()
    {
        var iss = Installer();
        string Body(string name)
        {
            var from = iss.IndexOf("\n" + name, StringComparison.Ordinal);
            return iss[from..iss.IndexOf("\nend;", from, StringComparison.Ordinal)];
        }
        var move = Body("function MoveData()");
        int auto = move.IndexOf("start= auto", StringComparison.Ordinal), complete = move.IndexOf("complete-migration", StringComparison.Ordinal),
            disabled = move.IndexOf("start= disabled", StringComparison.Ordinal);
        Debug.Assert(auto >= 0 && auto < complete && complete < disabled, "New automatic, then complete, then at once the old one disabled");
        var install = Body("function InstallOrUpgrade()");
        int prepare = install.IndexOf("prepare-data-folder", StringComparison.Ordinal), register = install.IndexOf("RegisterService", StringComparison.Ordinal);
        Debug.Assert(prepare >= 0 && prepare < register, "A fresh install checks the data folder before the service uses it");
    }

    private static void CopyIsCompleteAndSourceUntouched(string old, List<string> capturePaths)
    {
        var hashes = Hashes(old);
        var target = NewTarget();
        var securedEmpty = false;
        Lines.Clear();
        var migration = Migration(old, target, secure: dir =>
        {
            securedEmpty = !Directory.EnumerateFileSystemEntries(dir).Any();
            // The real ACL, checked, then this (not elevated) test is let back in.
            Debug.Assert(DataDirAcl.Apply(dir, ignoreOverride: true), "The ACL is applied");
            var rules = new DirectoryInfo(dir).GetAccessControl().GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().ToList();
            var allowed = new[] { new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null) };
            Debug.Assert(rules.Count == 2 && rules.All(r => allowed.Contains((SecurityIdentifier)r.IdentityReference)), "SYSTEM and Administrators only");
            TestTemp.ResetAcl(dir);
            return true;
        });
        Debug.Assert(migration.Run() == MigrationCode.Ok, "The move succeeds: " + string.Join(" | ", Lines));
        Debug.Assert(securedEmpty, "The folder is locked before any data is written into it");
        Debug.Assert(!Directory.Exists(target + ".partial"), "No partial folder is left");
        Debug.Assert(Hashes(old).SequenceEqual(hashes), "The old folder is byte for byte as it was");
        Debug.Assert(Scalar(target, "SELECT COUNT(*) FROM app_settings WHERE key='only_in_wal'") == 1, "A row that was only in the write-ahead log survives");
        Debug.Assert(Scalar(target, "SELECT COUNT(*) FROM events") == PaddingEvents, "All events");
        Debug.Assert(Scalar(target, "SELECT minutes_used FROM usage") == 42 && Scalar(target, "SELECT COUNT(*) FROM users") == 1
            && Scalar(target, "SELECT COUNT(*) FROM schedule_days") == 1, "Users, usage and schedules");
        var paths = Strings(target, "SELECT file_path FROM screen_captures ORDER BY id");
        Debug.Assert(paths.Count == 4 && paths.Take(3).All(p => p.StartsWith(target + "\\", StringComparison.Ordinal) && File.Exists(p)), "Capture paths point into the new folder and open: " + string.Join(";", paths));
        for (var i = 0; i < 3; i++)
            Debug.Assert(File.ReadAllBytes(paths[i]).SequenceEqual(File.ReadAllBytes(capturePaths[i])), "The capture is the same file");
        Debug.Assert(paths[3] == @"D:\elsewhere\x.jpg", "A path outside the old folder is not touched");
        Debug.Assert(File.ReadAllText(Path.Combine(target, "logs", "Service-1.log")) == "old log", "Other files come along");
        Debug.Assert(!Directory.Exists(Path.Combine(target, ".staging")), "The staging copy is gone");
        var marker = MigrationMarker.Read(target);
        Debug.Assert(marker is { State: MigrationMarker.Unverified } && marker.Source == old && marker.Version == AppVersion.Current
            && (DateTime.Now - marker.Time).TotalMinutes < 5, "The marker records source, version, time and state");
        var log = string.Join("\n", Lines);
        Debug.Assert(!log.Contains(Secret) && !log.Contains(Strings(target, "SELECT value FROM app_settings WHERE key='vps_secret'")[0]), "No secret in the log");
        Debug.Assert(log.Contains("app_usage.process_name"), "The remaining old name is reported: " + log);
    }

    private static void EveryFailureLeavesTheSourceUsable(string old)
    {
        var hashes = Hashes(old);
        foreach (var stage in new[] { "secured", "database", "files", "verified" })
        {
            var target = NewTarget();
            var code = Migration(old, target, stage: s => { if (s == stage) throw new IOException("stop at " + s); }).Run();
            Debug.Assert(code == MigrationCode.CopyFailed, $"A failure after '{stage}' is reported, got {code}");
            Debug.Assert(!Directory.Exists(target) && !Directory.Exists(target + ".partial"), $"Nothing is left after a failure at '{stage}'");
            Debug.Assert(Hashes(old).SequenceEqual(hashes), $"The source is untouched after a failure at '{stage}'");
            Debug.Assert(Migration(old, target).Run() == MigrationCode.Ok, "A second run succeeds");
        }

        var locked = NewTarget();
        using (new FileStream(Path.Combine(old, "data.db"), FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite))
            Debug.Assert(Migration(old, locked).Run() == MigrationCode.CopyFailed, "A database someone is writing is not copied");
        Debug.Assert(!Directory.Exists(locked) && !Directory.Exists(locked + ".partial"), "Nothing is left");

        var full = NewTarget();
        Debug.Assert(Migration(old, full, free: _ => 500L << 20).Run() == MigrationCode.NotEnoughSpace, "Old size plus 500 MB is needed");
        Debug.Assert(!Directory.Exists(full) && !Directory.Exists(full + ".partial"), "Nothing was created");

        var open = NewTarget();
        Debug.Assert(Migration(old, open, secure: _ => false).Run() == MigrationCode.CannotSecure, "Without the ACL nothing is copied");
        Debug.Assert(!Directory.Exists(open) && !Directory.Exists(open + ".partial"), "Nothing is left");

        var broken = TestTemp.NewDir("mig-broken");
        File.WriteAllText(Path.Combine(broken, "data.db"), new string('x', 5000));
        var from = NewTarget();
        Debug.Assert(Migration(broken, from).Run() != MigrationCode.Ok && !Directory.Exists(from), "A damaged database fails the move");
    }

    private static void MarkerStates(string old)
    {
        var target = NewTarget();
        Debug.Assert(Migration(old, target).Run() == MigrationCode.Ok, "move");
        File.WriteAllText(Path.Combine(target, "made-by-first-run"), "x");

        // unverified: copied again
        Directory.CreateDirectory(target + ".partial");
        File.WriteAllText(Path.Combine(target + ".partial", "junk"), "x");
        Debug.Assert(Migration(old, target).Run() == MigrationCode.Ok, "again");
        Debug.Assert(!File.Exists(Path.Combine(target, "made-by-first-run")) && !Directory.Exists(target + ".partial")
            && !File.Exists(Path.Combine(target, "junk")), "An unverified copy and a leftover partial are deleted and made again");

        // complete: nothing to do
        var now = new DateTime(2027, 1, 1, 8, 0, 0);
        Debug.Assert(MigrationFrom2x.Complete(target, Lines.Add, now) == MigrationCode.Ok, "complete");
        Debug.Assert(MigrationMarker.Read(target) is { State: MigrationMarker.Complete, CompletedAt: { } at } && at == now, "Marked complete");
        File.WriteAllText(Path.Combine(target, "used-since"), "x");
        Debug.Assert(Migration(old, target).Run() == MigrationCode.Ok && File.Exists(Path.Combine(target, "used-since")), "A complete move is not copied again");
        Debug.Assert(MigrationFrom2x.Rollback(target, Lines.Add) == MigrationCode.Ok && File.Exists(Path.Combine(target, "data.db")), "Rollback keeps a complete folder");

        // no marker: a real 3.x install
        var real = TestTemp.NewDir("mig-real");
        File.WriteAllText(Path.Combine(real, "data.db"), "a real 3.x database");
        Debug.Assert(Migration(old, real).Run() == MigrationCode.Ok, "Nothing to do for a real install");
        Debug.Assert(File.ReadAllText(Path.Combine(real, "data.db")) == "a real 3.x database" && MigrationMarker.Read(real) == null, "It is never overwritten");
        Debug.Assert(MigrationFrom2x.Rollback(real, Lines.Add) == MigrationCode.Ok && File.Exists(Path.Combine(real, "data.db")), "Rollback keeps it too");
        Debug.Assert(MigrationFrom2x.Complete(real, Lines.Add, now) == MigrationCode.Ok && MigrationMarker.Read(real) == null, "Complete does not invent a marker");
        File.WriteAllText(Path.Combine(real, MigrationMarker.FileName), "not json");
        Debug.Assert(MigrationFrom2x.Rollback(real, Lines.Add) == MigrationCode.Ok && File.Exists(Path.Combine(real, "data.db")), "An unreadable marker permits no deleting");

        // rollback of an unverified copy
        var half = NewTarget();
        Debug.Assert(Migration(old, half).Run() == MigrationCode.Ok, "move");
        Directory.CreateDirectory(half + ".partial");
        Debug.Assert(MigrationFrom2x.Rollback(half, Lines.Add) == MigrationCode.Ok && !Directory.Exists(half) && !Directory.Exists(half + ".partial"), "An unverified copy is removed");

        // a folder without a database: empty goes, anything else is set aside
        var empty = TestTemp.NewDir("mig-empty");
        Debug.Assert(Migration(old, empty).Run() == MigrationCode.Ok && File.Exists(Path.Combine(empty, "data.db")), "An empty new folder is no obstacle");
        var stray = TestTemp.NewDir("mig-stray");
        File.WriteAllText(Path.Combine(stray, "note.txt"), "keep me");
        Debug.Assert(Migration(old, stray).Run() == MigrationCode.Ok && File.Exists(Path.Combine(stray, "data.db")), "moved");
        Debug.Assert(Directory.GetDirectories(Path.GetDirectoryName(stray)!, Path.GetFileName(stray) + ".aside-*").Single() is var aside
            && File.ReadAllText(Path.Combine(aside, "note.txt")) == "keep me", "What was there is set aside, not deleted");

        // the old database is gone: the unverified copy may be all there is
        var last = NewTarget();
        Debug.Assert(Migration(old, last).Run() == MigrationCode.Ok, "move");
        Debug.Assert(Migration(TestTemp.NewDir("mig-gone"), last).Run() == MigrationCode.Ok && File.Exists(Path.Combine(last, "data.db")), "It is kept");

        // nothing to move
        var none = NewTarget();
        Debug.Assert(Migration(TestTemp.NewDir("mig-nothing"), none).Run() == MigrationCode.Ok && !Directory.Exists(none), "No old database: nothing happens");
    }

    private static void SecretEntropy(string old)
    {
        var target = NewTarget();
        Debug.Assert(Migration(old, target).Run() == MigrationCode.Ok, "move");
        var blob = Strings(target, "SELECT value FROM app_settings WHERE key='vps_secret'")[0];
        Debug.Assert(Unprotect(blob, ProductNames.VpsSecretEntropy) == Secret, "The secret is saved with the new entropy");
        Debug.Assert(Unprotect(blob, LegacyNames.VpsSecretEntropy) == null, "and no longer with the old one");

        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", target);
        Debug.Assert(VpsSecretStore.Load() == Secret, "The store reads the moved secret");
        SettingsRepository.Set(SettingsRepository.KeyVpsSecret, Protect("saved-by-2x", LegacyNames.VpsSecretEntropy));
        Debug.Assert(VpsSecretStore.Load() == "saved-by-2x", "The store still reads a secret saved with the old entropy");
        VpsSecretStore.Save("new-one");
        Debug.Assert(Unprotect(SettingsRepository.Get(SettingsRepository.KeyVpsSecret), ProductNames.VpsSecretEntropy) == "new-one", "Saving uses the new entropy");
        SettingsRepository.Set(SettingsRepository.KeyVpsSecret, "bm90IGEgc2VjcmV0");
        Debug.Assert(VpsSecretStore.Load() == null, "An undecryptable secret reads as none");
        SqliteConnection.ClearAllPools();
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", null);

        var bad = TestTemp.NewDir("mig-badsecret");
        foreach (var name in new[] { "data.db", "data.db-wal" }) File.Copy(Path.Combine(old, name), Path.Combine(bad, name));
        Execute(bad, "UPDATE app_settings SET value='bm90IGEgc2VjcmV0' WHERE key='vps_secret'");
        var moved = NewTarget();
        Debug.Assert(Migration(bad, moved).Run() == MigrationCode.Ok, "An undecryptable secret does not fail the move");
        Debug.Assert(Strings(moved, "SELECT value FROM app_settings WHERE key='vps_secret'")[0] == "bm90IGEgc2VjcmV0", "It is left as it is");
    }

    private static void Cleanup()
    {
        var completed = new DateTime(2027, 1, 1, 8, 0, 0);
        (string New, string Old) Moved(string? source = null, string state = MigrationMarker.Complete)
        {
            var dir = TestTemp.NewDir("mig-clean-new");
            var legacy = TestTemp.NewDir("mig-clean-old");
            File.WriteAllText(Path.Combine(legacy, "data.db"), "backup");
            new MigrationMarker { Source = source ?? legacy, State = state, Time = completed, CompletedAt = state == MigrationMarker.Complete ? completed : null }.Write(dir);
            return (dir, legacy);
        }
        CleanupResult Start((string New, string Old) m, DateTime at, bool oldService = false) =>
            LegacyCleanup.OnServiceStart(m.New, at, () => oldService, Lines.Add, m.Old);
        CleanupResult SevenDaysThen((string New, string Old) m, int day, bool oldService = false)
        {
            for (var i = 0; i < 6; i++) Start(m, completed.AddDays(i), oldService);
            return Start(m, completed.AddDays(day), oldService);
        }

        var young = Moved();
        for (var i = 0; i < 20; i++) Debug.Assert(Start(young, completed.AddDays(i)) == CleanupResult.NotYet, "Not before 30 days");
        Debug.Assert(Start(young, completed.AddDays(29.9)) == CleanupResult.NotYet && Directory.Exists(young.Old), "29.9 days is not 30");
        Debug.Assert(Start(young, completed.AddDays(30)) == CleanupResult.Deleted && !Directory.Exists(young.Old), "30 days and 7 start days: deleted");
        Debug.Assert(Start(young, completed.AddDays(31)) == CleanupResult.NothingToDo, "Once");

        var rare = Moved();
        for (var i = 0; i < 6; i++) Debug.Assert(Start(rare, completed.AddDays(40 + i)) == CleanupResult.NotYet, "Fewer than 7 start days");
        for (var i = 0; i < 9; i++) Debug.Assert(Start(rare, completed.AddDays(45).AddMinutes(i)) == CleanupResult.NotYet, "Many starts on one day count once");
        Debug.Assert(Directory.Exists(rare.Old) && Start(rare, completed.AddDays(46)) == CleanupResult.Deleted, "The seventh day");

        var unverified = Moved(state: MigrationMarker.Unverified);
        Debug.Assert(SevenDaysThen(unverified, 40) == CleanupResult.NothingToDo && Directory.Exists(unverified.Old), "An unverified move deletes nothing");
        var unmarked = Moved();
        File.Delete(Path.Combine(unmarked.New, MigrationMarker.FileName));
        Debug.Assert(SevenDaysThen(unmarked, 40) == CleanupResult.NothingToDo && Directory.Exists(unmarked.Old), "No marker deletes nothing");
        var elsewhere = Moved(source: TestTemp.NewDir("mig-clean-other"));
        Debug.Assert(SevenDaysThen(elsewhere, 40) == CleanupResult.Refused && Directory.Exists(elsewhere.Old), "Only the folder that is the legacy constant");
        var reinstalled = Moved();
        Debug.Assert(SevenDaysThen(reinstalled, 40, oldService: true) == CleanupResult.Refused && Directory.Exists(reinstalled.Old), "Not while the old version is installed");

        // A junction in the old folder's place, and one inside it, are never followed.
        var precious = TestTemp.NewDir("mig-precious");
        File.WriteAllText(Path.Combine(precious, "keep.txt"), "keep");
        var linked = Moved();
        Directory.Delete(linked.Old, true);
        Junction(linked.Old, precious);
        Debug.Assert(SevenDaysThen(linked, 40) == CleanupResult.Refused && File.Exists(Path.Combine(precious, "keep.txt")), "A junction is refused");
        Directory.Delete(linked.Old);
        var inner = Moved();
        Junction(Path.Combine(inner.Old, "captures"), precious);
        Debug.Assert(SevenDaysThen(inner, 40) == CleanupResult.Deleted && File.Exists(Path.Combine(precious, "keep.txt")), "A junction inside is removed as a link");

        // The default is the legacy constant, so a marker naming another folder can never delete it.
        Debug.Assert(typeof(LegacyCleanup).GetMethod(nameof(LegacyCleanup.OnServiceStart))!.GetParameters()[^1].DefaultValue as string == LegacyNames.DataDirectory, "Default target");

        var data = TestTemp.NewDir("mig-clean-event");
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", data);
        DatabaseManager.Initialize();
        LegacyCleanup.Record();
        Debug.Assert(EventRepository.GetEvents(userSid: "SYSTEM").Single().EventType == EventType.LEGACY_DATA_REMOVED, "The admin can see it as an event");
        SqliteConnection.ClearAllPools();
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", null);
    }

    private static void UserFiles()
    {
        var root = TestTemp.NewDir("mig-localappdata");
        var old = Directory.CreateDirectory(Path.Combine(root, LegacyNames.UserFolder)).FullName;
        File.WriteAllText(Path.Combine(old, "ui.json"), "old-ui");
        File.WriteAllText(Path.Combine(old, "widget.json"), "old-widget");
        var fresh = Path.Combine(root, ProductNames.UserFolder);
        Directory.CreateDirectory(fresh);
        File.WriteAllText(Path.Combine(fresh, "ui.json"), "new-ui");
        LegacyUserFiles.CopyOnce(root);
        LegacyUserFiles.CopyOnce(root);
        Debug.Assert(File.ReadAllText(Path.Combine(fresh, "widget.json")) == "old-widget", "A missing file is copied");
        Debug.Assert(File.ReadAllText(Path.Combine(fresh, "ui.json")) == "new-ui", "An existing one is kept");
        Debug.Assert(File.Exists(Path.Combine(old, "ui.json")) && File.Exists(Path.Combine(old, "widget.json")), "The old files stay");
        LegacyUserFiles.CopyOnce(TestTemp.NewDir("mig-noprofile")); // nothing there: nothing happens
    }

    private static void Commands(string old)
    {
        var logs = TestTemp.NewDir("mig-logs");
        var target = NewTarget();
        Debug.Assert(MigrationCommand.IsCommand(MigrationCommand.Migrate) && !MigrationCommand.IsCommand("--urls"), "Only our commands");
        Debug.Assert(MigrationCommand.Run([MigrationCommand.Migrate, "--from", TestTemp.NewDir("mig-nothing"), "--to", target, "--log", logs]) == 0, "Nothing to move is a success");
        Debug.Assert(MigrationCommand.Run([MigrationCommand.Complete, "--to", target, "--log", logs]) == 0, "complete");
        Debug.Assert(MigrationCommand.Run([MigrationCommand.Rollback, "--to", target, "--log", logs]) == 0, "rollback");
        Debug.Assert(MigrationCommand.Run([MigrationCommand.Migrate, "--form", old, "--log", logs]) == (int)MigrationCode.BadArguments, "A misspelt option runs nothing");
        Debug.Assert(MigrationCommand.Run([MigrationCommand.Rollback, "--to"]) == (int)MigrationCode.BadArguments, "A missing value runs nothing");
        Debug.Assert(File.ReadAllText(Path.Combine(logs, "migration.log")).Contains("Nothing to move"), "The commands log to the given folder");
    }

    private static void Health()
    {
        var logs = TestTemp.NewDir("mig-health");
        Environment.SetEnvironmentVariable("TITIPPC_DATA_DIR", TestTemp.NewDir("mig-health-data"));
        DatabaseManager.Initialize();
        var port = Environment.GetEnvironmentVariable("TITIPPC_WEB_PORT");
        try
        {
            Phase4Host.Ensure();
            int Wait(int at) => MigrationCommand.Run([MigrationCommand.WaitHealthy, "--timeout", "2", "--port", at.ToString(), "--log", logs]);
            Debug.Assert(Wait(Phase4Host.Port) == 0, "The web host answers with this version");

            // Another program on the port is not mistaken for the service.
            var other = new TcpListener(IPAddress.Loopback, 0);
            other.Start();
            var otherPort = ((IPEndPoint)other.LocalEndpoint).Port;
            var answering = Task.Run(async () =>
            {
                try
                {
                    while (true)
                    {
                        using var client = await other.AcceptTcpClientAsync();
                        var stream = client.GetStream();
                        _ = await stream.ReadAsync(new byte[1024]);
                        const string body = "{\"app\":\"TitipPC\",\"version\":\"2.1.0\"}";
                        await stream.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n{body}"));
                    }
                }
                catch (Exception e) when (e is SocketException or IOException or ObjectDisposedException) { }
            });
            Debug.Assert(Wait(otherPort) == (int)MigrationCode.NotHealthy, "Another version is not healthy");
            other.Stop();
            answering.Wait(2000);
            Debug.Assert(Wait(otherPort) == (int)MigrationCode.NotHealthy, "Nobody listening is not healthy");
        }
        finally
        {
            Phase4Host.Stop();
            Environment.SetEnvironmentVariable("TITIPPC_WEB_PORT", port);
            SqliteConnection.ClearAllPools();
        }
    }

    // ── helpers ──

    private static string NewTarget() => Path.Combine(TestTemp.NewDir("mig-target"), "TitipPC");

    private static MigrationFrom2x Migration(string old, string target, Func<string, bool>? secure = null,
        Func<string, long>? free = null, Action<string>? stage = null, Func<string, bool>? trusted = null) => new()
    {
        OldDir = old,
        NewDir = target,
        Log = Lines.Add,
        Secure = secure ?? (_ => true), // the real ACL would lock out a test that is not elevated; checked once above
        FreeSpace = free ?? (_ => long.MaxValue),
        Stage = stage ?? (_ => { }),
        Trusted = trusted ?? (_ => true), // scratch folders belong to the test user; FolderTrust is checked on its own
    };

    private static void Junction(string link, string target)
    {
        using var mklink = Process.Start(new ProcessStartInfo("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"") { CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true })!;
        mklink.WaitForExit();
        Debug.Assert(mklink.ExitCode == 0, "junction made");
    }

    private static List<string> Hashes(string folder) => Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories)
        .Order(StringComparer.Ordinal)
        .Select(f => Path.GetRelativePath(folder, f) + " " + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(f)))).ToList();

    private static SqliteConnection Db(string dir)
    {
        var connection = new SqliteConnection($"Data Source={Path.Combine(dir, "data.db")};Pooling=False");
        connection.Open();
        return connection;
    }

    private static long Scalar(string dir, string sql)
    {
        using var connection = Db(dir);
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        return Convert.ToInt64(command.ExecuteScalar());
    }

    private static void Execute(string dir, string sql)
    {
        using var connection = Db(dir);
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    private static List<string> Strings(string dir, string sql)
    {
        using var connection = Db(dir);
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        using var reader = command.ExecuteReader();
        var list = new List<string>();
        while (reader.Read()) list.Add(reader.GetString(0));
        return list;
    }

    private static string Protect(string text, string entropy) =>
        Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(text), Encoding.UTF8.GetBytes(entropy), DataProtectionScope.LocalMachine));

    private static string? Unprotect(string blob, string entropy)
    {
        try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(blob), Encoding.UTF8.GetBytes(entropy), DataProtectionScope.LocalMachine)); }
        catch (CryptographicException) { return null; }
    }
}
