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

There are two ways to hold the app in a pane of the Studio window (-Mode):

  embed  The app's real window is made a child of the Studio window and placed on the pane. Windows
         then moves, clips and minimises it with Studio, and it has no taskbar button of its own. The
         app keeps its own window style, so a click still activates it and the keyboard follows. While
         the pane is hidden the window is moved out of view inside Studio. The app's own Minimise or
         Maximise button takes it out. A child window is destroyed with its parent, so the page sends
         "embed off" before it unloads and the app is taken out first. When Windows refuses to embed,
         the app is docked instead. An app that will not get as small as the pane keeps its minimum
         size and is cut to the pane; the helper says which of its edges cannot be seen (cut-off).
  dock   The app's real window stays a separate window that is kept exactly over the pane: lined up
         with it, just above Studio, minimised while Studio is minimised or the view is hidden. The
         app keeps its own taskbar button.

Either way it is the app itself (a web page cannot hold another program's window, so nothing is copied
into the page), with its own sign-in and settings, and it is put back in its own place when the session
ends.

The helper changes only the chosen app's main window (position, size, minimise, restore and, when
embedding, its parent window and a clip region) and the Studio window's place in the stacking order
(never its size or position). It reads no window content and sends no keystrokes or clicks.

  -Action detect   one JSON line: {"event":"detected","apps":[{"id","installed","running","version","title"}]}
  -Action open     start the app in its own window, or bring its open window back
  -Action dock     hold the app (-Mode embed or dock; dock when not given), then read commands from
                   stdin, one per line:
                     geom <x> <y> <width> <height> <viewportWidth> <viewportHeight> <devicePixelRatio>
                       (the pane in CSS pixels, relative to the page viewport)
                     hide | show | release
                     embed off | embed on   (embed mode: take the app out of the Studio window, or put
                                             it back in)
                   The end of stdin means release. Progress is written as JSON lines on stdout:
                   launching, waiting-studio, studio-found, docked, hidden, embedded, detached,
                   embed-failed, cut-off (with edges: "bottom", "right", "bottom right", or "" once
                   it fits), ended (with a reason), error (with a message).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('detect', 'open', 'dock')]
  [string]$Action,

  [ValidateSet('claude', 'antigravity', 'chrome')]
  [string]$App,

  [ValidatePattern('^[0-9a-f]{8,64}$')]
  [string]$Marker,

  [ValidateSet('embed', 'dock')]
  [string]$Mode = 'dock'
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
    [DllImport("user32.dll")] private static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] private static extern int SetWindowRgn(IntPtr h, IntPtr region, bool redraw);
    [DllImport("user32.dll")] private static extern int GetWindowRgnBox(IntPtr h, out RECT box);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr o);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT value, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageNameW(IntPtr h, int flags, StringBuilder name, ref int size);

    private const uint GW_HWNDPREV = 3;
    private const uint GW_OWNER = 4;
    private const uint GW_CHILD = 5;
    private const uint GA_PARENT = 1;
    private static readonly IntPtr HWND_TOP = IntPtr.Zero;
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
        RECT r = PaneInClient(studio, g);
        POINT o = new POINT();
        ClientToScreen(studio, ref o);
        r.Left += o.X; r.Right += o.X;
        r.Top += o.Y; r.Bottom += o.Y;
        return r;
    }

    /** The pane in the Studio window's own client coordinates, which is where a child window is placed. */
    private static RECT PaneInClient(IntPtr studio, Geom g)
    {
        RECT c;
        GetClientRect(studio, out c);
        int cw = c.Right - c.Left, ch = c.Bottom - c.Top;
        int vw = (int)Math.Round(g.VW * g.Dpr), vh = (int)Math.Round(g.VH * g.Dpr);
        int side = Math.Max(0, (cw - vw) / 2);
        int left = side, top = Math.Max(0, ch - vh - side);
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

    private static void Apply(string cmd, ref Geom geom, ref bool hidden, ref bool embedAllowed)
    {
        if (cmd == "hide") hidden = true;
        else if (cmd == "show") hidden = false;
        else if (cmd == "embed on") embedAllowed = true;
        else if (cmd == "embed off") embedAllowed = false;
        else if (cmd.StartsWith("geom ", StringComparison.Ordinal))
        {
            Geom g = ParseGeom(cmd);
            if (g != null) geom = g;
        }
    }

    /* ----------------------------------------------------------------- embed */

    /**
     * Make the app's window a child of the Studio window. Windows then moves, clips and minimises it
     * with Studio, and it has no taskbar button of its own. The app keeps its own window style on
     * purpose: with the child style (WS_CHILD) Windows no longer activates it on a click, and keys typed
     * after clicking the app went to Studio instead (measured 2026-12-11). True when Windows did it.
     */
    private static bool TryEmbed(IntPtr app, IntPtr studio)
    {
        SetParent(app, studio);
        bool ok = GetAncestor(app, GA_PARENT) == studio;
        Trace("embed ok=" + ok, app);
        return ok;
    }

    /**
     * Give an embedded app a window of its own again, at the same place on screen and just above the
     * Studio window (never above another program's window), without the keyboard focus changing.
     */
    private static void TakeOut(IntPtr app, IntPtr studio)
    {
        RECT w;
        GetWindowRect(app, out w);
        SetWindowRgn(app, IntPtr.Zero, true);
        SetParent(app, IntPtr.Zero);
        IntPtr above = IsWindow(studio) ? GetWindow(studio, GW_HWNDPREV) : app;
        uint flags = SWP_NOSIZE | SWP_NOACTIVATE | (above == app ? SWP_NOZORDER : 0);
        SetWindowPos(app, above, w.Left, w.Top, 0, 0, flags);
        Trace("taken out", app);
    }

    /** Take an embedded app out and leave it minimised or maximised, which is what its own button asked for. */
    private static void PopOut(IntPtr app, IntPtr studio, WINDOWPLACEMENT original, int showCmd)
    {
        TakeOut(app, studio);
        if (original.length == 0) { ShowWindow(app, showCmd); return; }
        original.showCmd = showCmd;
        original.flags = 0;
        SetWindowPlacement(app, ref original);
    }

    /** Move an embedded app out of view inside the Studio window (a child window is clipped to its parent). */
    private static void Park(IntPtr app)
    {
        SetWindowPos(app, IntPtr.Zero, -32000, 0, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        Trace("parked", app);
    }

    /**
     * Move a top-level window one pixel and back. A Chromium app that is covered by other windows stops
     * drawing, and only works out again what can be seen when some top-level window moves.
     */
    private static void Nudge(IntPtr app)
    {
        RECT w;
        if (!GetWindowRect(app, out w)) return;
        SetWindowPos(app, IntPtr.Zero, w.Left + 1, w.Top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        SetWindowPos(app, IntPtr.Zero, w.Left, w.Top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }

    /** A window border worth cutting away: a few pixels, never a title bar or a broken measurement. */
    private static int Border(int v)
    {
        return v > 0 && v <= 40 ? v : 0;
    }

    /**
     * Put an embedded app on `pane` (in the Studio window's client coordinates) so that what the app
     * draws covers the pane exactly. Chrome keeps a border of its own at the sides and bottom for
     * resizing; on a child window that border is painted as a dark band. The window is therefore made
     * larger than the pane by those borders and a window region cuts them away again. A window without
     * such a border (a frameless Electron app) simply gets the pane's rectangle. The top edge is never
     * cut, so a title bar stays. `clipped` says whether a region of ours is in use, so the caller can
     * put it back when the app drops it. `cutOff` names the app's edges that stay outside the pane
     * because the app will not get that small: "bottom", "right", "bottom right" or "".
     */
    private static void PlaceInside(IntPtr app, IntPtr studio, RECT pane, ref bool clipped, out string cutOff)
    {
        cutOff = "";
        RECT w, c;
        if (!GetWindowRect(app, out w) || !GetClientRect(app, out c)) return;
        POINT co = new POINT();
        ClientToScreen(app, ref co);
        int il = Border(co.X - w.Left), ir = Border(w.Right - (co.X + c.Right)), ib = Border(w.Bottom - (co.Y + c.Bottom));
        int pw = pane.Right - pane.Left, ph = pane.Bottom - pane.Top;
        int x = pane.Left - il, y = pane.Top, cx = pw + il + ir, cy = ph + ib;
        POINT at = new POINT();
        at.X = w.Left;
        at.Y = w.Top;
        ScreenToClient(studio, ref at);
        if (at.X != x || at.Y != y || w.Right - w.Left != cx || w.Bottom - w.Top != cy)
        {
            bool ok = SetWindowPos(app, HWND_TOP, x, y, cx, cy, SWP_NOACTIVATE);
            Trace("placed inside ok=" + ok + " want=" + x + "," + y + " " + cx + "x" + cy, app);
            GetClientRect(app, out c);
        }
        // An app with a minimum size keeps it when the pane is smaller (measured: Claude stays at least
        // 400 pixels high). The region below then cuts it to the pane, and the caller says which edges
        // cannot be seen, so the page can explain why part of the app is missing.
        bool wider = c.Right - c.Left > pw + 2, taller = c.Bottom - c.Top > ph + 2;
        cutOff = taller && wider ? "bottom right" : taller ? "bottom" : wider ? "right" : "";
        if (il == 0 && ir == 0 && ib == 0 && cutOff.Length == 0)
        {
            // Nothing to cut away (any more). A region of ours goes; a frameless app's own region is not ours.
            if (clipped) { SetWindowRgn(app, IntPtr.Zero, true); clipped = false; }
            return;
        }
        clipped = true;
        RECT box;
        if (GetWindowRgnBox(app, out box) != 0 && box.Left == il && box.Top == 0 && box.Right == il + pw && box.Bottom == ph) return;
        IntPtr region = CreateRectRgn(il, 0, il + pw, ph);
        // Windows owns the region once it is set; it is only ours to delete when that failed.
        if (SetWindowRgn(app, region, true) == 0) { DeleteObject(region); clipped = false; }
    }

    /* ------------------------------------------------------------------ dock */

    public static int Run(IntPtr app, string folder, string marker)
    {
        return Run(app, folder, marker, null, true, false);
    }

    /**
     * Hold `app` in the pane of the Studio window titled with `marker`, until told to stop. Returns the
     * exit code. `followNewWindow`: when the held window goes away, take the app's next main window
     * (apps that swap windows while restoring); without it, the session ends with "app-closed".
     * `embedMode`: make the app's window part of the Studio window (see TryEmbed); otherwise, and when
     * Windows refuses, keep it a separate window lined up over the pane.
     */
    public static int Run(IntPtr app, string folder, string marker, string[] skipTitles, bool followNewWindow, bool embedMode)
    {
        UsePerMonitorDpi();
        Thread reader = new Thread(ReadLoop);
        reader.IsBackground = true;
        reader.Start();

        string needle = "vs-dock:" + marker;
        Geom geom = null;
        bool hiddenByPage = false;
        // The page turns this off before it unloads, because a child window is destroyed with its parent.
        bool embedAllowed = true;
        string cmd;

        Emit("waiting-studio", null, null);
        IntPtr studio = IntPtr.Zero;
        DateTime giveUp = DateTime.UtcNow.AddSeconds(30);
        while (true)
        {
            while (Inbox.TryDequeue(out cmd))
            {
                if (cmd == "release" || cmd == "eof") { Emit("ended", "reason", cmd == "eof" ? "server" : "released"); return 0; }
                Apply(cmd, ref geom, ref hiddenByPage, ref embedAllowed);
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
        bool embedded = false, embedFailed = false, parked = false, clipped = false, woken = false;
        // The edges of an embedded app that do not fit in the pane, as last told to the page ("" = none).
        string cutOff = "";
        DateTime wokenAt = DateTime.MinValue;
        RECT lastAsk = new RECT();
        DateTime lastAskAt = DateTime.MinValue;
        DateTime goneSince = DateTime.MinValue;

        while (true)
        {
            while (Inbox.TryDequeue(out cmd))
            {
                if (cmd == "release" || cmd == "eof")
                {
                    if (embedded) TakeOut(app, studio);
                    if (moved) PutBack(app, original);
                    Emit("ended", "reason", cmd == "eof" ? "server" : "released");
                    return 0;
                }
                Apply(cmd, ref geom, ref hiddenByPage, ref embedAllowed);
            }

            if (!IsWindow(studio))
            {
                // An embedded app went with the Studio window: Windows destroys a child with its parent.
                if (moved && IsWindow(app)) PutBack(app, original);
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
                    if (again != app)
                    {
                        Trace("window replaced, old hwnd=" + app.ToInt64() + "; new", again);
                        // A hidden window that is still inside Studio's must not be left there.
                        if (embedded && IsWindow(app)) TakeOut(app, studio);
                        original = Placement(again);
                        moved = false;
                    }
                    app = again;
                    // The server forgets cut-off edges on "detached"; they are measured again once it is back inside.
                    if (embedded && GetAncestor(app, GA_PARENT) != studio) { embedded = false; cutOff = ""; Emit("detached", null, null); }
                    docked = false;
                    minimizedByUs = false;
                    parked = false;
                    woken = false;
                    lastAskAt = DateTime.MinValue;
                    goneSince = DateTime.MinValue;
                    continue;
                }
                if ((DateTime.UtcNow - goneSince).TotalMilliseconds > 3000) { Emit("ended", "reason", "app-closed"); return 0; }
                Thread.Sleep(100);
                continue;
            }
            goneSince = DateTime.MinValue;

            bool wantEmbed = embedMode && embedAllowed && !embedFailed;

            if (embedded)
            {
                if (!wantEmbed)
                {
                    // The page is about to unload: the app must not be inside the Studio window when that
                    // window goes away. From here on it is held as a separate window, like a docked app.
                    TakeOut(app, studio);
                    embedded = false; parked = false; clipped = false; docked = false; minimizedByUs = false; woken = false;
                    cutOff = "";
                    lastAskAt = DateTime.MinValue;
                    Emit("detached", null, null);
                    continue;
                }
                // Its own Minimise or Maximise button: the user wants it out of the pane.
                if (IsIconic(app)) { Trace("minimised by the user", app); PopOut(app, studio, original, SW_SHOWMINNOACTIVE); Emit("ended", "reason", "minimized"); return 0; }
                if (IsZoomed(app)) { Trace("maximised", app); PopOut(app, studio, original, SW_SHOWMAXIMIZED); Emit("ended", "reason", "maximized"); return 0; }

                if (hiddenByPage || geom == null)
                {
                    // The view is hidden, or a Studio dialog is over the pane: out of view, still inside.
                    if (!parked) { Park(app); parked = true; docked = false; Emit("hidden", null, null); }
                }
                else if (!IsIconic(studio) && !InMoveSize(app))
                {
                    RECT pane = PaneInClient(studio, geom);
                    RECT box;
                    bool lostClip = clipped && GetWindowRgnBox(app, out box) == 0;
                    // Follow the pane at once; look again now and then, which also puts back an app that
                    // was dragged inside the Studio window and does not nag one that will not shrink.
                    if (parked || lostClip || !Same(pane, lastAsk) || (DateTime.UtcNow - lastAskAt).TotalMilliseconds > 750)
                    {
                        string cut;
                        PlaceInside(app, studio, pane, ref clipped, out cut);
                        lastAsk = pane;
                        lastAskAt = DateTime.UtcNow;
                        if (cut != cutOff) { cutOff = cut; Emit("cut-off", "edges", cutOff); }
                    }
                    parked = false;
                    if (!docked) { docked = true; Emit("docked", null, null); }
                }
                // Studio's browser puts its own input layer in front of the app each time the page is laid
                // out again, and clicks on the app then land on the page (measured). Keep the app in front.
                if (!parked && GetWindow(studio, GW_CHILD) != app) SetWindowPos(app, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                Thread.Sleep(15);
                continue;
            }

            if (wantEmbed)
            {
                // Embedding needs neither the pane's place nor a visible page: the app goes inside first,
                // out of view while the pane is hidden, and is placed when the page says where. So the app
                // is never minimised to get it out of the way, and a page that is hidden only because
                // the starting app covers the whole Studio window becomes visible again.
                if (IsIconic(studio)) { Thread.Sleep(150); continue; }
                if (IsIconic(app) || IsZoomed(app)) { ShowWindow(app, SW_SHOWNOACTIVATE); minimizedByUs = false; Thread.Sleep(150); continue; }
                if (InMoveSize(app)) { Thread.Sleep(50); continue; }
                if (!woken)
                {
                    // A Chromium app that is covered by other windows stops drawing. Embedded like that it
                    // stays blank until some top-level window moves (measured: blank for 35 s, drawing again
                    // after a one-pixel move; hiding and showing it did not help). So it is first brought
                    // into view, just above Studio and without the keyboard focus changing, and moved: onto
                    // the pane when the page has said where that is, else one pixel and back.
                    if (!IsAbove(app, studio)) SetWindowPos(app, GetWindow(studio, GW_HWNDPREV), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                    // Windows did not let the app up: put Studio just below it instead, as docking does.
                    if (!IsAbove(app, studio)) SetWindowPos(studio, app, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                    bool placed = geom != null && !hiddenByPage && PlaceOver(app, PaneOnScreen(studio, geom));
                    if (placed) moved = true; else Nudge(app);
                    Trace("brought into view; app above now=" + IsAbove(app, studio) + " placed=" + placed, app);
                    woken = true;
                    wokenAt = DateTime.UtcNow;
                    continue;
                }
                // Give the app a moment to notice before its window stops being a top-level window.
                if ((DateTime.UtcNow - wokenAt).TotalMilliseconds < 300) { Thread.Sleep(30); continue; }
                if (TryEmbed(app, studio))
                {
                    embedded = true; moved = true; parked = false; docked = false; clipped = false;
                    lastAskAt = DateTime.MinValue;
                    Emit("embedded", null, null);
                }
                else
                {
                    embedFailed = true;
                    Emit("embed-failed", null, null);
                }
                continue;
            }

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

            RECT paneOnScreen = PaneOnScreen(studio, geom);
            // Follow Studio at once; re-check an unchanged target only now and then, so an app that
            // will not shrink to the pane (a minimum window size) is not asked again on every tick.
            if (!Same(paneOnScreen, lastAsk) || (DateTime.UtcNow - lastAskAt).TotalMilliseconds > 750)
            {
                if (PlaceOver(app, paneOnScreen)) moved = true;
                lastAsk = paneOnScreen;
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
  exit ([VsDesktopDock]::Run($h, $info.Folder, $Marker, $info.SkipTitles, $info.FollowNewWindow, ($Mode -eq 'embed')))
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
