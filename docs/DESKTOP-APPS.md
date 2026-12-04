# Desktop apps (Windows)

**Work → Desktop apps** opens Claude desktop, the Antigravity IDE and Google Chrome from Studio, either
in their own window or docked inside the view. Docked, the app's real window sits exactly over the view's pane and
moves with Studio, so it looks and behaves as if it were inside. You get the whole app (its sign-in,
chats, projects, agents, editor and settings), because it is the app itself, not a copy.

![Claude desktop docked in the Desktop apps view](screenshots/desktop-apps-claude-docked.png)

*Claude desktop docked in the Desktop apps view. In these screenshots the docked apps' contents are
pixelated, because they show the signed-in user's own chats and files.*

## Requirements

- Studio runs on Windows (the desktop launcher, `START-DESKTOP.cmd`), and you use it in a Studio
  window on that same computer. On any other host the view says so and offers nothing. On another
  device, such as a paired phone, the view says it works only on this computer, and the server
  refuses its requests (see [This computer only](#this-computer-only)).
- The app is installed for the Windows user that runs Studio, with a Start menu entry:
  - **Claude** ([download](https://claude.com/download)). The Microsoft Store (MSIX) and the classic
    installer are both found.
  - **Antigravity**: the Start menu entry `Antigravity IDE` is used, else `Antigravity`
    ([download](https://antigravity.google/download)).
  - **Chrome**: the Start menu entry `Google Chrome` ([download](https://www.google.com/chrome/)).
- Windows PowerShell 5.1 (part of Windows). Nothing is downloaded or installed.
- Sign in to each app once, in the app itself. Studio never sees that sign-in.

## Using it

1. Open **Work → Desktop apps** and pick **Claude**, **Antigravity** or **Chrome**.
2. **Open inside** starts the app if it is not running and docks its window over the pane.
   A cold start takes a few seconds.
3. Work in the app as usual. Studio's navigation stays usable around it.
4. **Pop out** ends docking. The app goes back to its own window, where it was before.

**Open in its own window** starts the app, or brings back its window, without docking.

![The Desktop apps view before docking, with Open inside and Open in its own window](screenshots/desktop-apps-view.png)

*Before docking: pick the app, then Open inside or Open in its own window. The pane below is where
the app will sit.*

![The Antigravity IDE docked in the same pane](screenshots/desktop-apps-antigravity-docked.png)

*The Antigravity IDE docked in the same pane. A green dot on the app's tab means it is docked.*

What happens while it is docked:

| You do this | The docked app |
|---|---|
| Move, resize or maximise the Studio window | follows the pane |
| Minimise Studio, switch to another Studio view or browser tab | is minimised, and comes back when you return |
| Open a Studio dialog over the pane (the command palette, JARVIS, Settings, Automations, a confirm step) | is minimised until the dialog closes, so the dialog is not hidden behind it |
| Reload the Studio page | is docked again when the page is back |
| Drag the app's title bar, or maximise or minimise the app | is undocked and stays where you put it |
| Close the app | docking ends |
| Close the Studio window, or stop Studio | goes back to where it was |

![The command palette open over the pane while Claude is minimised](screenshots/desktop-apps-dialog.png)

*The command palette opened over docked Claude. Claude is minimised until the palette closes, then
comes back over the pane.*

## Limits

- **Docked, not embedded.** A web page cannot hold another program's window, so the app keeps its
  own taskbar button and Alt+Tab entry.
- Studio's dialogs make the docked app step aside (see the table). Smaller things that float over the
  pane, such as the JARVIS orb in the corner or a native drop-down list, are still drawn behind it.
- One window per app is docked: the app's largest main window.
- **Chrome** has many windows. The largest is docked and the others stay where they are. A window whose
  title names Vault Studio (Studio's own window, which can itself be Chrome, or a Studio tab) is never
  picked. Closing the docked Chrome window ends docking; Studio never takes over another of your
  Chrome windows instead. A window you open from it (Ctrl+N, a tab dragged out) opens outside the dock.
- Checked live at 100% display scaling. Other scaling uses the same maths (the page reports
  `devicePixelRatio`), but it has not been checked on a real display.
- If Group Policy enforces a PowerShell script policy and Windows marked the repository as downloaded,
  PowerShell can refuse the helper script. Unblock it once:
  `Unblock-File scripts\windows\desktop-apps.ps1`.

## How it works

`server/desktop-apps.ts` runs `scripts/windows/desktop-apps.ps1` with Windows PowerShell:

- `-Action detect` reads the Start menu entries (and the MSIX package, for a Store app) and reports
  which apps are installed and have a window open. The answer is cached for 15 seconds.
- `-Action open` starts the app the way the Start menu does, or brings back its open window.
- `-Action dock -Marker <random>` finds the app's main window, then the Studio window whose title
  shows `[vs-dock:<random>]`. The page shows that marker only until the helper has found the window.
  The page then sends the pane's place (CSS pixels, the viewport size and `devicePixelRatio`) on
  stdin, and the helper keeps the app over it, about 60 times a second, using the Studio window's own
  client area.

## Security

- The server runs a fixed script with fixed arguments: one of three app ids, a random marker, and pane
  numbers checked by a strict schema. It runs Windows PowerShell by its absolute path (never `PATH`),
  without a shell, in a hidden window, with the scrubbed environment (no secrets, no
  `VAULT_STUDIO_*`).
- **Open inside** and **Open in its own window** are human clicks. Each one is written to the audit
  log first (`desktop-app-dock`, `desktop-app-open`); if that write fails, nothing starts.
- The helper changes only the chosen app's main window (position, size, minimise, restore) and the
  Studio window's place in the stacking order. It reads no window content and sends no keystrokes or
  clicks.

### This computer only

Every Desktop apps request must come from the computer that runs Studio. The server checks all four:

- the connection comes from this computer (a loopback address);
- it was signed in with this computer's own login, not a paired phone's;
- it is addressed to this computer's own name (`127.0.0.1`, `localhost` or `::1`), not a tunnel's or
  proxy's public address;
- the page that sent it, when the browser says, was served from this computer.

Anything else gets `403`, nothing starts, and the refusal is written to the server log. The list
tells another device nothing about this computer's apps, and the view there offers no buttons.

![The Desktop apps view at phone width, with the this-computer-only note and no buttons](screenshots/desktop-apps-phone.png)

*What a paired phone sees: a note that Desktop apps work only on the computer, and no Open buttons.*

The desktop launcher already accepts nothing but `127.0.0.1`, so a phone cannot reach it at all.
These checks also cover Studio started with `npm start`, where a phone can be paired.

A port-forwarding tunnel such as `ssh -L` makes another computer look exactly like this one, so it
cannot be told apart. Docking still needs a Studio window on this computer's screen.

## Troubleshooting

- See what the helper finds: run this in PowerShell, from the repository folder:
  `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\desktop-apps.ps1 -Action detect`
- Trace a dock by hand: set `VS_DOCK_TRACE=1` before running `-Action dock`. The helper then
  reports every window it moves. Studio never sets this variable.
- "Could not find this Studio window" means the page that asked is not a Studio window on the
  computer that runs Studio (for example, a phone).

## Verification

- Unit tests: `npx vitest run server/desktop-apps.test.ts web/src/lib/desktop-apps.test.ts`
  (helper protocol, session states, routes with a fake helper, audit fail-closed, Windows-only gate,
  the this-computer checks for a paired phone, a published Host and a foreign Origin, and the dialog
  overlap rule).
- Page check, 2026-11-12, headless Edge with the desktop-apps API answered by the test (no helper,
  no app touched). Opening the command palette or Automations over the docked pane sent "hide";
  closing each sent "show" and the pane's place again. After Pop out nothing more was sent. Another
  device got the this-computer-only note and no buttons. The live check below proved that "hide" and
  "show" minimise and restore the real apps.
- Live check, 2026-11-12, Windows 11 at 100% scaling, Claude 5.1231.2.0 and Antigravity IDE 2.6.0,
  through the real view in Edge: Open inside docked each app exactly over the pane (to the pixel),
  above Studio. It followed a move and resize of the Studio window, was minimised when the view was
  left, came back docked after a page reload, and Pop out returned it to its own window.
- Screenshot run, 2026-11-13, same computer and apps, a throwaway Studio data home in Edge. Each app
  docked exactly over the pane again. Opening the command palette over docked Claude minimised it,
  and closing the palette brought it back exactly over the pane. Each docked image is Studio's page
  with the app's own window image drawn over the pane, pixelated so no text in the app is readable.
  The unpixelated image was never saved. The phone image is the view at phone width, showing the
  answer the server gives another device.
