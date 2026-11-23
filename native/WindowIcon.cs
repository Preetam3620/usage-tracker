// Keeps the browser app window's native icons at their actual Windows DPI size.
// Chromium's page favicon is otherwise enlarged for the taskbar in --app mode.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

class WindowIcon {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr instance, string name, uint type, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wparam, IntPtr lparam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    delegate bool EnumProc(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);

    static IntPtr Message(IntPtr window, uint message, int kind, IntPtr value) {
        IntPtr result;
        SendMessageTimeout(window, message, (IntPtr)kind, value, 2, 500, out result);
        return result;
    }
    static int Main(string[] args) {
        if (args.Length != 3) return 1;
        var icons = new Dictionary<int, IntPtr>();
        try {
            var parent = Process.GetProcessById(int.Parse(args[0]));
            string profile = args[1], path = args[2];
            var pids = new HashSet<uint>();
            var windows = new List<IntPtr>();
            string lastStatus = null;
            int tick = 0;
            while (!parent.HasExited) {
                // The browser launcher may hand off to another process. Match only
                // this instance's private profile, never the user's regular browser.
                if (tick++ % 10 == 0) {
                    pids.Clear();
                    using (var query = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='msedge.exe' OR Name='chrome.exe'"))
                    using (var results = query.Get())
                    foreach (ManagementObject item in results) {
                        string cmd = item["CommandLine"] as string;
                        if (cmd != null && (cmd.Contains("--user-data-dir=\"" + profile + "\"") || cmd.Contains("\"--user-data-dir=" + profile + "\"") || cmd.Contains("--user-data-dir=" + profile + " ")))
                            pids.Add((uint)item["ProcessId"]);
                        item.Dispose();
                    }
                }
                windows.Clear();
                EnumWindows((window, unused) => {
                    uint pid; GetWindowThreadProcessId(window, out pid);
                    if (pids.Contains(pid) && IsWindowVisible(window)) windows.Add(window);
                    return true;
                }, IntPtr.Zero);
                foreach (var window in windows) {
                    uint dpi = GetDpiForWindow(window);
                    if (dpi == 0) dpi = 96;
                    for (int kind = 0; kind <= 1; kind++) {
                        int size = GetSystemMetricsForDpi(kind == 0 ? 49 : 11, dpi);
                        IntPtr icon;
                        if (!icons.TryGetValue(size, out icon)) {
                            icon = LoadImage(IntPtr.Zero, path, 1, size, size, 0x10);
                            if (icon == IntPtr.Zero) return 2;
                            icons[size] = icon;
                        }
                        if (Message(window, 0x7f, kind, IntPtr.Zero) != icon)
                            Message(window, 0x80, kind, icon);
                    }
                    int small = GetSystemMetricsForDpi(49, dpi), large = GetSystemMetricsForDpi(11, dpi);
                    if (Message(window, 0x7f, 0, IntPtr.Zero) == icons[small] && Message(window, 0x7f, 1, IntPtr.Zero) == icons[large]) {
                        uint pid; GetWindowThreadProcessId(window, out pid);
                        string status = "{\"browserPid\":" + pid + ",\"window\":" + window.ToInt64() + ",\"dpi\":" + dpi + ",\"small\":" + small + ",\"large\":" + large + ",\"verified\":true}";
                        if (status != lastStatus) { File.WriteAllText(Path.Combine(profile, "icon-status.json"), status); lastStatus = status; }
                    }
                }
                Thread.Sleep(500);
            }
        } catch (ArgumentException) { /* parent exited during startup */ }
        catch (Exception error) {
            try { File.WriteAllText(Path.Combine(args[1], "icon-error.log"), error.ToString()); } catch { }
            return 3;
        }
        finally { foreach (var icon in icons.Values) DestroyIcon(icon); }
        return 0;
    }
}
