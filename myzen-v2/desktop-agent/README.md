# MyZen Agent (desktop)

Installed on each employee's PC. The employee logs in with their own work email and password, then uses **Punch In / Punch Out, Start / End Break, Log Time**, and sees their own timesheet history. While punched in (and not on a break) the agent notes which app is in front and whether the user is idle, classifies it as productive / neutral / unproductive, and syncs to Supabase for the manager portal.

The agent is **not** a website: it is a compact Electron window (with a tray icon) that shows a small UI served from `127.0.0.1` on the same PC.

## The window

Compact dark tray-style window, modelled on a typical time-tracker layout with original MyZenV2 branding:

- **Header:** recording indicator (red pulsing dot = recording, amber = on break, grey = not recording), app name, **info** (what is and isn't recorded) and **settings** (read-only status) icons.
- **CURRENT WORKING TIME:** live h m s counter for today. It is derived from the persisted punch-in time and break start/end times and the wall clock (`src/elapsed.js`), never from an in-memory tick count, so it survives a window reload or reopen, an agent restart and laptop sleep. It stops growing during a break. **Every day-scoped number starts fresh at local midnight** (00:00 in `AGENT_TIMEZONE`, Asia/Kolkata by default): working time, all breaks duration, the activity-log count, the productivity % tile and the screenshot count. A punch segment that runs across midnight is split there (yesterday's part stays on yesterday, today's part counts today); punched out, the counter shows today's total so far, `0h 0m 0s` on a fresh day. The window rolls over live (a timer at the next midnight, plus a check on every tick, so a laptop that slept through midnight is fine) and activity sessions are closed at 00:00. A punch that is still open from an earlier day is flagged with a banner ("Punch out and log time") and the counter shows today's part since 00:00; it never silently resets to 0. Nothing waiting to sync is dropped at midnight, and the first sync after it sends the previous day's final totals before today's, so 4 Dec gets its own `daily_stats` row.
- **PUNCH IN / PUNCH OUT** (toggle), **START BREAK / END BREAK**, **LOG TIME** (form + timesheet history).
- **All breaks duration:** today's total, derived the same way (persisted), counting up live during a break.
- **Activity logs (count chip):** number of today's activity logs. Click it (or the list icon bottom right) to browse: a productive/neutral/unproductive/idle bar, top apps, and every log row with time, app, site host, category and duration.
- **Screenshots chip:** `off` by default; when enabled shows today's capture count and the interval.
- **SIGN OUT**, a sync button (badge = items waiting to upload) and a version/copyright footer.

## Run it

```bash
cd desktop-agent
npm install
cp .env.example .env        # leave blank for demo mode
npm start                   # Electron window
```

Without Electron (servers, CI, trying it on Linux/WSL):

```bash
npm run simulate            # fake activity, 6-20 s phases; open http://127.0.0.1:3001/ui
npm run start:headless      # real window/idle sampling, no Electron
npm test                    # 55 tests (56 with PWSH set): sync, consent, compression/blur, idle, offline backoff, buckets, detection chain (PWSH=/path/to/pwsh adds a test that compiles the Windows helper)
npm run diagnose            # which foreground-app detection method works on THIS PC, and why not the others
npm run approve-scripts     # npm 11+: approve install scripts for native modules, then npm rebuild
```

Demo mode (no Supabase vars): log in with `deena.s@barm.in`, `chandru.p@barm.in`, `arun.k@barm.in`, `priya.s@barm.in`, `vikram.s@barm.in`, `meera.n@barm.in` or the new hire `riya.menon@barm.in` and any password. With the Supabase seed the passwords are `myzen123` (Riya: `Welcome@123`); new employees are added by a manager (portal **Employees** page) or with `add_employee(...)` in SQL. Data never leaves the PC.

Live mode: set `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the **anon** key only; never the service-role key), and optionally `MYZEN_PORTAL_URL` for screenshot upload. Run `supabase/schema.sql` first and create employees with passwords (see the top-level README).

**Runtime:** Electron 27 bundles Node 18, and the headless mode works on Node 18+. The agent talks to Supabase with plain `fetch` (PostgREST RPC) and deliberately does not use `@supabase/supabase-js`, whose Realtime client needs a native WebSocket (Node 22+) and crashed startup on older runtimes.

## How punch / break / log time work

- State machine: Punch In → (Start Break ⇄ End Break) → Punch Out. Invalid transitions (double punch-in, break while punched out) are refused with a message. Punch Out ends an open break.
- Everything is written to `state.json` in the app's data folder first. A background loop pushes unsynced rows (client-generated UUIDs, so retries are safe) every 30 s and shortly after each action. The UI shows "N items waiting to sync" while offline.
- **Log Time** takes a date (not in the future), then hours (0-24) or start+end, plus a description. It syncs as a `timesheet_entries` row and appears on the manager's User Detail → Timesheet tab, unapproved.
- Log out is refused with a warning while unsynced items remain (you can force it and lose them).
- If the app is closed while punched in, tracking stops but you stay punched in, and the working-time counter keeps following the wall clock. A punch left open from a previous day is flagged with a banner (punch out, then log the time you actually worked).
- Logging in on a second PC restores the last 30 days from Supabase.

## What is collected

| Collected | Not collected |
|---|---|
| Foreground app name | Keystrokes content (which keys) or any typed text |
| Site host (e.g. `github.com`), only where the OS API provides it | URL path/query, window titles (read locally to classify, never stored), page content |
| Seconds since last input (OS idle timer; idle after 5 min by default) | Mouse positions, clipboard |
| COUNT of keystrokes, mouse events and scroll-wheel notches per 5-minute bucket (Windows) | Which keys, what was typed, where the mouse was |
| Punch, break, manual time entries | Anything while punched out or on break |

Productivity is scored per 5-minute bucket: app category weight (productive 1, neutral 0.5, unproductive 0) x time share x activity ((keystrokes + mouse events + scroll notches) per minute, full at 15; weights and threshold come from `system_config`); a bucket with no input is idle and scores 0. The day % is the time-weighted average of the bucket scores. Rules (by process name, display name or window title) come from the `app_category_rules` table at login and every 10 minutes (built-in defaults in demo mode). Formulas and the migration path are in the top-level README ("Productivity scoring and app detection").

## Foreground-app detection

On startup the agent logs the method it chose: `[agent] foreground detection: powershell`. Order on Windows: **PowerShell helper** (`src/win/fg.ps1`, no native npm module; needs PowerShell 5.1+ and Add-Type allowed), then **active-win** (native `ffi-napi` build; with npm 11 run `npm run approve-scripts` and `npm rebuild`), then none (apps recorded as `Unknown`, a banner is shown and detection is retried every 10 minutes). macOS/Linux use `active-win`. `FORCE_DETECTION=active-win` skips PowerShell. If you see `Unknown` for everything, run `npm run diagnose` first. The helper is copied out of the app archive to the data folder at runtime; it exits when the agent exits.

## OS support

| OS | Status |
|---|---|
| Windows 10/11 | Primary target. App name, exe name, window title (local only), idle time and keystroke/mouse counts via the bundled PowerShell helper, with `active-win` as fallback. Only compiled and run under PowerShell on Linux here, not on real Windows. May be blocked by Constrained Language Mode/AppLocker; antivirus may flag any low-level input hook. **Browser URL is not available** from `active-win` on Windows, so site-based rules only apply on macOS (needs Screen Recording permission). Not run on Windows here. |
| macOS | App name + URL via `active-win`; the user must grant Screen Recording. Not run here. |
| Linux | App name via `active-win` (X11). Simulator works anywhere. |

## Building the Windows installer

1. `cp build/agent.env.example build/agent.env` and fill in `SUPABASE_URL` and `SUPABASE_ANON_KEY` (public anon key only; `build/agent.env` is git-ignored). The installer ships it as `resources/.env`; an `.env` in the employee's data folder or a real environment variable still overrides it. Leave it blank for a demo-mode build.
2. `npm ci && npm run dist:win` on Windows. On Linux it also needs `wine` (with 32-bit support) and `xvfb-run`: `xvfb-run -a npm run dist:win`.
3. The result is `dist/MyZen Agent Setup <version>.exe` (one-click, per-user, desktop shortcut, starts with Windows). It is **not code-signed**, so Windows SmartScreen shows "unknown publisher" (More info > Run anyway) until you sign it. `active-win` and its native modules are left out on purpose: detection uses the bundled PowerShell helper.

Honest status: the core (state machine, monitor, sync) is covered by tests. The Electron shell (`src/main.js`: window, tray, single instance) has been syntax-checked but **not launched** in the build sandbox (no display), and installers (`npm run dist:win`) have not been built or code-signed. Do a smoke test on a real Windows PC before rolling out.

## Activity logs

An activity log is one stretch in one app (and site host). A new log starts when the app or site changes, when you go idle or come back, and every 5 minutes during a long task (so it syncs while in progress). Logs are written only while punched in and off break, are queued locally and sync to `activity_sessions`. The count in the window is today's logs including the one in progress.

## Screenshots (OFF by default)

Nothing is captured unless **all** are true:

1. `ENABLE_SCREENSHOTS=true` in the agent's `.env`,
2. Supabase mode: `system_config.screenshots_enabled = 'true'` **and** the employee's department is in `system_config.screenshot_teams` (JSON array, `"*"` = all). The org settings are authoritative; `SCREENSHOT_TEAMS` on the PC can only narrow them. Demo mode: the PC's `SCREENSHOT_TEAMS` list (comma separated, `*` = all) is the only allowlist.

When enabled, the agent captures one screenshot per interval (`SCREENSHOT_INTERVAL_MINUTES`, else `system_config.screenshot_interval_minutes`, else 10) **only while punched in and not on break**, and saves it under `<data folder>/screenshots/`. Metadata (time, foreground app, file name) syncs to the `screenshots` table. If `MYZEN_PORTAL_URL` is set, the image itself is also uploaded to the portal (`/api/agent/screenshot`, authenticated with the agent token), which stores it in a private Supabase Storage bucket for the employee's mapped manager; on success the local copy is deleted. Network and 5xx errors retry; 400/403/409/413/415/429 are treated as permanent rejections (shown as "rejected" in Settings). Without `MYZEN_PORTAL_URL`, images stay local (pruned after 7 days) and only metadata syncs. The window shows today's capture count; Settings shows why screenshots are on or off and the upload state.

```bash
# try it with the simulator (writes a 1x1 placeholder image, no display needed)
ENABLE_SCREENSHOTS=true SCREENSHOT_TEAMS='*' SCREENSHOT_INTERVAL_MINUTES=1 npm run simulate
```

**Fourth gate: consent.** Even with everything above on, nothing is captured until the employee has accepted the current monitoring policy (the agent shows a consent screen at first login and whenever `monitoring_policy_version` changes; the acceptance is recorded in `monitoring_consents`). The server also ignores/refuses screenshots without it.

**Compression and blur.** Every image is downscaled to `SCREENSHOT_MAX_WIDTH` (1280), encoded as JPEG at `SCREENSHOT_QUALITY` (60) and shrunk further until it is at most `SCREENSHOT_MAX_KB` (80 KB). If the org (`screenshot_blur`, `screenshot_blur_teams`) requires blur, or `SCREENSHOT_BLUR=true`, the image is blurred on the PC **before** it is saved or uploaded. If an image cannot be decoded the agent drops it rather than uploading it raw.

Real capture uses the optional `screenshot-desktop` package, which was not exercised here (tests inject a fake capturer). See the top-level README for retention, audit and the manager side.

## Consent, idle, offline and auto-start

- **Consent:** first login shows a full-screen notice (what is collected, screenshots, who can see them, retention). **Accept** records it; punch in is blocked until then. A policy bump (admin) stops tracking at the next config refresh and asks again.
- **Idle:** with no keyboard/mouse input for `IDLE_THRESHOLD_SECONDS` (default 5 min) the time is counted as idle, not credited to the last app (it is back-dated to when input stopped), and the window asks **"Are you still working?"**. **Yes, I am working** (or a system notification click) dismisses the prompt; the idle stretch stays recorded as idle, and active time resumes as soon as there is input again. The portal shows the state as Idle on Real Time, and idle hours in reports.
- **Offline:** everything is queued locally. When sync fails the agent backs off 30 s, 60 s, ... up to `SYNC_MAX_BACKOFF_SECONDS` (5 min), then reconnects and flushes automatically; the window shows how many items are waiting. Org config (rules, intervals, policy) is re-read every `CONFIG_REFRESH_SECONDS` (10 min).
- **Auto-start:** an installed build on Windows (and macOS) registers itself to start at login, minimised to the tray. `AUTO_START=false` disables it; the employee can toggle it under Settings. Not tested on a real Windows login here: it uses Electron's `setLoginItemSettings`, which the sandbox cannot exercise.

## Security notes

- The local server binds to `127.0.0.1` only, has no CORS, rejects unexpected `Host`/`Origin` headers, and the Electron window runs with `contextIsolation` on and `nodeIntegration` off.
- The session token and unsynced data sit in `state.json` in the user's profile, unencrypted. Another local user with file access could read them.
- Timestamps use the PC clock and are trusted by the server.
