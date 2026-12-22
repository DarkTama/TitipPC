using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;
using TitipPC.Core.Data;
using TitipPC.Core.Setup;

namespace TitipPC.Core.Migration;

/// <summary>Exit codes of the migration commands. The installer treats everything but 0 as a failed move.</summary>
public enum MigrationCode
{
    Ok = 0,
    Unexpected = 1,
    BadArguments = 2,
    NotEnoughSpace = 3,
    CopyFailed = 4,
    VerifyFailed = 5,
    CannotSecure = 6,
    NotHealthy = 10,
}

/// <summary>
/// Moves the data of a 2.x install to the TitipPC folder. The old folder is only ever read: everything is built in
/// "&lt;new&gt;.partial", checked, and then renamed. Nothing that is logged may hold a secret or a setting value.
/// </summary>
public sealed class MigrationFrom2x
{
    public const long FreeSpaceMargin = 500L * 1024 * 1024;
    private const string Database = "data.db";
    private const string Captures = "captures";
    private const string Staging = ".staging";
    // Not copied as files: the database goes through the backup API.
    private static readonly string[] DatabaseFiles = [Database, Database + "-wal", Database + "-shm", Database + "-journal"];

    public required string OldDir { get; init; }
    public required string NewDir { get; init; }
    public Action<string> Log { get; init; } = _ => { };
    /// <summary>Locks a new, still empty folder to SYSTEM and Administrators. False stops the migration.</summary>
    public Func<string, bool> Secure { get; init; } = dir => DataDirAcl.Apply(dir, ignoreOverride: true);
    public Func<string, long> FreeSpace { get; init; } = dir => new DriveInfo(Path.GetPathRoot(Path.GetFullPath(dir))!).AvailableFreeSpace;
    /// <summary>Whether a folder that is already there is ours: see <see cref="FolderTrust"/>.</summary>
    public Func<string, bool> Trusted { get; init; } = FolderTrust.IsTrusted;
    /// <summary>Test hook: throws to stand for a crash after the named stage.</summary>
    public Action<string> Stage { get; init; } = _ => { };

    private string PartialDir => NewDir.TrimEnd('\\') + ".partial";

    public MigrationCode Run()
    {
        try
        {
            return Migrate();
        }
        catch (MigrationFailed e)
        {
            Log("FAILED: " + e.Message);
            Discard();
            return e.Code;
        }
        catch (Exception e)
        {
            Log($"FAILED: {e.GetType().Name}: {e.Message}");
            Discard();
            return e is IOException or UnauthorizedAccessException or SqliteException ? MigrationCode.CopyFailed : MigrationCode.Unexpected;
        }
    }

    /// <summary>
    /// The data folder of a fresh install or a 3.x upgrade, before the service uses it: a folder someone else made is set
    /// aside, and the folder is made (when missing) and locked.
    /// </summary>
    public static MigrationCode PrepareDataFolder(string newDir, Action<string> log, Func<string, bool>? trusted = null, Func<string, bool>? secure = null)
    {
        trusted ??= FolderTrust.IsTrusted;
        secure ??= dir => DataDirAcl.Apply(dir, ignoreOverride: true);
        try
        {
            if (Directory.Exists(newDir) && !trusted(newDir)) SetAside(newDir, log);
            Directory.CreateDirectory(newDir);
            if (!SafeDelete.IsReparsePoint(newDir) && trusted(newDir) && secure(newDir)) return MigrationCode.Ok;
            log("prepare-data-folder FAILED: the data folder could not be secured.");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            log($"prepare-data-folder FAILED: {e.GetType().Name}: {e.Message}");
        }
        return MigrationCode.CannotSecure;
    }

    /// <summary>An empty folder or a link is removed (the link only); anything else is renamed, never deleted.</summary>
    private static void SetAside(string dir, Action<string> log)
    {
        if (SafeDelete.IsReparsePoint(dir) || !Directory.EnumerateFileSystemEntries(dir).Any())
        {
            Directory.Delete(dir);
            log("An empty folder or link was removed: " + dir);
            return;
        }
        var aside = $"{dir.TrimEnd('\\')}.aside-{DateTime.Now:yyyyMMddHHmmss-fff}";
        Directory.Move(dir, aside);
        log($"{dir} was set aside as {aside}");
    }

