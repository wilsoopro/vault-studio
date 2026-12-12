# Desktop apps (Windows)

This page is under **Show all tools**, and only when Vault Studio runs on Windows. On other systems it is hidden.

The pictures on this page are from version 0.1. Taking them needs a Windows PC, so they were not retaken
for 0.2.0: the menu and some labels in them are older than the app you have.

**Work → Desktop apps** opens Claude desktop, the Antigravity IDE and Google Chrome from Studio: in their
own window, inside the view (**Open inside**), or docked over it (**Dock over this area**). Either way
you get the whole app (its sign-in, chats, projects, agents, editor and settings), because it is the app
itself, not a copy.

- **Inside** means the app's real window becomes part of the Studio window. Windows moves it, clips it
  and minimises it with Studio, and it has no taskbar button of its own.
- **Docked** means the app stays a separate window that is kept exactly over the view's pane and moves
  with Studio. It keeps its own taskbar button and Alt+Tab entry.

![Claude desktop docked in the Desktop apps view](screenshots/desktop-apps-claude-docked.png)

*Claude desktop docked in the Desktop apps view. In these screenshots the apps' contents are pixelated,
because they show the signed-in user's own chats and files. The screenshots were taken before Open
inside existed and show docking; an app that is inside looks the same, without its own taskbar button.*

## Requirements

- Studio runs on Windows (started with `START.cmd`), and you use it in a Studio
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
2. **Open inside** starts the app if it is not running and puts its window in the pane, as part of the
   Studio window. A cold start takes a few seconds.
3. Work in the app as usual. Click the app to type in it, click Studio to type in Studio.
4. **Pop out** ends it. The app goes back to its own window, where it was before.

**Dock over this area** holds the app the older way, as a separate window over the pane. **Open in its
own window** starts the app, or brings back its window, without holding it.

![The Desktop apps view before docking, with Open inside and Open in its own window](screenshots/desktop-apps-view.png)

*Pick the app, then Open inside, Dock over this area or Open in its own window. The pane below is where
the app will sit.*

What happens while the app is inside:

| You do this | The app |
|---|---|
| Move, resize, maximise or minimise the Studio window | goes with it, because it is part of that window |
| Switch to another Studio view or browser tab | is moved out of view, and comes back when you return |
| Open a Studio dialog over the pane (the command palette, Voice commands, Settings, Automations, a confirm step) | is moved out of view until the dialog closes, so the dialog is not hidden behind it |
| Reload the Studio page | is taken out for the reload and put back when the page is running again |
| Drag the app by its title bar | goes back onto the pane when you let go |
| Make the Studio window smaller than the app allows | keeps its smallest size and is cut to the pane; the status line says which edge is cut off |
| Press the app's own Maximise or Minimise button | is taken out, as a maximised or minimised window of its own |
| Close the app | the session ends |
| Close the Studio window | is taken out first and goes back to where it was |

What happens while the app is docked:

| You do this | The docked app |
|---|---|
| Move, resize or maximise the Studio window | follows the pane |
| Minimise Studio, switch to another Studio view or browser tab, or open a Studio dialog over the pane | is minimised, and comes back when you return |
| Reload the Studio page | is docked again when the page is back |
| Drag the app's title bar, or maximise or minimise the app | is undocked and stays where you put it |
| Bring the app back yourself while it is minimised for a hidden view | is undocked |
| Close the app | docking ends |
| Close the Studio window, or stop Studio | goes back to where it was |

![The command palette open over the pane while Claude is minimised](screenshots/desktop-apps-dialog.png)

*The command palette opened over docked Claude. Claude is minimised until the palette closes, then
comes back over the pane. An app that is inside is moved out of view instead.*

## What embedding costs

An app that is inside is a child window of the Studio window. That is what makes Windows carry it
along, and it has two consequences that docking does not have. Both were measured on 2026-12-11 with a
Chrome window inside an Edge app window.

- **It shares the Studio window's fate.** Windows destroys a child window with its parent. The page
  therefore takes every app out before it unloads (closing the window, reloading), and the helper
  puts it back in its own place. If the Studio window is destroyed without the page getting that
  chance, for example when the browser crashes or is ended from Task Manager, the app closes with it.
