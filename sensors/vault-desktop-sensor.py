#!/usr/bin/env python3
"""Vault Studio desktop sensor: the desktop half of the CI Engine recorder.

The browser sensor (the Vault Capture userscript) only sees web pages. This
small script adds the one thing it cannot: which desktop program has focus,
and for how long. That is what lets the CI Engine spot "copying
between a web page and a spreadsheet" style loops.

PRIVACY CONTRACT (enforced here AND again by the server on arrival)
  - Sent per event: a timestamp, the program name of the focused window
    (for example "excel"), "pageview" on focus or "page_hide" with the time
    spent on blur, and a random session id.
  - NEVER read or sent: window titles, file names, keystrokes, the
    clipboard, screenshots, page or document content.
  - The server normally maps the program name to a coarse bucket
    ("spreadsheet", "mail", "other"). If you choose program names, it can
    instead store the name of an unrecognised program.
  - Lock screens, sign-in prompts and password managers are skipped.
  - Events go ONLY to the Vault Studio on this computer (a loopback address
    is enforced below), with this install's own capture secret. That secret
    can only add capture events and read your recording rules (a read-only
    policy: which apps to skip). It cannot read anything else.
  - Your rules from Vault Studio (CI Engine > What gets recorded) are fetched
    every few minutes from the same loopback address, without any proxy.
  - Nothing is recorded while you are away from the keyboard.

Get it from Vault Studio > CI Engine > "Download desktop sensor" (the server
fills in the address and a secret for this copy), then run:

    python vault-desktop-sensor.py            run in this window (Ctrl+C stops)
    python vault-desktop-sensor.py --once     send one test event and exit
    python vault-desktop-sensor.py --autostart on|off
                                              start at sign-in (Windows)

Standard library only. Windows only for now: on other systems it explains
that and exits.
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import random
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Filled in by the server when it serves this file (server/capture/api.ts).
INGEST_URL = "__VS_INGEST_URL__"
CAPTURE_SECRET = "__VS_CAPTURE_SECRET__"

POLL_SECONDS = 1.5          # how often the focused window is checked
IDLE_SECONDS = 120          # no keyboard or mouse for this long = away
POLICY_SECONDS = 300       # how often the recording rules are fetched
SYNC_SECONDS = 30           # how often queued events are sent
SESSION_GAP_SECONDS = 30 * 60
MIN_DWELL_MS = 1500         # a shorter focus is a flick past, not a visit
MAX_DWELL_MS = 30 * 60 * 1000
MAX_QUEUE = 2000
BATCH = 200
TASK_NAME = "VaultStudioDesktopSensor"

# Never recorded, whatever the server would do with them.
DENY_APPS = ("lockapp", "logonui", "consent", "credential", "keepass", "1password", "bitwarden", "lastpass", "dashlane")


def say(msg: str) -> None:
    print(str(msg).encode("ascii", "replace").decode("ascii"), flush=True)


def loopback(url: str) -> bool:
    """True only for http://127.0.0.1:<port>/... or http://localhost:<port>/..."""
    try:
        u = urllib.parse.urlparse(url)
    except ValueError:
        return False
    return u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect: the secret must not leave this computer."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        return None


def local_opener() -> urllib.request.OpenerDirector:
    """No proxy, no redirects: this only ever talks to this computer."""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def policy_url(ingest: str) -> str:
    """The read-only policy address that sits next to the ingest address."""
    if ingest.endswith("/events"):
        return ingest[: -len("/events")] + "/policy"
    return ingest.rstrip("/") + "/policy"


def clean_names(value: object) -> tuple:
    """Lower-case program-name substrings from a policy list; anything odd is ignored."""
    out = []
    if isinstance(value, list):
        for item in value[:200]:
            if isinstance(item, str):
                n = "".join(ch for ch in item.lower() if ch.isalnum() or ch in "._-")[:40]
                if n:
                    out.append(n)
    return tuple(out)


class Policy:
    """The recording rules this sensor honours. Defaults match today's behaviour (everything not built-in denied)."""

    def __init__(self) -> None:
        self.desktop_apps = True
        self.enabled = True
        self.deny_apps: tuple = ()

    def apply(self, data: object) -> bool:
        """Adopt a policy document; returns True when something changed."""
        if not isinstance(data, dict):
            return False
        before = (self.desktop_apps, self.enabled, self.deny_apps)
        self.desktop_apps = data.get("desktopApps") is not False
        self.enabled = data.get("enabled") is not False
        self.deny_apps = clean_names(data.get("denyApps"))
        return before != (self.desktop_apps, self.enabled, self.deny_apps)

    def refuses(self, program: str) -> bool:
        if not self.enabled or not self.desktop_apps:
            return True
        return any(program == d if len(d) == 1 else d in program for d in self.deny_apps)

    def describe(self) -> str:
        if not self.enabled:
            return "capture is off"
        if not self.desktop_apps:
            return "desktop apps are not recorded"
        return "skipping programs: " + (", ".join(self.deny_apps) if self.deny_apps else "none of your own")