    /// <summary>Marks a moved folder as the real one. Nothing to do when this PC was not moved.</summary>
    public static MigrationCode Complete(string newDir, Action<string> log, DateTime now)
    {
        var marker = MigrationMarker.Read(newDir);
        if (marker is null) { log("complete-migration: no marker, nothing to mark."); return MigrationCode.Ok; }
        if (marker.State != MigrationMarker.Complete)
            (marker with { State = MigrationMarker.Complete, CompletedAt = now }).Write(newDir);
        log("complete-migration: the move is marked complete.");
        return MigrationCode.Ok;
    }

    /// <summary>Removes what this move made. A folder that is complete, or has no marker, is left alone.</summary>
    public static MigrationCode Rollback(string newDir, Action<string> log)
    {
        SafeDelete.Folder(newDir.TrimEnd('\\') + ".partial");
        if (!Directory.Exists(newDir)) return MigrationCode.Ok;
        if (MigrationMarker.Read(newDir)?.State != MigrationMarker.Unverified)
        {
            log("rollback-migration: the data folder is not an unverified copy, left as it is.");
            return MigrationCode.Ok;
        }
        SafeDelete.Folder(newDir);
        log("rollback-migration: the unverified copy was deleted.");
        return MigrationCode.Ok;
    }

    private void Discard()
    {
        try { SafeDelete.Folder(PartialDir); }
        catch (Exception e) { Log("Could not delete the partial copy: " + e.Message); }
    }

    private MigrationCode Migrate()
    {
        Log($"Migration from {OldDir} to {NewDir} (version {AppVersion.Current}).");
        // Before its marker or database is believed, or even looked at: whose folder is it?
        if (Directory.Exists(NewDir) && !Trusted(NewDir))
        {
            Log("The new data folder was not made by SYSTEM or an administrator.");
            SetAside(NewDir, Log);
        }
        // First: without an old database nothing is deleted either, not even an unverified copy (it may be the only one left).
        var oldDatabase = Path.Combine(OldDir, Database);
        if (!File.Exists(oldDatabase))
        {
            Log("There is no old database. Nothing to move.");
            return MigrationCode.Ok;
        }
        if (Directory.Exists(NewDir))
        {
            switch (MigrationMarker.Read(NewDir)?.State)
            {
                case MigrationMarker.Complete:
                    Log("The data was already moved. Nothing to do.");
                    return MigrationCode.Ok;
                case MigrationMarker.Unverified:
                    Log("An unverified copy of an earlier run is deleted and copied again.");
                    SafeDelete.Folder(NewDir);
                    break;
                default:
                    if (File.Exists(Path.Combine(NewDir, Database)))
                    {
                        Log("The new data folder holds a database that this migration did not make. It is kept; nothing is copied.");
                        return MigrationCode.Ok;
                    }
                    break;
            }
        }
        SafeDelete.Folder(PartialDir);
        ClearTheWay();

        var needed = Measure(OldDir).Bytes + FreeSpaceMargin;
        var free = FreeSpace(NewDir);
        if (free < needed)
            throw new MigrationFailed(MigrationCode.NotEnoughSpace, $"Not enough free space: {needed >> 20} MB needed, {free >> 20} MB free.");

        Stage("cleared");
        CreatePartial();
        Stage("secured");

        var database = Path.Combine(PartialDir, Database);
        var counts = CopyDatabase(oldDatabase, database);
        Stage("database");
        CopyFiles(OldDir, PartialDir, topLevel: true);
        Stage("files");

        using (var connection = Open(database))
        {
            RewriteCapturePaths(connection);
            ReprotectVpsSecret(connection);
            ReportOldNames(connection);
            Verify(connection, counts);
        }
        Stage("verified");

        new MigrationMarker { Source = OldDir, Version = AppVersion.Current, Time = DateTime.Now }.Write(PartialDir);
        Directory.Move(PartialDir, NewDir);
        Log("Copy verified.");
        return MigrationCode.Ok;
    }

    /// <summary>The new folder, when it is there without a database: an empty one goes, anything else is set aside.</summary>
    private void ClearTheWay()
    {
        if (Directory.Exists(NewDir)) SetAside(NewDir, Log);
    }

    /// <summary>
    /// A user may make the folder again between clearing and creating it. So: not a link and ours before its permissions
    /// are changed (that would follow a link), and still ours and empty once nobody else can write into it.
    /// </summary>
    private void CreatePartial()
    {
        bool Ours() => !SafeDelete.IsReparsePoint(PartialDir) && Trusted(PartialDir);
        Directory.CreateDirectory(PartialDir);
        if (!Ours() || !Secure(PartialDir) || !Ours() || Directory.EnumerateFileSystemEntries(PartialDir).Any())
            throw new MigrationFailed(MigrationCode.CannotSecure, "Could not make a new data folder that only SYSTEM and Administrators control.");
    }

