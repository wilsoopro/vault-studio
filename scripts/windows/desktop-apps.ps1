<#
.SYNOPSIS
Vault Studio "Desktop apps" helper (Windows only): find, open and dock Claude desktop, the Antigravity IDE
or Google Chrome.

.DESCRIPTION
Studio's server (server/desktop-apps.ts) runs this script; there is no need to run it by hand. It is
started without a shell, by the absolute Windows PowerShell path, with fixed arguments: an action, one
of the app ids below and, to dock, a random marker made by the server.

Chrome has many windows: the largest one is docked. A window whose title names Vault Studio (Studio's
own window, which may itself be Chrome, or a Studio tab) is never picked. When the docked Chrome
window closes, docking ends; another Chrome window is never taken over in its place.

Docked means the app's real window is kept exactly over a pane of the Studio window: lined up with the
pane, just above Studio, minimised while Studio is minimised or the view is hidden, and put back in its
own place when docking ends. It is not embedded (a web page cannot hold another program's window), so
the app keeps its own taskbar button, sign-in and settings.

The helper changes only the chosen app's main window (position, size, minimise, restore) and the
Studio window's place in the stacking order (never its size or position). It reads no window content
and sends no keystrokes or clicks.

  -Action detect   one JSON line: {"event":"detected","apps":[{"id","installed","running","version","title"}]}
  -Action open     start the app in its own window, or bring its open window back
  -Action dock     dock the app, then read commands from stdin, one per line:
                     geom <x> <y> <width> <height> <viewportWidth> <viewportHeight> <devicePixelRatio>
                       (the pane in CSS pixels, relative to the page viewport)
                     hide | show | release
                   The end of stdin means release. Progress is written as JSON lines on stdout.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('detect', 'open', 'dock')]
  [string]$Action,

  [ValidateSet('claude', 'antigravity', 'chrome')]
  [string]$App,

  [ValidatePattern('^[0-9a-f]{8,64}$')]
  [string]$Marker
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The Start menu names each app is listed under, current name first.
#   SkipTitles       windows whose title contains one of these are never the app's window
#   FollowNewWindow  when the docked window goes away, dock the app's next main window (an app that
#                    swaps its window while it restores); off for Chrome, whose other windows are the
#                    user's own and must not be taken over
$KnownApps = [ordered]@{
  claude      = @{ Label = 'Claude'; Names = @('Claude'); SkipTitles = @(); FollowNewWindow = $true }
  antigravity = @{ Label = 'Antigravity'; Names = @('Antigravity IDE', 'Antigravity'); SkipTitles = @(); FollowNewWindow = $true }
  chrome      = @{ Label = 'Chrome'; Names = @('Google Chrome'); SkipTitles = @('Vault Studio', 'vs-dock:'); FollowNewWindow = $false }
}

function Write-Event([hashtable]$Data) {
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $Data -Compress -Depth 5))
  [Console]::Out.Flush()
}

$script:StartApps = $null
function Get-StartAppList {
  if ($null -eq $script:StartApps) { $script:StartApps = @(Get-StartApps) }
  return $script:StartApps
}