- **An app that stops responding holds Studio up.** Windows joins the input queues of a parent and a
  child window. While the app is frozen the Studio window takes no clicks and no keys, and Windows
  marks it as not responding; it carries on when the app recovers. A frozen app cannot be taken out.
  The way out is to end the frozen app, for example from Task Manager. For an app that freezes often,
  use Dock over this area: a docked app cannot hold Studio up.

Microsoft does not support this arrangement for apps that were not written for it (see the remarks of
`SetParent` and Raymond Chen, "Is it legal to have a cross-process parent/child or owner/owned window
relationship?"), so a Windows, browser or app update can change how it behaves. Docking stays in the
product for that reason, and the helper falls back to it by itself when Windows refuses to embed.

## Limits

- Studio's dialogs make the app step aside (see the tables). Smaller things that float over the pane,
  such as a native drop-down list, are still drawn behind it.
- One window per app is held: the app's largest main window.
- **Chrome** has many windows. The largest is used and the others stay where they are. A window whose
  title names Vault Studio (Studio's own window, which can itself be Chrome, or a Studio tab) is never
  picked. Closing the held Chrome window ends the session; Studio never takes over another of your
  Chrome windows instead. A window you open from it (Ctrl+N, a tab dragged out) opens outside.
- An app that is inside cannot be resized by its edges, and has no taskbar button to bring it forward
  with: use the Studio window.
- An app has a smallest size of its own. Claude will not get lower than 400 pixels (measured). In a
  smaller pane the app keeps that size and is cut to the pane, so part of it (for Claude, the message
  box at the bottom) cannot be seen; the status line says so. Make the Studio window larger.
- A docked app keeps its own taskbar button and Alt+Tab entry.
- Checked live at 100% display scaling on one display. Other scaling uses the same maths (the page
  reports `devicePixelRatio`), but it has not been checked on a real display.
- If Group Policy enforces a PowerShell script policy and Windows marked the repository as downloaded,
  PowerShell can refuse the helper script. Unblock it once:
  `Unblock-File scripts\windows\desktop-apps.ps1`.

## How it works

`server/desktop-apps.ts` runs `scripts/windows/desktop-apps.ps1` with Windows PowerShell:

- `-Action detect` reads the Start menu entries (and the MSIX package, for a Store app) and reports
  which apps are installed and have a window open. The answer is cached for 15 seconds.
- `-Action open` starts the app the way the Start menu does, or brings back its open window.
- `-Action dock -Marker <random> -Mode <embed|dock>` finds the app's main window, then the Studio
  window whose title shows `[vs-dock:<random>]`. The page shows that marker only until the helper has
  found the window. The page then sends the pane's place (CSS pixels, the viewport size and
  `devicePixelRatio`) on stdin.
  - **embed:** the helper brings the app into view just above Studio and moves it (a Chromium app that
    was covered by other windows otherwise stays blank after it is embedded), calls `SetParent` to make
    it a child of the Studio window, and places it on the pane in that window's own coordinates. The
    app keeps its own window style: with the child style, Windows no longer activates it on a click
    and the keys go to Studio. The window is made larger than the pane by the app's own side and
    bottom borders and a window region cuts them away, so what the app draws covers the pane exactly.
    Studio's browser puts its own input layer in front each time the page is laid out again, so the
    helper keeps the app the front child. `hide` moves it out of view inside the Studio window;
    `embed off` (sent by the page before it unloads) takes it out, and `embed on` puts it back. An app
    that will not get as small as the pane keeps its own minimum size; the region then cuts it to the
    pane, and the helper reports the edges that do not fit (`cut-off`) for the status line.
  - The page stamps every pane, visibility and embed request with the time it sent it, and the server
    acts only on the newest request of each kind. The "hide" and "embed off" that a page sends with
    `keepalive` as it unloads can otherwise arrive after the reloaded page's own requests and undo
    them.
  - **dock:** the helper keeps the app over the pane, about 60 times a second, using the Studio
    window's own client area, and keeps it just above Studio.

## Security

- The server runs a fixed script with fixed arguments: one of three app ids, a random marker, one of
  two modes, and pane numbers checked by a strict schema. It runs Windows PowerShell by its absolute
  path (never `PATH`), without a shell, in a hidden window, with the scrubbed environment (no
  secrets, no `VAULT_STUDIO_*`).
- **Open inside**, **Dock over this area** and **Open in its own window** are human clicks. Each one is
  written to the audit log first (`desktop-app-embed`, `desktop-app-dock`, `desktop-app-open`); if
  that write fails, nothing starts.
- The helper changes only the chosen app's main window (position, size, minimise, restore and, when
  embedding, its parent window and a clip region) and the Studio window's place in the stacking
  order. It reads no window content and sends no keystrokes or clicks.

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
cannot be told apart. Holding an app still needs a Studio window on this computer's screen.

