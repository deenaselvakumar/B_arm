# MyZen Agent: Windows foreground-window + input-activity helper.
#
# Why this exists: the old detector (active-win 7) calls Win32 through ffi-napi, a native Node module that has to be
# compiled by an npm install script. npm 11 blocks install scripts by default, and Electron needs a rebuild anyway, so
# on a typical Windows 11 laptop the module never loaded and every sample came back "Unknown".
# This script needs no npm module and no compiler on the PC: it talks to user32/kernel32 through Add-Type, which is part
# of Windows PowerShell 5.1 (preinstalled on Windows 10/11). It runs without administrator rights.
#
# Output: one JSON line per interval on stdout:
#   {"t":<ms>,"pid":123,"exe":"chrome.exe","app":"Google Chrome","title":"...","idleMs":1500,
#    "keys":12,"clicks":3,"scroll":2,"moveSecs":4,"hooks":true}
# keys/clicks/scroll/moveSecs are COUNTS since the previous line; scroll = wheel NOTCHES (one notch = 120 wheel units, so a
# free-spinning or high-resolution wheel that reports small steps is added up and not over-counted). The input hooks only increment counters: they never
# read which key was pressed, the mouse position, or any text. The window title is used by the agent on this PC to
# classify the app and is never stored or uploaded.
param(
  [int]$ParentPid = 0,
  [int]$IntervalMs = 1000,
  [switch]$Once
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$src = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class MZ
{
    [StructLayout(LayoutKind.Sequential)]
    struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }

    delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("kernel32.dll")] static extern uint GetTickCount();
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder sb, ref uint size);

    static int keys, clicks, scroll, moveSecs;
    static int wheelRemainder; // only touched by the hook thread
    static long lastMoveSec = -1;
    static bool hooksOk;
    static string hookError = "";
    static HookProc kbProc = KbCb;
    static HookProc msProc = MsCb;
    static readonly Dictionary<string, string> descCache = new Dictionary<string, string>();

    static IntPtr KbCb(int code, IntPtr w, IntPtr l)
    {
        if (code >= 0)
        {
            int m = (int)w;
            if (m == 0x100 || m == 0x104) Interlocked.Increment(ref keys); // WM_KEYDOWN / WM_SYSKEYDOWN: count only, lParam is never read
        }
        return CallNextHookEx(IntPtr.Zero, code, w, l);
    }

    static IntPtr MsCb(int code, IntPtr w, IntPtr l)
    {
        if (code >= 0)
        {
            int m = (int)w;
            if (m == 0x201 || m == 0x204 || m == 0x207 || m == 0x20B) Interlocked.Increment(ref clicks);
            else if (m == 0x20A || m == 0x20E)
            {
                // MSLLHOOKSTRUCT.mouseData (offset 8): the high word is the signed wheel delta. Only its size is used.
                int delta = Math.Abs((short)(Marshal.ReadInt32(l, 8) >> 16));
                wheelRemainder += delta;
                int notches = wheelRemainder / 120;
                wheelRemainder -= notches * 120;
                if (notches > 0) Interlocked.Add(ref scroll, notches);
            }
            else if (m == 0x200)
            {
                long sec = Environment.TickCount / 1000; // distinct seconds with movement, not pixels or coordinates
                if (sec != lastMoveSec) { lastMoveSec = sec; Interlocked.Increment(ref moveSecs); }
            }
        }
        return CallNextHookEx(IntPtr.Zero, code, w, l);
    }

    public static bool StartHooks()
    {
        try
        {
            ManualResetEvent ready = new ManualResetEvent(false);
            Thread t = new Thread(delegate ()
            {
                try
                {
                    IntPtr mod = GetModuleHandle(null);
                    IntPtr kb = SetWindowsHookEx(13, kbProc, mod, 0);
                    IntPtr ms = SetWindowsHookEx(14, msProc, mod, 0);
                    hooksOk = kb != IntPtr.Zero && ms != IntPtr.Zero;
                    if (!hooksOk) hookError = "SetWindowsHookEx failed (" + Marshal.GetLastWin32Error() + ")";
                }
                catch (Exception e) { hookError = e.Message; }
                ready.Set();
                if (!hooksOk) return;
                MSG msg;
                while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
            });
            t.IsBackground = true;
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            ready.WaitOne(3000);
        }
        catch (Exception e) { hookError = e.Message; }
        return hooksOk;
    }

    static string Esc(string s)
    {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c < 0x20) sb.Append("\\u" + ((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static string ImagePath(uint pid)
    {
        IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION: works without admin for the user's own apps
        if (h == IntPtr.Zero) return "";
        try
        {
            StringBuilder sb = new StringBuilder(1024);
            uint size = 1024;
            return QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : "";
        }
        finally { CloseHandle(h); }
    }

    static string Description(string path)
    {
        string d;
        if (descCache.TryGetValue(path, out d)) return d;
        d = "";
        try { d = (FileVersionInfo.GetVersionInfo(path).FileDescription ?? "").Trim(); } catch (Exception) { }
        descCache[path] = d;
        return d;
    }

    // Store apps (Calculator, Settings, ...) are hosted by ApplicationFrameHost.exe: the real app owns a child window.
    static string RealUwpPath(IntPtr hwnd, uint hostPid, string hostPath)
    {
        string found = hostPath;
        EnumChildWindows(hwnd, delegate (IntPtr child, IntPtr lp)
        {
            uint cpid;
            GetWindowThreadProcessId(child, out cpid);
            if (cpid != hostPid)
            {
                string p = ImagePath(cpid);
                if (p.Length > 0) { found = p; return false; }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static string Sample()
    {
        string exe = "", app = "", title = "", err = "";
        uint pid = 0;
        try
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd != IntPtr.Zero)
            {
                StringBuilder t = new StringBuilder(512);
                GetWindowText(hwnd, t, 512);
                title = t.ToString();
                GetWindowThreadProcessId(hwnd, out pid);
                string path = pid == 0 ? "" : ImagePath(pid);
                if (path.Length == 0 && pid != 0)
                {
                    try { exe = Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch (Exception) { }
                }
                else if (path.Length > 0)
                {
                    if (string.Equals(Path.GetFileName(path), "ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase))
                        path = RealUwpPath(hwnd, pid, path);
                    exe = Path.GetFileName(path);
                    app = Description(path);
                }
                if (app.Length == 0 && exe.Length > 0) app = exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? exe.Substring(0, exe.Length - 4) : exe;
            }
        }
        catch (Exception e) { err = e.Message; }

        long idleMs = -1;
        try
        {
            LASTINPUTINFO li = new LASTINPUTINFO();
            li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
            if (GetLastInputInfo(ref li)) idleMs = unchecked((uint)(GetTickCount() - li.dwTime));
        }
        catch (Exception) { }

        int k = Interlocked.Exchange(ref keys, 0);
        int c = Interlocked.Exchange(ref clicks, 0);
        int s = Interlocked.Exchange(ref scroll, 0);
        int m = Interlocked.Exchange(ref moveSecs, 0);
        long now = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        return "{\"t\":" + now + ",\"pid\":" + pid + ",\"exe\":\"" + Esc(exe) + "\",\"app\":\"" + Esc(app) + "\",\"title\":\"" + Esc(title)
            + "\",\"idleMs\":" + idleMs + ",\"keys\":" + k + ",\"clicks\":" + c + ",\"scroll\":" + s + ",\"moveSecs\":" + m
            + ",\"hooks\":" + (hooksOk ? "true" : "false")
            + (err.Length > 0 ? ",\"err\":\"" + Esc(err) + "\"" : "")
            + (!hooksOk && hookError.Length > 0 ? ",\"hookErr\":\"" + Esc(hookError) + "\"" : "") + "}";
    }
}
'@

function Emit([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
function JsonStr([string]$s) { return ($s -replace '\\', '\\' -replace '"', '\"' -replace "[\r\n]+", ' ') }

try {
  Add-Type -TypeDefinition $src -ErrorAction Stop
} catch {
  Emit ('{"error":"Add-Type failed: ' + (JsonStr $_.Exception.Message) + '","mode":"' + $ExecutionContext.SessionState.LanguageMode + '"}')
  exit 2
}

[void][MZ]::StartHooks()

while ($true) {
  try { Emit ([MZ]::Sample()) } catch { Emit ('{"error":"' + (JsonStr $_.Exception.Message) + '"}') }
  if ($Once) { break }
  Start-Sleep -Milliseconds $IntervalMs
  if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
}