def fetch_policy(url: str, secret: str) -> object | None:
    """GET the policy from this computer only (no proxy). None when it cannot be read; the server still enforces."""
    if not loopback(url):
        return None
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + secret}, method="GET")
    try:
        with local_opener().open(req, timeout=8) as res:
            return json.loads(res.read(200000).decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return None


def new_session() -> str:
    alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
    return "s_" + "".join(random.choice(alphabet) for _ in range(12))


class Windows:
    """The two Win32 questions this sensor asks: which program has focus, and how long since the last input."""

    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    class LASTINPUTINFO(ctypes.Structure):
        _fields_ = [("cbSize", ctypes.c_uint), ("dwTime", ctypes.c_uint)]

    def __init__(self) -> None:
        self.user32 = ctypes.windll.user32  # type: ignore[attr-defined]
        self.kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]

    def focused_program(self) -> str | None:
        """The program name of the focused window ("excel"), or None. The window title is never read."""
        hwnd = self.user32.GetForegroundWindow()
        if not hwnd:
            return None
        pid = ctypes.c_ulong(0)
        self.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return None
        handle = self.kernel32.OpenProcess(self.PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not handle:
            return None
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = ctypes.c_ulong(len(buf))
            if not self.kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return None
            stem = os.path.splitext(os.path.basename(buf.value))[0].lower()
        finally:
            self.kernel32.CloseHandle(handle)
        # Only the characters the server accepts; anything else is not sent.
        stem = "".join(ch for ch in stem if ch.isalnum() or ch in "._-")[:40]
        return stem or None

    def idle_seconds(self) -> float:
        info = self.LASTINPUTINFO()
        info.cbSize = ctypes.sizeof(info)
        if not self.user32.GetLastInputInfo(ctypes.byref(info)):
            return 0.0
        return max(0.0, (self.kernel32.GetTickCount() - info.dwTime) / 1000.0)


class Sender:
    def __init__(self, url: str, secret: str, policy: "Policy | None" = None) -> None:
        self.url = url
        self.secret = secret
        self.policy = policy
        self.queue: list[dict] = []
        self.rejected = False

    def add(self, event: dict) -> None:
        self.queue.append(event)
        if len(self.queue) > MAX_QUEUE:
            del self.queue[: len(self.queue) - MAX_QUEUE]

    def purge_refused(self) -> None:
        """Delete queued events your rules refuse (a rule may have changed since they were queued)."""
        if self.policy is None:
            return
        pol = self.policy
        self.queue = [e for e in self.queue if not pol.refuses(str(e.get("tool", "app:")).split(":", 1)[-1])]

    def flush(self) -> str:
        """Send what is queued. Returns a short status word."""
        if self.policy is not None:
            if not self.policy.enabled or not self.policy.desktop_apps:
                self.queue.clear()  # recording is off: nothing is kept, nothing is sent
                return "off"
            self.purge_refused()
        status = "idle"
        while self.queue:
            batch = self.queue[:BATCH]
            req = urllib.request.Request(
                self.url,
                data=json.dumps({"events": batch}).encode("utf-8"),
                headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.secret},
                method="POST",
            )
            try:
                with local_opener().open(req, timeout=8) as res:
                    res.read()
                del self.queue[: len(batch)]
                status = "sent"
            except urllib.error.HTTPError as err:
                if err.code in (400, 413):
                    del self.queue[: len(batch)]  # can never be accepted
                    status = "dropped"
                    continue
                if err.code == 401:
                    self.rejected = True
                    return "rejected"  # this copy's secret was revoked: download it again
                if err.code == 403:
                    return "off"  # capture is turned off in Vault Studio
                return "busy"
            except (urllib.error.URLError, OSError):
                return "offline"  # Vault Studio is not running; keep the queue
        return status