## Troubleshooting

- See what the helper finds: run this in PowerShell, from the repository folder:
  `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\desktop-apps.ps1 -Action detect`
- Trace a session by hand: set `VS_DOCK_TRACE=1` before running `-Action dock`. The helper then
  reports every window it moves. Studio never sets this variable.
- "Could not find this Studio window" means the page that asked is not a Studio window on the
  computer that runs Studio (for example, a phone).
- The status line says "Windows would not put … inside this window, so it is docked over this area
  instead" when `SetParent` was refused. The app then behaves as a docked app.
- The app inside shows its frame but no content: move the Studio window a little. A Chromium app that
  was covered by other windows only starts drawing again when a top-level window moves; the helper
  moves the app before embedding it for that reason.

## Verification

- Unit tests: `npx vitest run server/desktop-apps.test.ts web/src/lib/desktop-apps.test.ts`
  (helper protocol and modes, session states including inside and outside, routes with a fake helper,
  audit fail-closed, Windows-only gate, the this-computer checks for a paired phone, a published Host
  and a foreign Origin, the dialog overlap rule, the status text for both modes and for a cut-off
  app, and a late request from a page that has reloaded being dropped).
- Docking: page check and live checks, 2026-11-12 and 2026-11-13, Windows 11 at 100% scaling, Claude
  5.1231.2.0 and Antigravity IDE 2.6.0 in Edge. Each app docked exactly over the pane, followed a move
  and resize of the Studio window, was minimised when the view was left or a dialog opened over it,
  came back after a page reload, and Pop out returned it to its own window.
- Open inside, live checks, 2026-12-11 and 2026-12-12, Windows 11 build 26200 at 100% scaling on one
  display, Edge 158, through the real view of a second Studio on an empty data home, with real mouse
  clicks and key presses. The last full run had no failures.
  - A throwaway Chrome 158 window, once starting in front of the Studio window and once behind it,
    24 checks each: it became a child of the Studio window and left the top-level window list; it drew
    inside the pane, covering it to the pixel with no frame band at the edges; the first click on it
    counted; it was on the pane after each of 20 moves and 5 resizes of the Studio window, and a real
    click and a real key reached it after each resize; after a click on the Studio page a key went to
    Studio, not the app; a Studio dialog over the pane moved it out of view, and it came back drawing
    when the dialog closed; after a page reload it was inside again and stayed there; its Maximise and
    Minimise (the title bar's own commands) took it out as a maximised and a minimised window; Pop out
    put it back where it was; Dock over this area held it as a separate window; closing the app ended
    the session with Studio still answering; closing the Studio window with the app inside left the
    app open as a window of its own.
  - Antigravity IDE 2.7.0 (started by Open inside) and Claude 19.9903.1.0 (already open) in a
    maximised Studio window: each went inside, covered the pane exactly, drew inside it, moved with the
    Studio window, and Pop out put it back where it was. Claude in an 880-pixel-high Studio window kept
    its 400-pixel minimum height, was cut to the 360-pixel pane, and the status line said its bottom
    edge is cut off.
  - Found and fixed on the way: an app that was behind the Studio window stayed blank for 35 seconds
    after it went inside (the helper now brings it into view and moves it first); after a page reload,
    the old page's late "hide" and "embed off" sometimes undid the new page's requests and left the app
    outside and minimised (requests now carry the time they were sent, and only the newest counts); an
    app that will not shrink to the pane was cut off without a word (the status line now says so).
  - Not checked: display scaling other than 100%, more than one display, and a frozen app in the
    product itself (measured only in the research, see [What embedding costs](#what-embedding-costs)).