function Find-Shortcut([string]$Name) {
  foreach ($dir in @([Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu'))) {
    if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
    $hit = Get-ChildItem -LiteralPath $dir -Recurse -File -Filter ($Name + '.lnk') -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  return $null
}

# Where an app is installed for this Windows user, from its Start menu entry; $null when it is not.
function Find-App([string]$Id) {
  $spec = $KnownApps[$Id]
  foreach ($name in $spec.Names) {
    $entry = Get-StartAppList | Where-Object { $_.Name -eq $name } | Select-Object -First 1
    if (-not $entry) { continue }
    $folder = $null; $exe = $null; $version = $null
    if ($entry.AppID -match '^([A-Za-z0-9.\-]+_[a-z0-9]{13})!(.+)$') {
      # A packaged (MSIX) app: <PackageFamilyName>!<ApplicationId>.
      $family = $Matches[1]
      $appKey = $Matches[2]
      $pkgName = $family.Substring(0, $family.LastIndexOf('_'))
      $pkg = Get-AppxPackage -Name $pkgName -ErrorAction SilentlyContinue | Where-Object { $_.PackageFamilyName -eq $family } | Select-Object -First 1
      if ($pkg) {
        $folder = $pkg.InstallLocation
        $version = [string]$pkg.Version
        $manifest = Get-AppxPackageManifest -Package $pkg.PackageFullName
        $node = @($manifest.Package.Applications.Application) | Where-Object { $_.Id -eq $appKey } | Select-Object -First 1
        if ($node -and $node.Executable) { $exe = Join-Path $folder $node.Executable }
      }
    }
    else {
      $lnk = Find-Shortcut $name
      if ($lnk) {
        $target = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath
        if ($target -and (Test-Path -LiteralPath $target)) {
          $exe = $target
          $folder = Split-Path -Parent $target
          $version = (Get-Item -LiteralPath $target).VersionInfo.ProductVersion
        }
      }
    }
    if ($folder -and (Test-Path -LiteralPath $folder)) {
      return [pscustomobject]@{ Id = $Id; Label = $spec.Label; Name = $name; AppId = $entry.AppID; Folder = ($folder.TrimEnd('\') + '\'); Exe = $exe; Version = $version; SkipTitles = [string[]]@($spec.SkipTitles); FollowNewWindow = [bool]$spec.FollowNewWindow }
    }
  }
  return $null
}

# True when one of the app's processes has a window open.
function Test-AppWindow($Info) {
  if (-not $Info.Exe) { return $false }
  $procName = [IO.Path]::GetFileNameWithoutExtension($Info.Exe)
  foreach ($p in @(Get-Process -Name $procName -ErrorAction SilentlyContinue)) {
    if ($p.MainWindowHandle -eq [IntPtr]::Zero) { continue }
    $path = $null
    try { $path = $p.Path } catch { $path = $null }
    if ($path -and $path.StartsWith($Info.Folder, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

# Start the app the way the Start menu does (it then runs on its own, not as a child of this script).
function Start-App($Info) {
  $explorer = Join-Path $env:SystemRoot 'explorer.exe'
  Start-Process -FilePath $explorer -ArgumentList ('"shell:AppsFolder\' + $Info.AppId + '"')
}

$NativeSource = @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class VsDesktopDock
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT
    {
        public int length; public int flags; public int showCmd;
        public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct GUITHREADINFO
    {
        public int cbSize; public int flags;
        public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret;
        public RECT rcCaret;
    }

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr h, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern int GetWindowTextLengthW(IntPtr h);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] private static extern int GetWindowLongW(IntPtr h, int index);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] private static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint threadId, ref GUITHREADINFO info);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT value, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageNameW(IntPtr h, int flags, StringBuilder name, ref int size);

    private const uint GW_HWNDPREV = 3;
    private const uint GW_OWNER = 4;
    private const int GWL_STYLE = -16;
    private const int GWL_EXSTYLE = -20;
    private const int WS_MINIMIZEBOX = 0x00020000;
    private const int WS_EX_TOOLWINDOW = 0x80;
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    private const int DWMWA_CLOAKED = 14;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_NOOWNERZORDER = 0x0200;
    private const int SW_SHOWMAXIMIZED = 3;
    private const int SW_SHOWNOACTIVATE = 4;
    private const int SW_SHOWMINNOACTIVE = 7;
    private const int SW_RESTORE = 9;
    private const int GUI_INMOVESIZE = 0x0002;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    private static readonly object OutLock = new object();
    private static readonly ConcurrentQueue<string> Inbox = new ConcurrentQueue<string>();

    private sealed class Geom { public double X, Y, W, H, VW, VH, Dpr; }

    /* ---------------------------------------------------------------- output */

    private static string Json(string s)
    {
        StringBuilder sb = new StringBuilder("\"");
        foreach (char c in s ?? "")
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }

    private static void Emit(string evt, string key, string value)
    {
        string line = "{\"event\":" + Json(evt) + (key == null ? "" : "," + Json(key) + ":" + Json(value)) + "}";
        lock (OutLock) { Console.Out.WriteLine(line); Console.Out.Flush(); }
    }

    /** Diagnostics for a hand-run test (VS_DOCK_TRACE=1); Studio's scrubbed environment never sets it. */
    private static readonly bool Tracing = Environment.GetEnvironmentVariable("VS_DOCK_TRACE") == "1";

    private static void Trace(string what, IntPtr h)
    {
        if (!Tracing) return;
        RECT r;
        GetWindowRect(h, out r);
        Emit("trace", "detail", what + " hwnd=" + h.ToInt64() + " rect=" + r.Left + "," + r.Top + " " + (r.Right - r.Left) + "x" + (r.Bottom - r.Top) + " iconic=" + IsIconic(h) + " visible=" + IsWindowVisible(h));
    }

    /* --------------------------------------------------------------- windows */

    /** Physical pixels everywhere, whatever the display scaling, so Studio and the app share one coordinate space. */
    public static void UsePerMonitorDpi()
    {
        try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    }

    private static string ProcessPath(uint pid)
    {
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            StringBuilder sb = new StringBuilder(1024);
            int size = sb.Capacity;
            return QueryFullProcessImageNameW(h, 0, sb, ref size) ? sb.ToString(0, size) : null;
        }
        finally { CloseHandle(h); }
    }

    private static bool IsCloaked(IntPtr h)
    {
        int v;
        return DwmGetWindowAttribute(h, DWMWA_CLOAKED, out v, 4) == 0 && v != 0;
    }

    private static WINDOWPLACEMENT Placement(IntPtr h)
    {
        WINDOWPLACEMENT p = new WINDOWPLACEMENT();
        p.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
        GetWindowPlacement(h, ref p);
        return p;
    }

    public static IntPtr FindAppWindow(string folder)
    {
        return FindAppWindow(folder, null);
    }

    /** True when the window's title contains one of `needles` (any case). */
    private static bool TitleHas(IntPtr h, string[] needles)
    {
        if (needles == null || needles.Length == 0) return false;
        int n = GetWindowTextLengthW(h);
        if (n <= 0 || n > 4096) return false;
        StringBuilder sb = new StringBuilder(n + 1);
        GetWindowTextW(h, sb, sb.Capacity);
        string title = sb.ToString();
        foreach (string needle in needles)
        {
            if (!string.IsNullOrEmpty(needle) && title.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
        return false;
    }

    /**
     * The app's main window: a visible, unowned, titled window of a process inside `folder` that can be
     * minimised and is at least 300 x 200 (so not a splash screen, popup or notification); the largest one.
     * A window whose title contains one of `skipTitles` is never chosen (for Chrome: Studio's own window).
     */
    public static IntPtr FindAppWindow(string folder, string[] skipTitles)
    {
        UsePerMonitorDpi();
        IntPtr best = IntPtr.Zero;
        long bestArea = -1;
        Dictionary<uint, string> paths = new Dictionary<uint, string>();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLongW(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0 || IsCloaked(h)) return true;
            if ((GetWindowLongW(h, GWL_STYLE) & WS_MINIMIZEBOX) == 0) return true;
            if (GetWindowTextLengthW(h) == 0) return true;
            if (TitleHas(h, skipTitles)) return true;
            RECT n = Placement(h).rcNormalPosition;
            if (n.Right - n.Left < 300 || n.Bottom - n.Top < 200) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            string p;
            if (!paths.TryGetValue(pid, out p)) { p = ProcessPath(pid); paths[pid] = p; }
            if (p == null || !p.StartsWith(folder, StringComparison.OrdinalIgnoreCase)) return true;
            long area = (long)(n.Right - n.Left) * (n.Bottom - n.Top);
            if (area > bestArea) { bestArea = area; best = h; }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    /**
     * Wait for a freshly started app's main window to settle: the same window at the same place for
     * 1.5 s. Apps often open at a default size and then restore their saved one; docking before that
     * would be undone a moment later.
     */
    public static IntPtr WaitAppWindow(string folder, int timeoutMs)
    {
        return WaitAppWindow(folder, timeoutMs, null);
    }

    public static IntPtr WaitAppWindow(string folder, int timeoutMs, string[] skipTitles)
    {
        UsePerMonitorDpi();
        DateTime until = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        IntPtr last = IntPtr.Zero;
        RECT lastRect = new RECT();
        DateTime stableSince = DateTime.UtcNow;
        while (DateTime.UtcNow < until)
        {
            IntPtr h = FindAppWindow(folder, skipTitles);
            if (h == IntPtr.Zero) { last = IntPtr.Zero; Thread.Sleep(250); continue; }
            RECT r;
            GetWindowRect(h, out r);
            if (h != last || !Same(r, lastRect)) { last = h; lastRect = r; stableSince = DateTime.UtcNow; }
            else if ((DateTime.UtcNow - stableSince).TotalMilliseconds >= 1500) return h;
            Thread.Sleep(250);
        }
        return last;
    }

    /** The first visible top-level window whose title contains `needle`. */
    public static IntPtr FindTitled(string needle)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            int n = GetWindowTextLengthW(h);
            if (n == 0 || n > 4096) return true;
            StringBuilder sb = new StringBuilder(n + 1);
            GetWindowTextW(h, sb, sb.Capacity);
            if (sb.ToString().IndexOf(needle, StringComparison.Ordinal) >= 0) { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void BringToFront(IntPtr h)
    {
        if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
        SetForegroundWindow(h);
    }

    private static bool InMoveSize(IntPtr h)
    {
        uint pid;
        uint tid = GetWindowThreadProcessId(h, out pid);
        GUITHREADINFO info = new GUITHREADINFO();
        info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        return GetGUIThreadInfo(tid, ref info) && (info.flags & GUI_INMOVESIZE) != 0;
    }

    private static bool IsAbove(IntPtr a, IntPtr b)
    {
        IntPtr h = GetWindow(b, GW_HWNDPREV);
        for (int i = 0; h != IntPtr.Zero && i < 4000; i++)
        {
            if (h == a) return true;
            h = GetWindow(h, GW_HWNDPREV);
        }
        return false;
    }

    private static bool Same(RECT a, RECT b)
    {
        return a.Left == b.Left && a.Top == b.Top && a.Right == b.Right && a.Bottom == b.Bottom;
    }

    /**
     * The pane on screen. The page viewport fills the Studio window's client area below the browser's
     * own title bar and toolbars, so it is anchored to the client area's bottom edge; its size is the
     * CSS viewport times devicePixelRatio.
     */
    private static RECT PaneOnScreen(IntPtr studio, Geom g)
    {
        RECT c;
        GetClientRect(studio, out c);
        POINT o = new POINT();
        ClientToScreen(studio, ref o);
        int cw = c.Right - c.Left, ch = c.Bottom - c.Top;
        int vw = (int)Math.Round(g.VW * g.Dpr), vh = (int)Math.Round(g.VH * g.Dpr);
        int side = Math.Max(0, (cw - vw) / 2);
        int left = o.X + side, top = o.Y + Math.Max(0, ch - vh - side);
        RECT r;
        r.Left = left + (int)Math.Round(g.X * g.Dpr);
        r.Top = top + (int)Math.Round(g.Y * g.Dpr);
        r.Right = r.Left + (int)Math.Round(g.W * g.Dpr);
        r.Bottom = r.Top + (int)Math.Round(g.H * g.Dpr);
        return r;
    }

    /** Move the app so its visible frame (without the invisible resize borders) covers `pane`. True when it was moved. */
    private static bool PlaceOver(IntPtr app, RECT pane)
    {
        RECT w;
        if (!GetWindowRect(app, out w)) return false;
        RECT v;
        if (DwmGetWindowAttribute(app, DWMWA_EXTENDED_FRAME_BOUNDS, out v, Marshal.SizeOf(typeof(RECT))) != 0) v = w;
        int x = pane.Left - (v.Left - w.Left), y = pane.Top - (v.Top - w.Top);
        int r = pane.Right + (w.Right - v.Right), b = pane.Bottom + (w.Bottom - v.Bottom);
        if (Math.Abs(w.Left - x) <= 1 && Math.Abs(w.Top - y) <= 1 && Math.Abs(w.Right - r) <= 1 && Math.Abs(w.Bottom - b) <= 1) return false;
        bool ok = SetWindowPos(app, IntPtr.Zero, x, y, r - x, b - y, SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        Trace("placed ok=" + ok + " want=" + x + "," + y + " " + (r - x) + "x" + (b - y), app);
        return true;
    }

    /** Give the app its own place back (its last normal size and position, or maximised if it was). */
    private static void PutBack(IntPtr app, WINDOWPLACEMENT p)
    {
        // A window the user closed (hidden to the tray) stays closed.
        if (!IsWindow(app) || !IsWindowVisible(app) || p.length == 0) return;
        p.showCmd = p.showCmd == SW_SHOWMAXIMIZED ? SW_SHOWMAXIMIZED : SW_SHOWNOACTIVATE;
        p.flags = 0;
        SetWindowPlacement(app, ref p);
    }

    /* ----------------------------------------------------------------- input */

    private static void ReadLoop()
    {
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                line = line.Trim();
                if (line.Length > 0 && line.Length < 300) Inbox.Enqueue(line);
            }
        }
        catch (Exception) { }
        Inbox.Enqueue("eof");
    }

    private static Geom ParseGeom(string line)
    {
        string[] p = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (p.Length != 8) return null;
        double[] v = new double[7];
        for (int i = 0; i < 7; i++)
        {
            if (!double.TryParse(p[i + 1], NumberStyles.Float, CultureInfo.InvariantCulture, out v[i])) return null;
            if (double.IsNaN(v[i]) || double.IsInfinity(v[i]) || Math.Abs(v[i]) > 100000) return null;
        }
        if (v[2] < 1 || v[3] < 1 || v[4] < 1 || v[5] < 1 || v[6] < 0.25 || v[6] > 8) return null;
        Geom g = new Geom();
        g.X = v[0]; g.Y = v[1]; g.W = v[2]; g.H = v[3]; g.VW = v[4]; g.VH = v[5]; g.Dpr = v[6];
        return g;
    }

    private static void Apply(string cmd, ref Geom geom, ref bool hidden)
    {
        if (cmd == "hide") hidden = true;
        else if (cmd == "show") hidden = false;
        else if (cmd.StartsWith("geom ", StringComparison.Ordinal))
        {
            Geom g = ParseGeom(cmd);
            if (g != null) geom = g;
        }
    }

    /* ------------------------------------------------------------------ dock */

    public static int Run(IntPtr app, string folder, string marker)
    {
        return Run(app, folder, marker, null, true);
    }

    /**
     * Dock `app` over the pane of the Studio window titled with `marker`, until told to stop. Returns the
     * exit code. `followNewWindow`: when the docked window goes away, dock the app's next main window
     * (apps that swap windows while restoring); without it, docking ends with "app-closed".
     */
    public static int Run(IntPtr app, string folder, string marker, string[] skipTitles, bool followNewWindow)
    {
        UsePerMonitorDpi();
        Thread reader = new Thread(ReadLoop);
        reader.IsBackground = true;
        reader.Start();

        string needle = "vs-dock:" + marker;
        Geom geom = null;
        bool hiddenByPage = false;
        string cmd;

        Emit("waiting-studio", null, null);
        IntPtr studio = IntPtr.Zero;
        DateTime giveUp = DateTime.UtcNow.AddSeconds(30);
        while (true)
        {
            while (Inbox.TryDequeue(out cmd))
            {
                if (cmd == "release" || cmd == "eof") { Emit("ended", "reason", cmd == "eof" ? "server" : "released"); return 0; }
                Apply(cmd, ref geom, ref hiddenByPage);
            }
            studio = FindTitled(needle);
            if (studio != IntPtr.Zero) break;
            if (DateTime.UtcNow > giveUp)
            {
                Emit("error", "message", "Could not find this Studio window. Docking works only in a Studio window on the computer that runs Studio.");
                return 3;
            }
            Thread.Sleep(200);
        }
        Emit("studio-found", null, null);
        Trace("app", app);
        Trace("studio", studio);
        if (app == studio)
        {
            // Never dock Studio's own window over itself (Studio itself can run in Chrome).
            Emit("error", "message", "The only window found is this Studio window. Open the app in a window of its own, then try again.");
            return 5;
        }

        WINDOWPLACEMENT original = Placement(app);
        bool moved = false, docked = false, minimizedByUs = false, sawMinimized = false;
        RECT lastAsk = new RECT();
        DateTime lastAskAt = DateTime.MinValue;
        DateTime goneSince = DateTime.MinValue;

        while (true)
        {
            while (Inbox.TryDequeue(out cmd))
            {
                if (cmd == "release" || cmd == "eof")
                {
                    if (moved) PutBack(app, original);
                    Emit("ended", "reason", cmd == "eof" ? "server" : "released");
                    return 0;
                }
                Apply(cmd, ref geom, ref hiddenByPage);
            }

            if (!IsWindow(studio))
            {
                if (moved) PutBack(app, original);
                Emit("ended", "reason", "studio-closed");
                return 0;
            }

            if (!IsWindow(app) || !IsWindowVisible(app))
            {
                // Closed, or hidden for a moment while the app swaps or restores its window: follow a
                // new main window when one appears within 3 s, else the user closed the app.
                if (goneSince == DateTime.MinValue) goneSince = DateTime.UtcNow;
                // Chrome: another of its windows is the user's own, never a replacement for this one.
                IntPtr again = followNewWindow ? FindAppWindow(folder, skipTitles) : IntPtr.Zero;
                if (again == studio) again = IntPtr.Zero;
                if (again != IntPtr.Zero)
                {
                    if (again != app) { Trace("window replaced, old hwnd=" + app.ToInt64() + "; new", again); original = Placement(again); moved = false; }
                    app = again;
                    docked = false;
                    minimizedByUs = false;
                    lastAskAt = DateTime.MinValue;
                    goneSince = DateTime.MinValue;
                    continue;
                }
                if ((DateTime.UtcNow - goneSince).TotalMilliseconds > 3000) { Emit("ended", "reason", "app-closed"); return 0; }
                Thread.Sleep(100);
                continue;
            }
            goneSince = DateTime.MinValue;

            if (IsIconic(studio) || hiddenByPage)
            {
                if (!minimizedByUs)
                {
                    if (!IsIconic(app)) ShowWindow(app, SW_SHOWMINNOACTIVE);
                    minimizedByUs = true;
                    sawMinimized = false;
                    Trace("minimised", app);
                    Emit("hidden", null, null);
                }
                else if (IsIconic(app)) sawMinimized = true;
                else if (sawMinimized)
                {
                    // The user brought the app back themselves while Studio was away: it is theirs now.
                    Emit("ended", "reason", "shown-by-you");
                    return 0;
                }
                Thread.Sleep(150);
                continue;
            }
            if (minimizedByUs)
            {
                if (IsIconic(app)) ShowWindow(app, SW_SHOWNOACTIVATE);
                minimizedByUs = false;
                docked = false;
                lastAskAt = DateTime.MinValue;
            }
            if (geom == null) { Thread.Sleep(50); continue; }

            if (docked)
            {
                // The user took the window: dragged or resized it, maximised or minimised it.
                if (InMoveSize(app)) { Trace("user move/size", app); Emit("ended", "reason", "moved"); return 0; }
                if (IsZoomed(app)) { Trace("maximised", app); Emit("ended", "reason", "maximized"); return 0; }
                if (IsIconic(app)) { Trace("minimised by the user", app); Emit("ended", "reason", "minimized"); return 0; }
            }
            else if (IsZoomed(app) || IsIconic(app))
            {
                ShowWindow(app, SW_SHOWNOACTIVATE);
            }

            RECT pane = PaneOnScreen(studio, geom);
            // Follow Studio at once; re-check an unchanged target only now and then, so an app that
            // will not shrink to the pane (a minimum window size) is not asked again on every tick.
            if (!Same(pane, lastAsk) || (DateTime.UtcNow - lastAskAt).TotalMilliseconds > 750)
            {
                if (PlaceOver(app, pane)) moved = true;
                lastAsk = pane;
                lastAskAt = DateTime.UtcNow;
            }

            // Keep the app directly above Studio. Studio is moved to just below the app, so nothing is ever
            // raised above another program's window and the keyboard focus stays where it is.
            if (!IsAbove(app, studio))
            {
                SetWindowPos(studio, app, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                Trace("studio put just below the app; app above now=" + IsAbove(app, studio), app);
            }

            if (!docked) { docked = true; Emit("docked", null, null); }
            Thread.Sleep(15);
        }
    }
}
'@

function Initialize-Native {
  if (-not ('VsDesktopDock' -as [type])) { Add-Type -TypeDefinition $NativeSource -Language CSharp }
}

function Get-AppOrFail([string]$Id) {
  if (-not $Id) { throw 'No app was named.' }
  $info = Find-App $Id
  if (-not $info) {
    Write-Event @{ event = 'error'; message = ($KnownApps[$Id].Label + ' is not installed for this Windows user.') }
    exit 2
  }
  return $info
}

function Invoke-Detect {
  $apps = New-Object System.Collections.Generic.List[object]
  foreach ($id in $KnownApps.Keys) {
    $info = Find-App $id
    if ($info) { $apps.Add([ordered]@{ id = $id; installed = $true; running = (Test-AppWindow $info); version = $info.Version; title = $info.Name }) }
    else { $apps.Add([ordered]@{ id = $id; installed = $false; running = $false }) }
  }
  Write-Event @{ event = 'detected'; apps = $apps.ToArray() }
}

function Invoke-Open {
  $info = Get-AppOrFail $App
  Initialize-Native
  $h = [VsDesktopDock]::FindAppWindow($info.Folder, $info.SkipTitles)
  if ($h -ne [IntPtr]::Zero) {
    [VsDesktopDock]::BringToFront($h)
    Write-Event @{ event = 'opened'; already = $true }
    return
  }
  Write-Event @{ event = 'launching' }
  Start-App $info
  $h = [VsDesktopDock]::WaitAppWindow($info.Folder, 60000, $info.SkipTitles)
  if ($h -eq [IntPtr]::Zero) {
    Write-Event @{ event = 'error'; message = ($info.Name + ' did not open a window within a minute.') }
    exit 4
  }
  # An app that remembers being minimised can start minimised: show it.
  [VsDesktopDock]::BringToFront($h)
  Write-Event @{ event = 'opened'; already = $false }
}

function Invoke-Dock {
  if (-not $Marker) { throw 'Docking needs a marker.' }
  $info = Get-AppOrFail $App
  Initialize-Native
  $h = [VsDesktopDock]::FindAppWindow($info.Folder, $info.SkipTitles)
  if ($h -eq [IntPtr]::Zero) {
    Write-Event @{ event = 'launching' }
    Start-App $info
    $h = [VsDesktopDock]::WaitAppWindow($info.Folder, 60000, $info.SkipTitles)
    if ($h -eq [IntPtr]::Zero) {
      Write-Event @{ event = 'error'; message = ($info.Name + ' did not open a window within a minute.') }
      exit 4
    }
  }
  exit ([VsDesktopDock]::Run($h, $info.Folder, $Marker, $info.SkipTitles, $info.FollowNewWindow))
}

try {
  switch ($Action) {
    'detect' { Invoke-Detect }
    'open' { Invoke-Open }
    'dock' { Invoke-Dock }
  }
}
catch {
  Write-Event @{ event = 'error'; message = $_.Exception.Message }
  exit 1
}
