using System.Text.Json;

namespace TitipPC.Core.Migration;

/// <summary>
/// The file in the new data folder that says it was made by moving a 2.x install, and how far that got. A data folder
/// with a database and no marker belongs to a real 3.x install and is never overwritten or deleted by the migration.
/// </summary>
public sealed record MigrationMarker
{
    public const string FileName = "migration.json";
    public const string Unverified = "unverified";
    public const string Complete = "complete";

    public string Source { get; init; } = "";
    public string Version { get; init; } = "";
    public DateTime Time { get; init; }
    public string State { get; init; } = Unverified;
    public DateTime? CompletedAt { get; init; }
    /// <summary>The different days (yyyy-MM-dd) the service has started on since the move was completed.</summary>
    public List<string> StartDays { get; init; } = [];

    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, WriteIndented = true };

    /// <summary>Null when there is none, or it cannot be read: an unreadable marker never permits deleting anything.</summary>
    public static MigrationMarker? Read(string dataDir)
    {
        try
        {
            var marker = JsonSerializer.Deserialize<MigrationMarker>(File.ReadAllText(Path.Combine(dataDir, FileName)), Json);
            return marker is { State: Unverified or Complete } ? marker : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    public void Write(string dataDir)
    {
        var path = Path.Combine(dataDir, FileName);
        File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(this, Json));
        File.Move(path + ".tmp", path, overwrite: true);
    }
}
