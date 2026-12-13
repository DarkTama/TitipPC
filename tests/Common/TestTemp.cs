using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Threading;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;

/// <summary>
/// Every temp folder a .NET test or the UI smoke creates lives under %TEMP%\pc-tests\&lt;run-id&gt;\.
/// The whole run folder is deleted on exit (also after a failed run, through ProcessExit), and run folders older
/// than 24 hours are swept at start, so an interrupted run never fills the disk.
/// Linked into ParentalControl.Tests and ParentalControl.UiSmoke.
/// </summary>
internal static class TestTemp
{
    public static readonly string Root = Path.Combine(Path.GetTempPath(), "pc-tests");
    public static readonly string RunDir = Path.Combine(Root, DateTime.UtcNow.ToString("yyyyMMddHHmmss") + "-" + Environment.ProcessId);
    private static int _counter;

    static TestTemp()
    {
        // A test host must never listen on the LAN: a firewall prompt per worktree is not acceptable.
        Environment.SetEnvironmentVariable("PARENTAL_CONTROL_WEB_LOOPBACK", "1");
        SweepOld();
        Directory.CreateDirectory(RunDir);
        AppDomain.CurrentDomain.ProcessExit += (_, _) => Cleanup();
        // A failed Debug.Assert normally ends the process through FailFast, which skips ProcessExit and left the run folder behind.
        System.Diagnostics.Trace.Listeners.Clear();
        System.Diagnostics.Trace.Listeners.Add(new FailListener());
    }

    private sealed class FailListener : System.Diagnostics.TraceListener
    {
        public override void Write(string? message) => Console.Error.Write(message);
        public override void WriteLine(string? message) => Console.Error.WriteLine(message);
        public override void Fail(string? message, string? detailMessage)
        {
            Console.Error.WriteLine("Assertion failed.");
            Console.Error.WriteLine(message);
            if (!string.IsNullOrEmpty(detailMessage)) Console.Error.WriteLine(detailMessage);
            Console.Error.WriteLine(Environment.StackTrace);
            Cleanup();
            Environment.Exit(134);
        }
    }

    /// <summary>Forces the static constructor (loopback switch, sweep, exit hook) to run.</summary>
    public static void Init() { }

    /// <summary>Runs before every delete attempt: lets a test project release handles it knows about (pooled database connections).</summary>
    public static Action? BeforeDelete = null;

    /// <summary>A new, empty, unique folder under the run folder. Deleted with the run.</summary>
    public static string NewDir(string prefix)
    {
        var path = Path.Combine(RunDir, prefix + "-" + Interlocked.Increment(ref _counter) + "-" + Guid.NewGuid().ToString("N")[..8]);
        Directory.CreateDirectory(path);
        return path;
    }

    /// <summary>A path for a file (not created) under the run folder.</summary>
    public static string NewFile(string prefix, string extension) => Path.Combine(RunDir, prefix + "-" + Guid.NewGuid().ToString("N")[..8] + extension);

    /// <summary>Deletes a folder the test made, even one with a restrictive ACL. Never throws.</summary>
    public static void Delete(string dir)
    {
        try
        {
            if (!Directory.Exists(dir)) return;
            ResetAcl(dir);
            // A just-stopped child process or a pooled database handle can hold a file for a moment.
            for (var attempt = 0; attempt < 8 && Directory.Exists(dir); attempt++)
            {
                try { BeforeDelete?.Invoke(); Directory.Delete(dir, true); }
                catch { GC.Collect(); GC.WaitForPendingFinalizers(); Thread.Sleep(250); }
            }
        }
        catch { }
    }

    /// <summary>Restores inheritance and gives the current user full control, so the folder can always be deleted.</summary>
    public static void ResetAcl(string dir)
    {
        try
        {
            var me = WindowsIdentity.GetCurrent().User!;
            foreach (var d in new[] { dir }.Concat(SafeDirs(dir)))
            {
                try
                {
                    var info = new DirectoryInfo(d);
                    var sec = info.GetAccessControl();
                    sec.SetAccessRuleProtection(false, false);
                    sec.AddAccessRule(new FileSystemAccessRule(me, FileSystemRights.FullControl,
                        InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                    info.SetAccessControl(sec);
                }
                catch { }
            }
        }
        catch { }
    }

    private static IEnumerable<string> SafeDirs(string dir)
    {
        try { return Directory.EnumerateDirectories(dir, "*", SearchOption.AllDirectories).ToList(); }
        catch { return Array.Empty<string>(); }
    }

    public static void Cleanup() => Delete(RunDir);

    private static void SweepOld()
    {
        try
        {
            if (!Directory.Exists(Root)) return;
            foreach (var d in Directory.EnumerateDirectories(Root))
            {
                try { if (DateTime.UtcNow - Directory.GetLastWriteTimeUtc(d) > TimeSpan.FromHours(24)) Delete(d); }
                catch { }
            }
        }
        catch { }
    }
}