    /// <summary>
    /// The database and its write-ahead log are copied out with writers refused, so a running old service makes this fail.
    /// The copy, not the original, is then opened and written to the new database with the SQLite backup API.
    /// </summary>
    private Dictionary<string, long> CopyDatabase(string source, string destination)
    {
        var staging = Path.Combine(PartialDir, Staging);
        Directory.CreateDirectory(staging);
        foreach (var suffix in new[] { "", "-wal", "-journal" })
            if (File.Exists(source + suffix))
                CopyFile(source + suffix, Path.Combine(staging, Database + suffix), FileShare.Read);

        Dictionary<string, long> counts;
        using (var from = Open(Path.Combine(staging, Database)))
        {
            using (var to = Open(destination)) from.BackupDatabase(to);
            counts = RowCounts(from);
        }
        SafeDelete.Folder(staging);
        return counts;
    }

    private void CopyFiles(string from, string to, bool topLevel)
    {
        Directory.CreateDirectory(to);
        foreach (var file in Directory.EnumerateFiles(from))
        {
            var name = Path.GetFileName(file);
            if (topLevel && (DatabaseFiles.Contains(name, StringComparer.OrdinalIgnoreCase) || name == MigrationMarker.FileName)) continue;
            if (SafeDelete.IsReparsePoint(file)) { Log("Skipped a link: " + file); continue; }
            // A log may still be open for writing by a closing app; a capture never is.
            CopyFile(file, Path.Combine(to, name), FileShare.ReadWrite | FileShare.Delete);
        }
        foreach (var folder in Directory.EnumerateDirectories(from))
        {
            if (SafeDelete.IsReparsePoint(folder)) { Log("Skipped a linked folder: " + folder); continue; }
            CopyFiles(folder, Path.Combine(to, Path.GetFileName(folder)), topLevel: false);
        }
    }

    // A stream copy, so the new file takes the new folder's permissions and nothing is written to the source.
    private static void CopyFile(string source, string destination, FileShare share)
    {
        using var input = new FileStream(source, FileMode.Open, FileAccess.Read, share);
        using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        input.CopyTo(output);
    }

