using System.Security.Cryptography;
using System.Text;
using TitipPC.Core.Data;

namespace TitipPC.Core.Vps;

/// <summary>The PC's tunnel secret, protected with DPAPI (machine scope) before it reaches the database.</summary>
public static class VpsSecretStore
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes(ProductNames.VpsSecretEntropy);
    // Only read: a secret 2.x saved, on a PC whose data was copied without the migration.
    private static readonly byte[] OldEntropy = Encoding.UTF8.GetBytes(LegacyNames.VpsSecretEntropy);

    public static void Save(string secret)
    {
        var blob = ProtectedData.Protect(Encoding.UTF8.GetBytes(secret), Entropy, DataProtectionScope.LocalMachine);
        SettingsRepository.Set(SettingsRepository.KeyVpsSecret, Convert.ToBase64String(blob));
    }

    /// <summary>The secret, or null when none is stored or it cannot be decrypted.</summary>
    public static string? Load()
    {
        var stored = SettingsRepository.Get(SettingsRepository.KeyVpsSecret, "");
        if (stored.Length == 0) return null;
        try
        {
            var blob = Convert.FromBase64String(stored);
            byte[] plain;
            try { plain = ProtectedData.Unprotect(blob, Entropy, DataProtectionScope.LocalMachine); }
            catch (CryptographicException) { plain = ProtectedData.Unprotect(blob, OldEntropy, DataProtectionScope.LocalMachine); }
            return Encoding.UTF8.GetString(plain);
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            return null;
        }
    }

    public static void Clear() => SettingsRepository.Set(SettingsRepository.KeyVpsSecret, "");
}
