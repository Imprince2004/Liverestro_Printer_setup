using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32;

[assembly: AssemblyTitle("Printer Bridge Uninstaller")]
[assembly: AssemblyDescription("Uninstallation utility for Printer Bridge Service.")]
[assembly: AssemblyConfiguration("")]
[assembly: AssemblyCompany("LiveRestro POS Systems")]
[assembly: AssemblyProduct("Printer Bridge")]
[assembly: AssemblyCopyright("Copyright © 2026 LiveRestro POS Systems")]
[assembly: AssemblyTrademark("")]
[assembly: AssemblyCulture("")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

public class Uninstall
{
    public static void Main(string[] args)
    {
        try
        {
            Console.WriteLine("Uninstalling Printer Bridge...");

            // 1. Stop the service natively
            Console.WriteLine("Stopping background service...");
            NativeServiceHelper.StopService("PrinterBridge");
            
            // Wait for service to stop (up to 10 seconds)
            bool serviceStopped = false;
            for (int i = 0; i < 20; i++)
            {
                string status = NativeServiceHelper.GetServiceStatus("PrinterBridge");
                if (status == "STOPPED" || status == "NOT_FOUND")
                {
                    serviceStopped = true;
                    break;
                }
                Thread.Sleep(500);
            }

            if (!serviceStopped)
            {
                Console.WriteLine("Service did not stop in time. Terminating remaining processes...");
            }

            // 2. Kill any lingering processes (including node and watchdog wrapper)
            KillProcesses();
            Thread.Sleep(1000);

            // 3. Delete the service registration natively
            Console.WriteLine("Removing background service registration...");
            NativeServiceHelper.DeleteServiceRegistration("PrinterBridge");
            Thread.Sleep(1000);

            // 4. Remove Add/Remove Programs registry key
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall", true))
                {
                    if (key != null)
                    {
                        key.DeleteSubKeyTree("PrinterBridge", false);
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("Error removing registry keys: " + ex.Message);
            }

            // 5. Remove Start Menu folder
            try
            {
                string commonPrograms = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
                string startMenuDir = Path.Combine(commonPrograms, "Printer Bridge");
                if (Directory.Exists(startMenuDir))
                {
                    Directory.Delete(startMenuDir, true);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("Error removing Start Menu shortcuts: " + ex.Message);
            }

            // 6. Delete files and self-destruct directory (using retries for locked files)
            string appDir = AppDomain.CurrentDomain.BaseDirectory;
            DeleteFilesWithRetry(appDir);

            // 7. Schedule self-deletion of uninstaller executable and folder
            SelfDestruct(appDir);
        }
        catch (Exception ex)
        {
            Console.WriteLine("Uninstall failed: " + ex.Message);
            Thread.Sleep(3000);
        }
    }

    private static void KillProcesses()
    {
        try
        {
            string currentFolder = AppDomain.CurrentDomain.BaseDirectory.ToLower().TrimEnd('\\');
            
            // Kill node
            foreach (var proc in Process.GetProcessesByName("node"))
            {
                try
                {
                    string procPath = proc.MainModule.FileName.ToLower();
                    if (procPath.StartsWith(currentFolder))
                    {
                        proc.Kill();
                        proc.WaitForExit(3000);
                    }
                }
                catch {}
            }

            // Kill PrinterBridgeService
            foreach (var proc in Process.GetProcessesByName("PrinterBridgeService"))
            {
                try
                {
                    string procPath = proc.MainModule.FileName.ToLower();
                    if (procPath.StartsWith(currentFolder))
                    {
                        proc.Kill();
                        proc.WaitForExit(3000);
                    }
                }
                catch {}
            }
        }
        catch {}
    }

    private static void DeleteFilesWithRetry(string dir)
    {
        try
        {
            string selfPath = typeof(Uninstall).Assembly.Location;
            foreach (string file in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
            {
                try
                {
                    if (string.Compare(file, selfPath, StringComparison.OrdinalIgnoreCase) == 0)
                        continue;

                    bool deleted = false;
                    for (int attempt = 0; attempt < 10; attempt++)
                    {
                        try
                        {
                            File.Delete(file);
                            deleted = true;
                            break;
                        }
                        catch (IOException)
                        {
                            Thread.Sleep(500); // Wait for locks to release
                        }
                    }
                }
                catch {}
            }

            // Clean directories
            foreach (string subDir in Directory.GetDirectories(dir))
            {
                try
                {
                    Directory.Delete(subDir, true);
                }
                catch {}
            }
        }
        catch {}
    }

    private static void SelfDestruct(string dir)
    {
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "cmd.exe";
            psi.Arguments = string.Format("/c timeout /t 2 & rmdir /s /q \"{0}\"", dir.TrimEnd('\\'));
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            Process.Start(psi);
        }
        catch {}
    }
}

public static class NativeServiceHelper
{
    private const uint SC_MANAGER_ALL_ACCESS = 0xF003F;
    private const uint SERVICE_ALL_ACCESS = 0xF01FF;
    private const uint SERVICE_CONTROL_STOP = 0x00000001;
    private const uint SERVICE_STOPPED = 0x00000001;
    private const uint SERVICE_RUNNING = 0x00000004;

    [DllImport("advapi32.dll", EntryPoint = "OpenSCManagerW", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenSCManager(string machineName, string databaseName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", EntryPoint = "OpenServiceW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenService(IntPtr hSCManager, string lpServiceName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteService(IntPtr hService);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ControlService(IntPtr hService, uint dwControl, ref SERVICE_STATUS lpServiceStatus);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CloseServiceHandle(IntPtr hSCObject);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool QueryServiceStatus(IntPtr hService, ref SERVICE_STATUS lpServiceStatus);

    [StructLayout(LayoutKind.Sequential)]
    private struct SERVICE_STATUS
    {
        public uint dwServiceType;
        public uint dwCurrentState;
        public uint dwControlsAccepted;
        public uint dwWin32ExitCode;
        public uint dwServiceSpecificExitCode;
        public uint dwCheckPoint;
        public uint dwWaitHint;
    }

    public static bool StopService(string serviceName)
    {
        IntPtr scm = OpenSCManager(null, null, SC_MANAGER_ALL_ACCESS);
        if (scm == IntPtr.Zero) return false;

        IntPtr svc = OpenService(scm, serviceName, SERVICE_ALL_ACCESS);
        if (svc != IntPtr.Zero)
        {
            SERVICE_STATUS status = new SERVICE_STATUS();
            ControlService(svc, SERVICE_CONTROL_STOP, ref status);
            CloseServiceHandle(svc);
        }

        CloseServiceHandle(scm);
        return true;
    }

    public static bool DeleteServiceRegistration(string serviceName)
    {
        IntPtr scm = OpenSCManager(null, null, SC_MANAGER_ALL_ACCESS);
        if (scm == IntPtr.Zero) return false;

        IntPtr svc = OpenService(scm, serviceName, SERVICE_ALL_ACCESS);
        if (svc != IntPtr.Zero)
        {
            SERVICE_STATUS status = new SERVICE_STATUS();
            ControlService(svc, SERVICE_CONTROL_STOP, ref status);
            DeleteService(svc);
            CloseServiceHandle(svc);
        }

        CloseServiceHandle(scm);
        return true;
    }

    public static string GetServiceStatus(string serviceName)
    {
        IntPtr scm = OpenSCManager(null, null, SC_MANAGER_ALL_ACCESS);
        if (scm == IntPtr.Zero) return "UNKNOWN";

        IntPtr svc = OpenService(scm, serviceName, SERVICE_ALL_ACCESS);
        if (svc == IntPtr.Zero)
        {
            CloseServiceHandle(scm);
            return "NOT_FOUND";
        }

        SERVICE_STATUS status = new SERVICE_STATUS();
        bool ok = QueryServiceStatus(svc, ref status);
        CloseServiceHandle(svc);
        CloseServiceHandle(scm);

        if (!ok) return "UNKNOWN";
        if (status.dwCurrentState == SERVICE_STOPPED) return "STOPPED";
        if (status.dwCurrentState == SERVICE_RUNNING) return "RUNNING";
        return "OTHER";
    }
}

