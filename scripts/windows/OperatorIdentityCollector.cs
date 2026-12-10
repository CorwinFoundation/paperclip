using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;

namespace Paperclip.OperatorIdentity
{
    // Library only: no entry point, command arguments, output, or file access.
    public static class Collector
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Luid { public uint LowPart; public int HighPart; }

        [StructLayout(LayoutKind.Sequential)]
        private struct TokenStatistics
        {
            public Luid TokenId;
            public Luid AuthenticationId;
            public long ExpirationTime;
            public int TokenType;
            public int ImpersonationLevel;
            public uint DynamicCharged;
            public uint DynamicAvailable;
            public uint GroupCount;
            public uint PrivilegeCount;
            public Luid ModifiedId;
        }

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetTokenInformation(
            IntPtr token, int informationClass, out TokenStatistics information,
            uint informationLength, out uint returnLength);

        public sealed class Identity
        {
            public string hostname { get; internal set; }
            public string os { get; internal set; }
            public string currentUser { get; internal set; }
            public string userSid { get; internal set; }
            public int windowsSessionId { get; internal set; }
            public string logonId { get; internal set; }
        }

        public static Identity Collect()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT)
                throw new PlatformNotSupportedException("Windows identity required");
            // Reject impersonation so the reported identity is the worker process.
            using (var impersonated = WindowsIdentity.GetCurrent(true))
            {
                if (impersonated != null)
                    throw new InvalidOperationException("Impersonated worker is unsupported");
            }
            using (var identity = WindowsIdentity.GetCurrent())
            using (var process = Process.GetCurrentProcess())
            {
                var size = (uint)Marshal.SizeOf(typeof(TokenStatistics));
                TokenStatistics statistics;
                uint returned;
                if (!GetTokenInformation(identity.Token, 10, out statistics, size, out returned))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (returned != size || identity.User == null || process.SessionId <= 0)
                    throw new InvalidOperationException("Interactive Windows identity unavailable");
                var logon = ((ulong)(uint)statistics.AuthenticationId.HighPart << 32)
                    | statistics.AuthenticationId.LowPart;
                return new Identity {
                    hostname = Environment.MachineName,
                    os = "windows",
                    currentUser = identity.Name,
                    userSid = identity.User.Value,
                    windowsSessionId = process.SessionId,
                    logonId = "0x" + logon.ToString("x", System.Globalization.CultureInfo.InvariantCulture)
                };
            }
        }
    }
}