def run(once: bool) -> int:
    if not loopback(INGEST_URL) or CAPTURE_SECRET.startswith("__VS" + "_"):
        say("This copy has no address or secret. Download it from Vault Studio > CI Engine > Download desktop sensor.")
        return 2
    if os.name != "nt":
        say("The desktop sensor supports Windows only for now. The browser sensor works everywhere.")
        return 2
    win = Windows()
    policy = Policy()
    sender = Sender(INGEST_URL, CAPTURE_SECRET, policy)
    policy_at = 0.0
    session = new_session()
    last_activity = time.time()
    current: str | None = None
    since = 0.0
    last_sync = 0.0
    last_status = ""
    say("Vault Studio desktop sensor running. Program names only; no titles, no keys. Ctrl+C stops.")

    def leave(now: float) -> None:
        nonlocal current
        if current is None:
            return
        dwell = int((now - since) * 1000)
        if dwell >= MIN_DWELL_MS and not policy.refuses(current):
            sender.add({"ts": int(since * 1000), "tool": "app:" + current, "route": "/", "action": "pageview", "session": session})
            sender.add({"ts": int(now * 1000), "tool": "app:" + current, "route": "/", "action": "page_hide", "dwellMs": min(dwell, MAX_DWELL_MS), "session": session})
        current = None

    try:
        while True:
            now = time.time()
            if now - policy_at >= POLICY_SECONDS:
                policy_at = now
                doc = fetch_policy(policy_url(INGEST_URL), CAPTURE_SECRET)
                if doc is not None and policy.apply(doc):
                    say("Recording rules changed: " + policy.describe() + ".")
                    if current is not None and policy.refuses(current):
                        current = None  # no visit is recorded for a program that is now refused
                    sender.purge_refused()
            away = win.idle_seconds() >= IDLE_SECONDS
            program = None if away else win.focused_program()
            skipped = program is not None and any(d in program for d in DENY_APPS)
            if skipped:
                program = None
            if program is not None and policy.refuses(program):
                program = None  # your rules: idle, send nothing
            if program != current:
                leave(now)
                if program is not None:
                    if now - last_activity > SESSION_GAP_SECONDS:
                        session = new_session()
                    current = program
                    since = now
            if not away:
                last_activity = now
            if once:
                if not skipped and not policy.refuses(program or "other"):
                    sender.add({"ts": int(now * 1000), "tool": "app:" + (program or "other"), "route": "/", "action": "pageview", "session": session})
                status = sender.flush() if sender.queue else "skipped by your rules"
                say("Test event: " + status)
                return 0 if status == "sent" else 1
            if now - last_sync >= SYNC_SECONDS:
                last_sync = now
                status = sender.flush()
                if status != last_status and status in ("rejected", "off", "offline"):
                    say({
                        "rejected": "Vault Studio refused this copy's secret. Download the sensor again.",
                        "off": "Capture is turned off in Vault Studio (CI Engine). Events are waiting.",
                        "offline": "Vault Studio is not running. Events are waiting.",
                    }[status])
                last_status = status
                if sender.rejected:
                    return 3
            time.sleep(POLL_SECONDS)
    except KeyboardInterrupt:
        leave(time.time())
        sender.flush()
        say("Stopped.")
        return 0


def autostart(mode: str) -> int:
    """Register or remove a per-user sign-in task (Windows Task Scheduler). No admin rights needed."""
    if os.name != "nt":
        say("Autostart is Windows only.")
        return 2
    if mode == "off":
        r = subprocess.run(["schtasks", "/Delete", "/TN", TASK_NAME, "/F"], capture_output=True, text=True)
        say("Autostart removed." if r.returncode == 0 else "No autostart task was registered.")
        return 0
    # pythonw runs without a console window.
    exe = sys.executable
    pyw = os.path.join(os.path.dirname(exe), "pythonw.exe")
    runner = pyw if os.path.exists(pyw) else exe
    command = '"{}" "{}"'.format(runner, os.path.abspath(__file__))
    r = subprocess.run(["schtasks", "/Create", "/TN", TASK_NAME, "/TR", command, "/SC", "ONLOGON", "/RL", "LIMITED", "/F"], capture_output=True, text=True)
    if r.returncode != 0:
        say("Could not register the sign-in task: " + (r.stderr or r.stdout).strip()[:200])
        return 1
    say("The sensor will start when you sign in. Remove it with: --autostart off")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Vault Studio desktop sensor (program focus only).")
    ap.add_argument("--once", action="store_true", help="send one test event and exit")
    ap.add_argument("--autostart", choices=("on", "off"), help="start at sign-in (Windows)")
    args = ap.parse_args()
    if args.autostart:
        return autostart(args.autostart)
    return run(args.once)


if __name__ == "__main__":
    sys.exit(main())
