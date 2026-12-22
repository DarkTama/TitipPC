using System.Security.AccessControl;
using System.Security.Principal;

namespace TitipPC.Core.Migration;

/// <summary>
/// Standard users may create folders in C:\ProgramData, so a data folder that is already there is not necessarily ours.
/// Ours are made by the service (SYSTEM) or by the elevated installer or admin app, and are owned by SYSTEM or
/// Administrators; a standard user cannot give a folder either owner, and locking its permissions later does not change it.
/// </summary>
public static class FolderTrust
{
    /// <summary>A real folder (not a link) owned by SYSTEM or Administrators. False when that cannot be read.</summary>
    public static bool IsTrusted(string folder)
    {
        try
        {
            var info = new DirectoryInfo(folder);
            if (!info.Exists || (info.Attributes & FileAttributes.ReparsePoint) != 0) return false;
            return info.GetAccessControl(AccessControlSections.Owner).GetOwner(typeof(SecurityIdentifier)) is SecurityIdentifier owner
                && (owner.IsWellKnown(WellKnownSidType.LocalSystemSid) || owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