    private static (int Files, long Bytes) Measure(string folder)
    {
        if (!Directory.Exists(folder)) return (0, 0);
        var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false };
        var files = new DirectoryInfo(folder).EnumerateFiles("*", options).ToList();
        return (files.Count, files.Sum(f => f.Length));
    }

    private void RewriteCapturePaths(SqliteConnection connection)
    {
        if (!RowCounts(connection).ContainsKey("screen_captures")) return;
        var prefix = OldDir.TrimEnd('\\') + "\\";
        var changes = new List<(long Id, string Path)>();
        var outside = 0;
        using (var select = Command(connection, "SELECT id, file_path FROM screen_captures"))
        using (var reader = select.ExecuteReader())
        {
            while (reader.Read())
            {
                var path = reader.GetString(1);
                if (path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    changes.Add((reader.GetInt64(0), Path.Combine(NewDir, path[prefix.Length..])));
                else outside++;
            }
        }
        using var transaction = connection.BeginTransaction();
        foreach (var (id, path) in changes)
        {
            using var update = Command(connection, "UPDATE screen_captures SET file_path = @p WHERE id = @id", ("@p", path), ("@id", id));
            update.Transaction = transaction;
            update.ExecuteNonQuery();
        }
        transaction.Commit();
        Log($"Capture paths rewritten: {changes.Count}. Left as they are (outside the old folder): {outside}.");
    }

    private void ReprotectVpsSecret(SqliteConnection connection)
    {
        using var select = Command(connection, "SELECT value FROM app_settings WHERE key = @k", ("@k", SettingsRepository.KeyVpsSecret));
        if (select.ExecuteScalar() is not string stored || stored.Length == 0) return;
        byte[] plain;
        try
        {
            plain = ProtectedData.Unprotect(Convert.FromBase64String(stored), Encoding.UTF8.GetBytes(LegacyNames.VpsSecretEntropy), DataProtectionScope.LocalMachine);
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            Log("The VPS secret cannot be decrypted; it is left as it is. The VPS has to be linked again if it does not connect.");
            return;
        }
        var blob = ProtectedData.Protect(plain, Encoding.UTF8.GetBytes(ProductNames.VpsSecretEntropy), DataProtectionScope.LocalMachine);
        CryptographicOperations.ZeroMemory(plain);
        using var update = Command(connection, "UPDATE app_settings SET value = @v WHERE key = @k",
            ("@v", Convert.ToBase64String(blob)), ("@k", SettingsRepository.KeyVpsSecret));
        update.ExecuteNonQuery();
        Log("The VPS secret was encrypted again for TitipPC.");
    }

    /// <summary>
    /// Looks for the old name or folder anywhere else in the schema and the text columns, and logs where (never what).
    /// Process names of our own old programs in the usage tables are expected: they are kept so they stay hidden.
    /// </summary>
    private void ReportOldNames(SqliteConnection connection)
    {
        var needles = new[] { LegacyNames.UserFolder, LegacyNames.DisplayName, OldDir };
        var where = string.Join(" OR ", needles.Select((_, i) => $"instr(lower(CAST({{0}} AS TEXT)), lower(@n{i})) > 0"));
        var args = needles.Select((n, i) => ($"@n{i}", (object)n)).ToArray();

        using (var schema = Command(connection, "SELECT COUNT(*) FROM sqlite_master WHERE " + string.Format(where, "sql"), args))
            if (Convert.ToInt64(schema.ExecuteScalar()) > 0) Log("The old name occurs in the database schema.");

        foreach (var table in RowCounts(connection).Keys)
        {
            var columns = new List<string>();
            using (var info = Command(connection, $"SELECT name FROM pragma_table_info('{table}')"))
            using (var reader = info.ExecuteReader())
                while (reader.Read()) columns.Add(reader.GetString(0));
            foreach (var column in columns)
            {
                using var count = Command(connection, $"SELECT COUNT(*) FROM \"{table}\" WHERE " + string.Format(where, $"\"{column}\""), args);
                var hits = Convert.ToInt64(count.ExecuteScalar());
                if (hits > 0) Log($"The old name occurs in {table}.{column}: {hits} row(s), kept as they are.");
            }
        }
    }

    private void Verify(SqliteConnection connection, Dictionary<string, long> expected)
    {
        using (var check = Command(connection, "PRAGMA integrity_check"))
            if (check.ExecuteScalar() as string is not "ok")
                throw new MigrationFailed(MigrationCode.VerifyFailed, "The copied database fails the integrity check.");

        var actual = RowCounts(connection);
        if (actual.Count != expected.Count || expected.Any(t => !actual.TryGetValue(t.Key, out var n) || n != t.Value))
            throw new MigrationFailed(MigrationCode.VerifyFailed, "Tables or row counts differ: expected "
                + Describe(expected) + ", got " + Describe(actual));
        Log("Rows: " + Describe(actual));

        var source = Measure(Path.Combine(OldDir, Captures));
        var copy = Measure(Path.Combine(PartialDir, Captures));
        if (source != copy)
            throw new MigrationFailed(MigrationCode.VerifyFailed, $"Captures differ: {source.Files} files / {source.Bytes} bytes, copied {copy.Files} / {copy.Bytes}.");
        Log($"Captures: {copy.Files} files, {copy.Bytes} bytes.");
    }

    private static string Describe(Dictionary<string, long> counts) =>
        string.Join(", ", counts.OrderBy(t => t.Key, StringComparer.Ordinal).Select(t => $"{t.Key}={t.Value}"));

    private static Dictionary<string, long> RowCounts(SqliteConnection connection)
    {
        var names = new List<string>();
        using (var tables = Command(connection, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"))
        using (var reader = tables.ExecuteReader())
            while (reader.Read()) names.Add(reader.GetString(0));
        return names.ToDictionary(n => n, n =>
        {
            using var count = Command(connection, $"SELECT COUNT(*) FROM \"{n}\"");
            return Convert.ToInt64(count.ExecuteScalar());
        });
    }

    // No pooling: every handle is closed when disposed, so folders can be renamed and deleted right after.
    private static SqliteConnection Open(string path)
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString());
        connection.Open();
        return connection;
    }

    private static SqliteCommand Command(SqliteConnection connection, string sql, params (string Name, object Value)[] parameters)
    {
        var command = connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in parameters) command.Parameters.AddWithValue(name, value);
        return command;
    }

    private sealed class MigrationFailed(MigrationCode code, string message) : Exception(message)
    {
        public MigrationCode Code { get; } = code;
    }
}
