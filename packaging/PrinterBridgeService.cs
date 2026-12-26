using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

[assembly: AssemblyTitle("Printer Bridge Service")]
[assembly: AssemblyDescription("Background service to poll for print jobs and output thermal receipt bills and KOTs.")]
[assembly: AssemblyConfiguration("")]
[assembly: AssemblyCompany("LiveRestro POS Systems")]
[assembly: AssemblyProduct("Printer Bridge")]
[assembly: AssemblyCopyright("Copyright © 2026 LiveRestro POS Systems")]
[assembly: AssemblyTrademark("")]
[assembly: AssemblyCulture("")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]


public class PrinterBridgeService : ServiceBase
{
    private Process nodeProcess;
    private System.Timers.Timer watchdogTimer;
    private bool inWatchdogCheck = false;
    private static string configToken = null;
    private static readonly object LogLock = new object();

    public PrinterBridgeService()
    {
        this.ServiceName = "PrinterBridge";
        this.CanStop = true;
        this.CanShutdown = true;
    }

    public static void Main(string[] args)
    {
        ServiceBase.Run(new PrinterBridgeService());
    }

    protected override void OnStart(string[] args)
    {
        Log("INFO", "Windows Service Started");
        LoadToken();
        StartNodeProcess();
        
        watchdogTimer = new System.Timers.Timer();
        watchdogTimer.Interval = 15000; // 15 seconds
        watchdogTimer.Elapsed += WatchdogCheck;
        watchdogTimer.Start();
    }

    protected override void OnStop()
    {
        if (watchdogTimer != null)
        {
            watchdogTimer.Stop();
            watchdogTimer.Dispose();
            watchdogTimer = null;
        }

        StopNodeProcess();
        Log("INFO", "Windows Service Stopped");
    }

    protected override void OnShutdown()
    {
        OnStop();
    }

    private void StartNodeProcess()
    {
        try
        {
            KillDuplicateProcesses(); // Clean up duplicate node processes in our folder

            string nodePath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "node.exe");
            string scriptPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "print-worker-restaurant.js");

            if (!File.Exists(nodePath))
            {
                Log("ERROR", "node.exe not found at " + nodePath);
                return;
            }

            if (!File.Exists(scriptPath))
            {
                Log("ERROR", "print-worker-restaurant.js not found at " + scriptPath);
                return;
            }

