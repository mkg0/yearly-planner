# Yearly Planner

A smooth, infinite canvas for planning years ahead. Goals sit on a timeline of
months, big goals hold the smaller steps that lead to them, and arrows say what
has to come first. Notes, text and emoji can go anywhere around them.

It is a personal tool: one plan, kept in one JSON file on a small server you
run yourself, and shown only to devices that know the PIN.

![The planner, with a few goals, a big goal and its steps linked by arrows](docs/screenshot.jpg)

## What it does

- **A timeline you can roam.** Pan and zoom freely, from a couple of months
  across the screen out to decades. The header switches from months to
  quarters to years as you zoom out, and goals show more of themselves
  (label, dates, notes) as you zoom in.
- **Goals by month, quarter or year.** Click under the months for a one-month
  goal, or drag across them for a longer one. A goal can also be pinned only
  to a quarter or a year for far-off plans.
- **Big goals.** Group the steps toward something larger in its own bar. Draw
  one with the big-goal tool, or drag a goal down out of the main row.
- **What comes first.** Drag from a goal's arrow handle onto another goal.
  Moving a goal later pushes everything that depends on it, and dashed
  outlines show where they will land before you let go.
- **Everything in place.** Names and notes are typed right on the canvas, and
  the buttons for a goal appear beside it when you point at it. There are no
  dialogs.
- **Notes, text and emoji** for whatever is not a goal, and markers for fixed
  dates such as "lease ends".
- **Search** with Cmd/Ctrl+K: find any goal or note and the view glides to it.
- **Undo and redo** for everything.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```sh
git clone https://github.com/mkg0/yearly-planner.git
cd yearly-planner
npm install
npm start
```

That builds the page and starts the server. Open <http://localhost:5173>; the
server also prints the address to use from other devices on your network.
After the first build, `npm run serve` starts it without rebuilding.

The first time you open it, on the computer the server runs on, you choose a
PIN. Load the example plan from the search bar (Cmd/Ctrl+K, "Load the example
plan") to have something to play with.

### Settings

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `5173` | The port to serve on |
| `HOST` | `0.0.0.0` | `127.0.0.1` keeps it to this computer only |
| `YP_DIR` | `./data` | Where the plan, its backups and the PIN are kept |

For example `PORT=9000 HOST=127.0.0.1 npm run serve`.

## How it keeps your plan

- **The plan is one file**, `data/plan.json`, saved moments after every
  change. Its shape is plain JSON; months are counted as `year × 12 + month`.
- **A backup a day.** Before the first change of a day, the file as it was is
  copied to `data/backups/`. The last 30 are kept.
- **A PIN protects everything, reading included.** Until a device has given
  the PIN, the server sends only the empty page with its lock screen; nothing
  of the plan leaves it. The PIN (at least 6 digits) can be chosen only on the
  computer the server runs on, and is stored only as a salted scrypt hash. A
  device that has given it is remembered for 30 days; "Lock this device" in
  the search bar forgets it sooner.
- **Two devices at once.** A save is only accepted from a page that has the
  newest version. If another device saved in between, the page says so and
  shows the newest instead.

### Wrong PINs

Guessing is made slow on purpose.

- Three wrong tries are let through.
- Each wrong try after that starts a wait before the next one is even looked
  at: 5 minutes, then 30 minutes, 2 hours, 12 hours, and 24 hours from then on.
- Tries less than two seconds apart are turned away unread.
- Waits are kept on disk, so restarting the server does not clear them, and
  wrong tries are never forgotten with time. Only the right PIN clears them.
- The tenth wrong try from the network locks signing in from the network
  altogether. Entering the right PIN on the server's own computer opens it
  again.
- Tries from the server's own computer are counted separately, so someone
  guessing from the network cannot lock you out at your desk. Devices already
  signed in stay signed in.

**Forgot the PIN?** Stop the server, delete `data/.auth.json` and start it
again. The plan is untouched.

### Before you put it on the internet

The server speaks plain HTTP, so the PIN and the plan cross the network in the
clear. That is reasonable on a home network, not on one you do not trust. To
reach it from outside, put it behind something that adds HTTPS (a reverse
proxy, or a tunnel such as Tailscale).

## Using it

| | |
|---|---|
| Move around | Two-finger scroll, Space + drag, or drag the month header |
| Zoom | Pinch, Cmd/Ctrl + scroll, or `+` / `-` |
| Add a goal | Click under the months; drag across them for a longer one |
| Add a big goal | The big-goal tool, `B`, or drag a goal below the rows |
| Add a marker | Click the month header |
| Link two goals | Drag from the arrow handle at a goal's right edge |
| Edit | Click a selected goal's name or notes |
| Select several | Drag on the open canvas, or Shift + click |
| Today / fit the plan | `T` / `F` |
| Search and commands | Cmd/Ctrl + K |
| Undo / redo | Cmd/Ctrl + Z / Shift + Cmd/Ctrl + Z |

## Work on it

```sh
npm run dev           # development server on http://localhost:5174 (plan kept in the browser)
npm test              # unit tests
npm run typecheck
npm run check:ui      # drives the page in a browser; needs `npm run dev` running
npm run check:server  # starts throwaway servers and checks the PIN rules, saving and the lock screen
```

The two `check:` scripts drive a real browser through
[Playwright](https://playwright.dev). They use your installed Chrome by
default; set `BROWSER=firefox` to use Playwright's Firefox, after
`npx playwright-core install firefox`.

Where things are:

| | |
|---|---|
| `src/model/` | The plan: its shape, dates, dependencies and pushing, layout, undo history |
| `src/view/` | Drawing on the canvas, and the camera that pans and zooms |
| `src/input/` | Pointer, keyboard and wheel handling |
| `src/ui/` | The few HTML pieces: text fields typed in place, toolbar, search, lock screen |
| `server.js` | The server, plain Node with no packages |
| `server/` | The rules for wrong PINs, and what the server accepts as a plan |

The canvas is drawn by hand with Canvas 2D, without a framework, so that
panning and zooming stay smooth with thousands of goals.

## License

[MIT](LICENSE)