            // Cleanup stale lock / heartbeat files in BOTH Temp and ProgramData\PrinterBridge
            CleanupStaleLockFiles();
            try
            {
                string hbFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "heartbeat.json");
                if (File.Exists(hbFile)) File.Delete(hbFile);
            }
            catch {}

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = nodePath;
            psi.Arguments = "\"" + scriptPath + "\"";
            psi.WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory;
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            nodeProcess = new Process();
            nodeProcess.StartInfo = psi;
            nodeProcess.EnableRaisingEvents = true;

            nodeProcess.OutputDataReceived += (sender, args) =>
            {
                if (!string.IsNullOrWhiteSpace(args.Data))
                {
                    string line = args.Data.Trim();
                    if (line.StartsWith("[INFO]"))
                    {
                        Log("INFO", line.Substring(6).Trim());
                    }
                    else if (line.StartsWith("[WARN]"))
                    {
                        Log("WARN", line.Substring(6).Trim());
                    }
                    else if (line.StartsWith("[WARNING]"))
                    {
                        Log("WARN", line.Substring(9).Trim());
                    }
                    else if (line.StartsWith("[ERROR]"))
                    {
                        Log("ERROR", line.Substring(7).Trim());
                    }
                    else
                    {
                        Log("INFO", line);
                    }
                }
            };

            nodeProcess.ErrorDataReceived += (sender, args) =>
            {
                if (!string.IsNullOrWhiteSpace(args.Data))
                {
                    string line = args.Data.Trim();
                    if (line.StartsWith("[ERROR]"))
                    {
                        Log("ERROR", line.Substring(7).Trim());
                    }
                    else if (line.StartsWith("[WARN]"))
                    {
                        Log("WARN", line.Substring(6).Trim());
                    }
                    else
                    {
                        Log("ERROR", line);
                    }
                }
            };

            nodeProcess.Start();
            nodeProcess.BeginOutputReadLine();
            nodeProcess.BeginErrorReadLine();
        }
        catch (Exception ex)
        {
            Log("ERROR", "Failed to start Printer Bridge process: " + ex.Message);
        }
    }

    private void CleanupStaleLockFiles()
    {
        try
        {
            string tempDir = Path.GetTempPath();
            if (Directory.Exists(tempDir))
            {
                foreach (var file in Directory.GetFiles(tempDir, "print-worker-*.lock"))
                {
                    try { File.Delete(file); } catch {}
                }
            }
        }
        catch {}
        try
        {
            string commonDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PrinterBridge");
            if (Directory.Exists(commonDir))
            {
                foreach (var file in Directory.GetFiles(commonDir, "print-worker-*.lock"))
                {
                    try { File.Delete(file); } catch {}
                }
            }
        }
        catch {}
    }

    private void KillProcessTree(int pid)
    {
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo("taskkill.exe", "/F /T /PID " + pid);
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            using (Process p = Process.Start(psi))
            {
                if (p != null) p.WaitForExit(4000);
            }
        }
        catch {}
    }

    private void KillOrphanedPrintDaemons()
    {
        try
        {
            string psCmd = "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*raw-print.ps1*' -and $_.CommandLine -like '*-Daemon*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
            ProcessStartInfo psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -WindowStyle Hidden -Command \"" + psCmd + "\"");
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            using (Process p = Process.Start(psi))
            {
                if (p != null) p.WaitForExit(5000);
            }
        }
        catch {}
    }

    private void StopNodeProcess()
    {
        try
        {
            if (nodeProcess != null)
            {
                if (!nodeProcess.HasExited)
                {
                    KillProcessTree(nodeProcess.Id);
                    try { if (!nodeProcess.HasExited) nodeProcess.Kill(); } catch {}
                    try { nodeProcess.WaitForExit(5000); } catch {}
                }
                nodeProcess.Close();
                nodeProcess = null;
            }
            KillDuplicateProcesses();
            KillOrphanedPrintDaemons();
            CleanupStaleLockFiles();
        }
        catch (Exception ex)
        {
            Log("ERROR", "Error stopping Node process: " + ex.Message);
        }
    }

    private void KillDuplicateProcesses()
    {
        try
        {
            string currentFolder = AppDomain.CurrentDomain.BaseDirectory.ToLower().TrimEnd('\\');
            foreach (var proc in Process.GetProcessesByName("node"))
            {
                try
                {
                    string procPath = proc.MainModule.FileName.ToLower();
                    if (procPath.StartsWith(currentFolder))
                    {
                        KillProcessTree(proc.Id);
                        try { if (!proc.HasExited) proc.Kill(); } catch {}
                        try { proc.WaitForExit(3000); } catch {}
                    }
                }
                catch {}
            }
            KillOrphanedPrintDaemons();
        }
        catch {}
    }

    private void WatchdogCheck(object sender, System.Timers.ElapsedEventArgs e)
    {
        if (inWatchdogCheck) return;
        inWatchdogCheck = true;
        try
        {
            if (nodeProcess == null || nodeProcess.HasExited)
            {
                Log("ERROR", "Printer Bridge Crash Detected");
                Log("INFO", "Automatic Restart");
                StartNodeProcess();
                Log("INFO", "Recovery Successful");
                inWatchdogCheck = false;
                return;
            }

            string heartbeatPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "heartbeat.json");
            if (File.Exists(heartbeatPath))
            {
                try
                {
                    string text = File.ReadAllText(heartbeatPath);
                    long timestamp = GetJsonLongField(text, "timestamp");
                    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    long elapsed = now - timestamp;
                    
                    if (elapsed > 60000)
                    {
                        Log("ERROR", "Health Check Failed");
                        Log("ERROR", "Printer Bridge Unresponsive");
                        Log("INFO", "Automatic Restart");
                        
                        try { KillProcessTree(nodeProcess.Id); } catch {}
                        try { if (!nodeProcess.HasExited) nodeProcess.Kill(); } catch {}
                        
                        StartNodeProcess();
                        Log("INFO", "Recovery Successful");
                        inWatchdogCheck = false;
                        return;
                    }
                }
                catch {}
            }
        }
        catch (Exception ex)
        {
            Log("ERROR", "Watchdog error: " + ex.Message);
        }
        finally
        {
            inWatchdogCheck = false;
        }
    }

    private static long GetJsonLongField(string json, string field)
    {
        int idx = json.IndexOf("\"" + field + "\"");
        if (idx == -1) return 0;
        int colon = json.IndexOf(":", idx);
        if (colon == -1) return 0;
        int comma = json.IndexOf(",", colon);
        if (comma == -1) comma = json.IndexOf("}", colon);
        if (comma == -1) return 0;
        string val = json.Substring(colon + 1, comma - colon - 1).Replace("\"", "").Trim();
        long res;
        if (long.TryParse(val, out res)) return res;
        return 0;
    }

    private static void LoadToken()
    {
        try
        {
            string configPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "print-worker-config.json");
            if (File.Exists(configPath))
            {
                string content = File.ReadAllText(configPath);
                int index = content.IndexOf("\"printer_token\"");
                if (index != -1)
                {
                    int colonIndex = content.IndexOf(":", index);
                    if (colonIndex != -1)
                    {
                        int startQuote = content.IndexOf("\"", colonIndex);
                        if (startQuote != -1)
                        {
                            int endQuote = content.IndexOf("\"", startQuote + 1);
                            if (endQuote != -1)
                            {
                                configToken = content.Substring(startQuote + 1, endQuote - startQuote - 1);
                            }
                        }
                    }
                }
            }
        }
        catch {}
    }

    private static string SanitizeLog(string message)
    {
        if (string.IsNullOrEmpty(message)) return string.Empty;
        try
        {
            if (!string.IsNullOrEmpty(configToken))
            {
                message = message.Replace(configToken, "[REDACTED_TOKEN]");
            }
            // Strip ANSI escape codes and any non-printable / non-ASCII garbage characters
            message = Regex.Replace(message, @"\x1B\[[0-9;]*[A-Za-z]", string.Empty);
            message = Regex.Replace(message, @"[^\x20-\x7E]", string.Empty);
            message = Regex.Replace(message, @" {2,}", " ").Trim();
        }
        catch {}
        return message;
    }

    public static void Log(string level, string message)
    {
        try
        {
            string sanitized = SanitizeLog(message);
            if (string.IsNullOrEmpty(sanitized)) return;

            string logsDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs");
            if (!Directory.Exists(logsDir))
            {
                Directory.CreateDirectory(logsDir);
            }
            string logPath = Path.Combine(logsDir, "bridge.log");
            string timestamp = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            
            lock (LogLock)
            {
                File.AppendAllText(logPath, string.Format("[{0}] [{1}] {2}\r\n", timestamp, level.ToUpper(), sanitized), new UTF8Encoding(false));
            }
        }
        catch {}
    }
}
