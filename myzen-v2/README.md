# MyZenV2

An internal productivity suite for B-Arm (India): a **desktop agent** that employees run on their own PCs, a **manager web portal**, and **Supabase (Postgres)** as the shared database. MyZenV2 is original branding.

```
 Employee PC                              Cloud                        Manager browser
┌─────────────────────────────┐       ┌───────────────┐        ┌──────────────────────────┐
│ MyZen Agent (Electron)      │       │               │        │ MyZenV2 portal (Next.js) │
│  login · punch in/out       │  RPC  │   Supabase    │ service│  Dashboard · Real Time   │
│  break · log time           ├──────►│   Postgres    │◄───────┤  Reports · User Detail   │
│  app/idle monitoring        │ (anon │  (RLS on,     │  role  │  (manager login only)    │
│  local-first, syncs queue   │  key) │   no policies)│ (server│                          │
└─────────────────────────────┘       └───────────────┘  side) └──────────────────────────┘
```

| | Who uses it | What it does |
|---|---|---|
| **Desktop agent** (`desktop-agent/`) | Every employee | Compact tray-style window with a live working-time counter. Log in with own credentials. **Punch In / Punch Out, Start / End Break, Log Time** (manual entries), see own timesheet history. Monitors the foreground app and idle time while punched in. Syncs to Supabase. |
| **Web portal** (this folder) | Managers only | Dashboard (with a live Today card and late/early flags), Real Time, Reports (attendance, timesheet, productivity, apps; CSV and Excel), User Detail (weekly trend, attendance calendar, timesheet with overtime), Screenshots (with an audit log), Employees (with consent status), Calendar (holidays and leave), Productivity Rules, Settings (retention, screenshots, shifts; org-level values admin-only), dark mode. **Employees do not need the website; punching is desktop-only.** |
| **Supabase** (`supabase/`) | - | Shared database. `schema.sql` creates it, `seed.sql` loads sample data. |

## The flow

1. **Download / install** the agent on the employee's PC (see [`desktop-agent/README.md`](desktop-agent/README.md)).
2. **Log in** inside the agent with the employee's work email and password.
3. **Punch In.** Only now does the agent observe the foreground app and idle time. **Start Break** pauses observation; **End Break** resumes it; **Punch Out** stops it. **Log Time** adds a manual entry (work away from the PC, a missed punch).
4. The agent writes everything to a local file first, then pushes to Supabase every 30 s and whenever you punch. If the PC is offline, nothing is lost: the queue flushes when the network returns.
5. **Managers** open the web portal, log in with a manager account, and see dashboards, user detail, reports and (if enabled) screenshots built from the same Supabase data (the page refreshes itself every 20 s). **A manager only sees employees mapped to them** (`employees.manager_id`).

## Login details (demo seed)

Run `supabase/seed.sql` (live) or just start the apps with no env vars (demo). Passwords below apply to the seeded Supabase data; in pure demo mode the portal accepts any password and the agent accepts any password for the listed emails.

| Who | Where to log in | Email | Password | Sees / is |
|---|---|---|---|---|
| **Manager 1** | Portal | `manager@barm.in` | `myzen123` | Chandru P, Deena Selvakumar, Arun Kumar, Priya Sharma, Meera Nair, Riya Menon |
| **Manager 2** | Portal | `manager2@barm.in` | `myzen123` | Vikram Singh only (proves mapping) |
| **New employee** | Desktop agent | `riya.menon@barm.in` | `Welcome@123` | Riya Menon, mapped to Manager 1, no history yet: log in, punch in, and her data appears on Manager 1's portal and nowhere else |
| Existing employees | Desktop agent | `deena.s@barm.in`, `chandru.p@barm.in`, `arun.k@barm.in`, `priya.s@barm.in`, `meera.n@barm.in`, `vikram.s@barm.in` | `myzen123` | |

Employees cannot log in to the portal (it rejects non-managers), and managers do not need the agent. **These are demo credentials: change or delete them before real use.**

In pure demo mode (no Supabase env) the portal picks the manager by the email you type (`manager@barm.in` or `manager2@barm.in`; anything else falls back to Manager 1).

## Demo mode vs live mode

| | Demo (default) | Live (Supabase) |
|---|---|---|
| Portal | Env vars missing: shows bundled sample data (`lib/demoData.json`). **Any email/password logs in.** | `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` set: reads Supabase server-side. Only accounts with `is_manager = true` can log in, with a real password. |
| Agent | `SUPABASE_URL`/`SUPABASE_ANON_KEY` missing: data stays on the PC; login only accepts the built-in demo accounts. | Both set: login is verified by Supabase; data syncs. |

If live mode is on but Supabase is unreachable, the portal falls back to demo data **and shows a warning banner** (it never silently pretends to be live). The badge in the sidebar always says Demo or Live.

Sample data: Chandru P and Deena Selvakumar for Oct 2026 are seeded from the two CSVs in `supabase/data/` (present days 21 and 23 match exactly; productivity within 0.1 pt of the CSV). Arun Kumar, Priya Sharma, Vikram Singh, Meera Nair, the new hire Riya Menon and two managers (`manager@barm.in`, `manager2@barm.in`) are **fictional**. "Now" in demo data is frozen at 29 Oct 2026, 13:00 IST.

## Tests

```bash
cd desktop-agent && npm test       # 79 agent tests (one more with PWSH=/path/to/pwsh, which also compiles fg.ps1): sync, consent, compression/blur, idle, offline backoff, 5-minute buckets, device registration, Windows detection chain
cd .. && npm test                  # 33 tests: shift rules, XLSX writer, scoring vectors, demo buckets, User Detail calculations (scores, wellness, timeline, highlights), settings validation, migrations 002 + 003 + 004 + 006 (Node 22+ for the .ts imports)
npm run check:schema               # schema.sql must equal migrations 001 to 004 and 006
npm run build && npm run e2e       # 19 end-to-end tests: built portal + real agent core + the real SQL in PGlite
```

The e2e suite covers manager login and mapping, onboarding, agent login/punch/break/sync, screenshots with consent, blur, audit logging, settings (admin-only), rules, calendar/leave, and the retention route. PGlite is an in-process Postgres behind a small PostgREST/Storage test double; it is **not** a real Supabase project (see *Known limitations*).

## Run the portal locally

```bash
cd myzen-v2
npm install
npm run dev          # http://localhost:3000, demo mode, any credentials work
# or
npm run build && npm start
```

## Connect Supabase

1. In a Supabase project, open **SQL editor** and run, in order (for a project that already has the v1 schema see *Upgrading an existing project* below instead):
   1. [`supabase/schema.sql`](supabase/schema.sql): tables, RLS, the `agent_*` functions, plus everything from migration 002. Safe to re-run. It is generated from `supabase/migrations/001_initial.sql` + `002_screenshots_retention.sql` by `npm run build:schema`.
   2. [`supabase/seed.sql`](supabase/seed.sql): sample data. **Skip this for a real rollout** and add your real employees instead (see below).
2. Project Settings → API: copy the URL, the `anon` key and the `service_role` key.
3. Portal: copy `.env.example` to `.env.local` and fill in `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and a random `SESSION_SECRET`. Restart. The sidebar badge should read **Live**.
4. Agent: put `SUPABASE_URL` and `SUPABASE_ANON_KEY` in the agent's `.env`. **Never put the service-role key on an employee PC.**

| Variable | Used by | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | portal, agent | Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | agent (as `SUPABASE_ANON_KEY` also accepted) | Public key; safe on PCs because all tables are locked by RLS and the agent only calls token-checked functions |
| `SUPABASE_SERVICE_ROLE_KEY` | portal server only | Bypasses RLS. Never commit, never ship to browsers or PCs |
| `SESSION_SECRET` | portal | Signs the manager session cookie. Falls back to the service-role key, then to a public demo constant, so set it |
| `CRON_SECRET` | portal server only | Shared secret for `POST /api/admin/retention` (header `x-cron-secret`) so a scheduler can run retention without a manager session. Unset = only an admin session can call it |
| `MYZEN_PORTAL_URL` | agent | Base URL of the portal (e.g. `https://myzen.example.com`) that PCs can reach. Needed only to **upload screenshot images**; without it screenshots stay local and only metadata syncs |

### Adding employees (new login) and mapping them to a manager

Two supported paths, both hash the password (bcrypt) and map the employee to a manager:

1. **Portal:** log in as a manager, open **Employees**, fill in name, email, team, role and an initial password (min 8 characters). The employee is mapped to *you*. Give them the password privately; they log in to the **desktop agent** with it. (Live mode only: demo mode cannot save.)
2. **SQL editor** (also for bulk or for creating managers):

```sql
-- employee mapped to manager@barm.in
select add_employee('someone@barm.in', 'Someone', 'Engineering', 'Developer', 'a-strong-password', 'manager@barm.in');
-- a new manager (not mapped to anyone)
select add_employee('lead@barm.in', 'Team Lead', 'Management', 'Lead', 'a-strong-password', null, true);
-- re-map an existing employee
update employees set manager_id = (select id from employees where email = 'lead@barm.in') where email = 'someone@barm.in';
-- reset a password
select set_employee_password('someone@barm.in', 'new-strong-password');
```

`add_employee` is callable only with the service-role key (SQL editor / portal server); the public key cannot call it. It rejects bad emails, passwords under 8 characters, duplicates and unknown managers.

`seed.sql` ends by giving sample accounts the passwords listed under *Login details*. That is for demos only: before the database holds real data, delete the seeded employees or change every password.

### Security model (what is and isn't protected)

- Every table has RLS enabled with **no** policies for `anon`/`authenticated`: the public key cannot read or write any table directly.
- The agent uses `agent_login`, `agent_sync`, `agent_history`, `agent_logout`. Login returns a random token; only its SHA-256 is stored; it expires after 30 days and is revoked on logout. Each function resolves the employee from the token, so one employee cannot write another's data.
- **Manager scoping:** the portal never queries employees outside the logged-in manager's `manager_id`; every table query is filtered to those employee ids, the session cookie carries the manager's id (signed), and screenshot APIs re-check the mapping on every request. Employees have no portal access at all, so they cannot see anyone's screenshots on the website. There is no super-admin role: to see everyone, map everyone to one manager.
- Login lockout: 10 failures per 10 minutes per account. This can also be used to lock a known email out for 10 minutes.
- **Known limit:** timestamps come from the employee's PC clock and are trusted. An employee with admin rights can alter the clock or the local file. This is an honest-effort internal tool, not tamper-proof.
- The portal's manager session is an HMAC-signed, HttpOnly cookie (8 h). Login is rate limited per IP in memory (resets on restart; per-instance).

## Upgrading an existing project (migration 002)

For a Supabase project that already has the v1 `schema.sql` (and optionally `seed.sql`) applied, such as `ecyelnymnvmqldkbdkyr`:

1. **Back up** (Dashboard > Database > Backups, or `pg_dump`). The migration is additive and idempotent and keeps all existing data, but back up anyway.
2. In the **SQL editor** paste and run [`supabase/migrations/002_screenshots_retention.sql`](supabase/migrations/002_screenshots_retention.sql). Safe to re-run. You do **not** need to re-run `schema.sql` or `seed.sql`. It: adds columns (`employees.is_admin`, `shift_start`, `shift_end`, `screenshots.size_bytes`), the tables `monitoring_consents`, `screenshot_views`, `holidays`, `leaves`, indexes, new `system_config` keys (only inserted if missing, existing values are never overwritten), AI apps as productive rules, the new functions, and re-defines `agent_login` / `agent_sync` (consent gate, config, batching).
   - It marks the **first manager that has `manager@barm.in`** admin, only if no admin exists yet. To pick someone else: `update employees set is_admin = true where email = 'you@barm.in';`
   - `idle_threshold_seconds` moves from 120 to 300 only if it is still at the old default.
   - If `pg_cron` is available the daily job `myzen-retention` (03:00 IST) is scheduled automatically. If not (Dashboard > Database > Extensions > enable `pg_cron`), re-run the file after enabling it, or use the portal route / script below. The migration never fails because of it.
3. On the portal host set **`CRON_SECRET`** (any long random string) and redeploy/restart the portal (needs the new build).
4. Schedule the Storage cleanup (see *Retention*), for example a daily call to `/api/admin/retention`.
5. Rebuild and redistribute the **desktop agent**. Employees will see the consent screen at next login and screenshots stay paused until they accept. Existing agent tokens keep working.
6. Open the portal as `manager@barm.in` > **Settings** to check the values (screenshot interval, quality, blur, retention, shifts).

Optional demo rows (holidays, 3 sample consents, leaves) are only in `seed.sql`; they are not added by the migration.

## Productivity scoring and app detection (migration 003)

**What was wrong ("Unknown" everywhere on Windows).** The agent read the foreground window with the npm package `active-win`. On Windows `active-win` 7.x needs the native modules `ffi-napi`, `ref-napi`, `ref-wchar-napi` and `ref-struct-di`, which are compiled by *install scripts*. npm 11 blocks install scripts by default (the `npm warn install-scripts ... Run npm install-scripts approve <pkg>` message), and Electron 27 would need a rebuild anyway, so `require('active-win')` threw. The old code caught that once, switched detection off for the rest of the session and wrote app `Unknown` for every sample (category neutral), with idle time stored as `Idle`. It was only a `console.warn`, so nothing in the UI showed it. This is the cause I found by reading the code and the library; I could not run it on your PC, so verify with `cd desktop-agent && npm run diagnose` (it prints which method works and why the others do not).

**The fix.**
- Windows now uses a bundled PowerShell helper (`desktop-agent/src/win/fg.ps1`), no npm native module. It calls `GetForegroundWindow` / `GetWindowThreadProcessId` / `QueryFullProcessImageName` through `Add-Type`, resolves UWP hosts, reads the exe name, app description and window title, and reports `GetLastInputInfo` idle time. Chain: **PowerShell helper, then `active-win`, then none**. The chosen method is logged at startup (`[agent] foreground detection: powershell`), shown in the agent's Settings, and a red/amber banner appears if detection or input counting is unavailable. A failure is never latched: after 6 empty samples it falls to the next method, and with `none` it retries every 10 minutes.
- `active-win` is now an *optional* dependency (macOS/Linux and fallback). If you want it on Windows anyway: `npm run approve-scripts` then `npm rebuild` (runs `npm install-scripts approve ...` for the packages that need it).
- Keystroke and mouse **counts** come from the same helper (`WH_KEYBOARD_LL` / `WH_MOUSE_LL` low-level hooks on a background thread; no admin rights needed). The callbacks only increment counters: key codes and cursor coordinates are never read. Where hooks are blocked the activity falls back to the idle timer.
- Window titles are used only on the PC to classify (for example a Claude or YouTube tab) and are never stored or sent. The consent text says so.

**Rules.** Match by process name (`chrome.exe`, `EXCEL.EXE`, `explorer.exe`...), display name, or window title, case-insensitive. New rule type `title` ("window title contains"). Precedence: website > title > application, longest pattern wins. Productive: Claude, Grok / Grok Bot (apps and claude.ai / grok.com), Google Chrome, Microsoft Excel, plus the existing AI tools. Unproductive: File Explorer and the terminals (`cmd.exe`, `powershell.exe`, `pwsh.exe`, `WindowsTerminal.exe`, Windows Terminal). Two decisions you did not ask for, both editable on the Rules page: the old `Terminal = productive` default is now unproductive (as requested for terminals), and title rules mark YouTube, Facebook, Instagram, Netflix and Reddit tabs unproductive (so a Chrome tab on YouTube does not count as productive just because Chrome is).

**Scoring, per 5-minute bucket (clock-aligned, IST and UTC coincide).** The agent tracks seconds per app, keystroke count, mouse events (clicks + seconds with mouse movement), **scroll-wheel notches** (`scroll_count`, one per 120 units of wheel delta; counts only) and idle seconds.

```
category = (productive x 1 + neutral x 0.5 + unproductive x 0) / tracked seconds      (idle seconds weigh 0)
activity = min(1, (keys + mouse events + scroll notches) / (15 x 5))                  full at 15 input events a minute over the 5 minutes
score    = 100 x category x activity            no input in the bucket => idle bucket, score 0
period % = sum(score x tracked seconds) / sum(tracked seconds)     time-weighted over tracked buckets
```

The weights (`score_weight_productive` 1, `score_weight_neutral` 0.5, `score_weight_unproductive` 0) and the full-activity threshold (`score_full_events_per_min` 15) are `system_config` keys, editable on Settings > Productivity score. They reach agents with the config payload (within 10 minutes or at login) and the portal with the snapshot. Changing them affects new buckets only; stored scores are not recomputed. `tests/score-vectors.json` runs against both implementations (agent JS and portal TS), including custom configs.

**One number everywhere.** The header Productivity %, Today's Summary, Productivity tab, dashboard, reports, `daily_stats.productivity_percentage` and Performance (= (capacity + productivity) / 2) all use that time-weighted average of 5-minute scores; the old productive time / online time ratio is no longer used. With no buckets the portal shows **No data** (never 0%) and says how many hours of 5-minute data a number is based on. Older demo days stand in for days whose buckets were purged by retention and carry a synthesised rollup. Buckets live in `activity_buckets` (unique per employee and `bucket_start`), are sent through `agent_sync` with the anon key only, and `daily_stats` (`score_minutes`, `bucket_minutes`, `keystrokes`, `mouse_events`, `scroll_count`, `productivity_percentage`) is recomputed server-side per IST day. Buckets are deleted with raw activity after `activity_retention_days`.

**Days start at local midnight (IST).** Punch segments and breaks that cross 00:00 are split between the two days in the portal (`lib/workSegments.ts`): yesterday's part goes to yesterday, today's to today, so Timesheet, Attendance and the timeline never credit a whole overnight shift to one day. A punch-in that was never closed is credited to its first day (until midnight, flagged "missing punch-out") and to today (from 00:00, "in progress"), not to every day in between, and Real Time keeps showing the employee as punched in until the punch-out. `daily_stats` rows are keyed by the agent's local date, so 4 Dec gets its own row at the first sync after midnight.

**Old agents.** An agent without scroll counting omits `scroll_count` (stored as 0; its `mouse_events` already included scroll ticks), so its buckets stay valid. Windows detection is the only place that reads the wheel (`desktop-agent/src/win/fg.ps1`, delta magnitude only, never keys or window titles).

### Applying migration 006 (scroll-aware scoring)

Back up, then run [`supabase/migrations/006_scroll_scoring.sql`](supabase/migrations/006_scroll_scoring.sql) in the SQL editor (needs 001 to 004; idempotent). It adds `activity_buckets.scroll_count` and `daily_stats.scroll_count`, inserts the four `score_*` config defaults if missing, re-defines `agent_sync` (scroll count; the legacy productive/online percentage is no longer written) and back-fills `daily_stats.productivity_percentage` from the bucket rollups. It re-declares `agent_sync` from the 003 version, so if you applied a local migration 005 that also changes `agent_sync`, merge the two before running it, then `npm run build:schema`. Redeploy the portal and rebuild the agents. The portal tolerates a database without 006 (it falls back to the old columns and says so in the logs).

**Portal.** Dashboard, Real Time and Reports use the bucket score; User Detail > Productivity has a day picker, a 5-minute timeline coloured by score (grey = idle, red < 40, amber 40-69, green 70+), keystrokes/mouse/scroll per bucket (hover shows keys, mouse, scroll, app and score), top apps and a CSV/Excel export of the day; the Summary and Productivity reports and their exports gained Keystrokes, Mouse events and Scroll notches columns and a formula footnote. `/api/buckets?employee=&from=&to=` is manager-scoped (403 for employees mapped to someone else, at most 14 days). Demo mode has bucket data for the last 14 demo days (16 to 29 Oct 2026, derived from the demo sessions); older demo days carry a synthesised rollup.

### Applying migration 003 to an existing project

1. **Back up**, then run [`supabase/migrations/003_activity_buckets.sql`](supabase/migrations/003_activity_buckets.sql) in the SQL editor. It needs 001 and 002 applied. It is idempotent: it adds the `title` rule type, **updates** the categories of the rules listed above in place (matching type + pattern case-insensitively, custom rules untouched; re-running it resets just those listed patterns), creates `activity_buckets`, adds the four `daily_stats` columns and re-defines `agent_sync` and `run_retention`. No env var changes.
2. Redeploy the **portal** (new `/api/buckets` route and pages).
3. Rebuild and redistribute the **agent**. Agents that are already running keep working with the old build, but their productivity stays "Unknown" until updated. New rules reach running agents within 10 minutes (`CONFIG_REFRESH_SECONDS`) or at next login.
4. On a Windows PC: `cd desktop-agent && npm install && npm run diagnose` should print `Chosen method : powershell`. If PowerShell is locked down (Constrained Language Mode, AppLocker) it reports why and falls back to `active-win`.
5. Optionally re-run `seed.sql` on a demo project to get the demo buckets (`on conflict do nothing`; existing `daily_stats` rows are not overwritten, so use a fresh database for the demo numbers).

## User Detail page (migration 004)

`/user-detail` is modelled on We360's user-detail page (purple/indigo theme, dark mode supported). It is manager-only: a manager sees the employees mapped to them (`employees.manager_id`); an **administrator** (`employees.is_admin`) may additionally read the extras API for, write notes about, and edit settings of any employee. The snapshot (and so the employee switcher) stays limited to mapped employees.

**Header.** Back, avatar, name with an employee switcher, email, team, three scores each with an (i) tooltip showing the formula and the live numbers, a wellness badge with its rule, and a Last Active card (green/grey dot, "X minutes ago", IST timestamp). Colours: green >= 75, amber 50-75, red < 50.

| Score | Formula (this month) |
| --- | --- |
| Productivity % | Average of 5-minute scores (time-weighted over tracked buckets): each score = app category x activity (keys + mouse events + scroll notches); idle blocks score 0. "No data" without buckets. |
| Attendance % | days present / working days x 100. Working days exclude week-offs (org `weekoff_days`, Sunday by default, or the employee's own `week_offs`, e.g. Saturday), holidays and, while `leave_excluded_from_attendance` is true, approved leave. Today counts only once the employee has punched in. |
| Capacity | min(100, online hours / expected hours x 100); expected = completed working days (before today) x shift hours (9 h by default, `saturday_shift_hours` = 7 on Saturdays). |
| Performance | (Capacity + Productivity) / 2. The Performance Summary tab shows the same number. |
| Wellness | Last 14 days. OVERWORKED: average online time > `wellness_overwork_pct` (110) % of shift, or >= `wellness_overtime_days` (3) days with more than `wellness_overtime_hours` (2) h overtime, or no breaks on any day. BURNOUT RISK: overworked in both of the last two weeks, or >= `wellness_weekend_days` (3) week-off/holiday days worked. UNDERUTILIZED: < `wellness_under_pct` (60) %. Otherwise HEALTHY (NO DATA with fewer than 3 days). All thresholds are admin settings under Settings > Working days / Wellness. |

**Tabs.** Overview (performance trend with present/previous week, goal and team-average lines, pin, refresh, CSV and PNG download; weekly timeline, 9am-8pm by default, one bar per 5-minute bucket coloured by activity level with punch-in/out markers and hatched break/offline and manual time; highlights; today's summary; productivity donut; apps and websites; alerts; notes and feedback), Attendance (month heatmap and daily log, export), Task Insights (manual timesheet entries by project), Productivity (daily bars, split, hourly heatmap, keystrokes and mouse counts per hour, top apps), Devices, Screenshots (existing manager-scoped gallery plus a time-of-day filter; blurred images are labelled; every image view is still logged to `screenshot_views`), Performance Summary (monthly table, month over month, team rank and percentile) and Settings. Field Monitoring is shown as "coming soon".

**Extras.** Report CSV / Excel, PDF (the browser's print dialog with a print stylesheet), "Send summary email" (opens your mail client with a pre-filled message; the server sends nothing), notes/feedback and alerts (late today, idle for more than 30 minutes while punched in, low-productivity day, missing punch-out).

### Applying migration 004 to an existing project

1. Back up, then run [`supabase/migrations/004_user_detail.sql`](supabase/migrations/004_user_detail.sql) in the SQL editor (needs 001 to 003; idempotent). It adds `employees.week_offs`, `screenshots_enabled`, `screenshot_interval_minutes`, `productivity_target`, `timesheet_entries.project`, the working-day and wellness `system_config` keys (only if missing), the `devices` table, the `agent_register_device` RPC (anon + agent token, like the rest of the agent API), the `manager_notes` table with RLS, and re-defines `agent_config_payload` so per-employee screenshot overrides reach the agent. A fresh install gets all of this from `schema.sql`.
2. `manager_notes` RLS (for any client that signs in with a Supabase JWT whose `sub` is the employee id): select/insert only for the employee's manager or an admin; delete only for the note's author or an admin; `anon` sees nothing. The portal itself reads and writes with the server-side service key and applies the same rule in code (`lib/userDetail.server.ts`), so the service-role key is still never sent to a browser or an employee PC.
3. Redeploy the portal and rebuild the agent (device reporting). Older agents keep working; their device simply does not appear on the Devices tab.
4. Optional: re-run `seed.sql` on a demo project for devices, notes, project names and 14 days of 5-minute buckets (it is `on conflict do nothing`).

Limits: the per-employee screenshot switch can only turn screenshots **off** (or change the interval); it never overrides the org switch, team list, consent or blur rules. It is enforced in the config the agent receives and in the upload route; metadata-only rows that arrive through `agent_sync` are not gated per employee. IP addresses come from the `x-forwarded-for` header PostgREST sees (null when unavailable). Demo mode shows seeded devices/notes and refuses writes (HTTP 501).

## Retention

| What | Setting (`system_config`) | Default | Removed by |
|---|---|---|---|
| Screenshot images + rows | `screenshot_retention_days` | 30 | portal route / script (images **and** rows) |
| Screenshot rows with no image | same | 30 | SQL `run_retention()` (pg_cron) |
| Raw activity (`activity_sessions`) | `activity_retention_days` | 90 | SQL `run_retention()` |
| Expired agent tokens, old login failures | | | SQL `run_retention()` |

Kept forever: punches, breaks, `daily_stats` (daily summaries), `timesheet_entries`, consents and the screenshot audit log.

SQL cannot reliably delete Storage files, so retention has two halves, and the deletion order is **objects first, then rows** (a failure leaves rows so the next run retries):

- **SQL + pg_cron:** `select run_retention();` deletes old activity, image-less screenshot rows and stale tokens. It is scheduled as job `myzen-retention` at 21:30 UTC when `pg_cron` exists. It is callable only with the service-role key, never by the agent's public key.
- **Portal route (recommended, does everything):**

  ```bash
  curl -X POST -H "x-cron-secret: $CRON_SECRET" https://<your-portal>/api/admin/retention
  ```

  Run it daily from any scheduler (Vercel Cron, GitHub Actions, a server crontab). An admin can also press **Run retention now** on the Settings page. Returns counts of deleted images/rows.
- **Script fallback (server/CI only, service-role key):**

  ```bash
  NEXT_PUBLIC_SUPABASE_URL=https://xxx.supabase.co SUPABASE_SERVICE_ROLE_KEY=... npm run purge:retention -- --dry-run
  NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run purge:retention
  ```

## Consent

On first login, or when `monitoring_policy_version` changes, the agent shows a consent screen (what is and is not collected, screenshots, who sees them, retention). Acceptance is stored in `monitoring_consents` (employee, policy version, time, device) through the token RPC `agent_accept_consent`. Until the employee accepts the current version the agent refuses to punch in, and the server ignores screenshot rows and refuses image uploads (`has_current_consent`). Raising the version (Settings, admin only, "Require everyone to re-accept the monitoring notice") stops tracking on every PC at its next config refresh until they re-accept. Managers see consent status for their team on **Employees**.

## Settings and admin

**Settings** (portal sidebar) shows screenshots (enabled, teams, interval, quality, max width, blur, blur teams), retention days, shift defaults, idle threshold and policy version. Everyone who is a manager can read; only `employees.is_admin = true` can save (checked on the server on every request; values are validated). `manager@barm.in` is the seeded admin. A storage estimate updates as you change the interval and retention.

## Shifts, late/early, overtime, leave

- Shift default **09:00-18:00 IST**, grace **10 min** (Settings: `shift_start`, `shift_end`, `grace_minutes`; per-employee override in `employees.shift_start/shift_end`).
- **Late**: first punch-in of the day after start + grace. **Early out**: last punch-out of a finished day before end - grace. **Overtime**: worked time (punched in minus breaks; manual Log Time entries are not counted) beyond the shift length (end - start). Open days are never flagged early and carry no overtime yet.
- Flags appear on the Dashboard (today and last 7 days), the attendance report, and User Detail.
- **Calendar** page: managers add org-wide holidays and mark leave for their own employees (ranges, Sundays skipped, max 31 days). The attendance report shows Holiday/Leave instead of Absent. Sundays are week-offs.

## Scale for ~50 employees

- New indexes: screenshots by (employee, created/captured), sessions by start (and employee+start), punches and breaks by time, employees by status (plus the existing employee+date indexes).
- Dashboard queries use date windows (62 days for daily data, 14 days for activity). Activity comes from the `portal_activity` RPC as per-day/app roll-ups, so the 1000-row API pages are not exhausted by raw sessions.
- The agent syncs in batches (`agent_sync` inserts rows set-based) and backs off exponentially when offline (30 s doubling to 5 min, `SYNC_MAX_BACKOFF_SECONDS`).
- **Storage estimate** (screenshots, 10-minute interval, ~80 KB each): 50 employees x 8 h x 6/h = 2,400 images/day = **~190 MB/day, ~5.6 GB for 30 days**. Halve it at a 20-minute interval; Settings shows the number for your values. Supabase Free (1 GB) will not hold this; Pro includes 100 GB.
- **Database estimate**: roughly 300 activity logs per employee per day at ~220 bytes = ~3.3 MB/day for 50 people, **~1.35 M rows / ~300 MB at 90 days**, a flat line once retention runs. Punches, daily stats and timesheets add well under 1 MB/day.

## New environment variables

| Variable | Where | Default | Meaning |
|---|---|---|---|
| `CRON_SECRET` | portal | unset | Authorises `POST /api/admin/retention` for schedulers |
| `SCREENSHOT_QUALITY` | agent | org setting (60) | JPEG quality; the env value overrides the org setting on that PC |
| `SCREENSHOT_MAX_WIDTH` | agent | org setting (1280) | Max width in px; overrides the org setting on that PC |
| `SCREENSHOT_MAX_KB` | agent | 80 | Size target per image |
| `SCREENSHOT_BLUR` | agent | false | Blur on the PC (cannot weaken an org-level requirement) |
| `IDLE_THRESHOLD_SECONDS` | agent | 300 | No input for this long counts as idle and triggers "Are you still working?" (live mode: `system_config.idle_threshold_seconds` wins) |
| `AUTO_START` | agent | true when packaged | Start with Windows/macOS login (minimised to tray); `false` disables; also a toggle in agent Settings |
| `SYNC_MAX_BACKOFF_SECONDS` | agent | 300 | Longest wait between retries when offline |
| `CONFIG_REFRESH_SECONDS` | agent | 600 | How often the agent re-reads org config (policy version, intervals, rules) |
| `MONITORING_POLICY_VERSION` | agent (demo mode) | 1 | Policy version in demo mode; live mode uses `system_config` |

Portal-side settings are in the database (Settings page), not env vars.

## Features added in this round

Idle detection with prompt; late/early flags; CSV + Excel export on every report; leave/holiday calendar; "Today" card; productivity rules editor (`/rules`, ChatGPT, Claude, Cursor, Copilot, Gemini, Perplexity and Windsurf are productive by default, manager rows override); agent auto-start and offline queue/reconnect; overtime; search + date-range filters on list pages and a dark-mode toggle; weekly productivity trend on User Detail; plus screenshot compression, blur, consent, retention, audit and the admin Settings page above.

## Bugs found and fixed in this round

See the pull request description for the full list (dashboard tooltip hard-coded "Oct", attendance counted today as absent before punch-in, the 30,000-row snapshot cap would truncate at 50 employees, idle time credited to the previous app, a clock-dependent sync test, the Employees table being squeezed by the add form on laptop widths, and test-double date serialisation).

## Exposing the portal with ngrok

If "grok" in the request meant **ngrok**, this is how to share the portal (not tested here: the sandbox has no ngrok binary or authtoken):

```bash
npm run build && npm start                 # port 3000
ngrok config add-authtoken <your-token>    # once
ngrok http 3000
```

Before you do this: set `SESSION_SECRET`, run in **live** mode, and remove/change the seeded `myzen123` passwords. In demo mode **anyone with the URL can log in with any password.** Tunnel only the portal. Never tunnel the agent's local port (3001).

## Screenshots (manager-only, off by default)

**Flow when enabled** (all of: agent `ENABLE_SCREENSHOTS=true`, `system_config.screenshots_enabled='true'`, employee's team in `system_config.screenshot_teams`):

1. The agent captures one image per interval while punched in and not on break, and queues its metadata for `agent_sync`.
2. If `MYZEN_PORTAL_URL` is set, it uploads the PNG to the portal's `POST /api/agent/screenshot` with its per-employee token. The portal re-checks the org switch and team allowlist, validates size (max 3 MB) and that it really is PNG/JPEG, picks the storage path itself (`<employee_id>/<shot_id>.png`), stores it in the **private** `screenshots` Storage bucket (created by `schema.sql`; no public access, no storage policies) and records it in the `screenshots` table. The agent then deletes its local copy.
3. A manager opens **Screenshots** (or **User Detail > Screenshots**), picks an employee mapped to them and a day, and sees thumbnails. Images are streamed by `GET /api/screenshots/<id>/image`, which checks the session *and* that the owner's `manager_id` is that manager; anything else is a 404. There is no public or guessable URL.

Enable for one team, in the SQL editor:

```sql
update system_config set config_value = 'true' where config_key = 'screenshots_enabled';
update system_config set config_value = '["Engineering"]' where config_key = 'screenshot_teams';  -- or ["*"]
update system_config set config_value = '10' where config_key = 'screenshot_interval_minutes';
```

Then set `ENABLE_SCREENSHOTS=true` and `MYZEN_PORTAL_URL=...` in the agent's `.env`. To switch off: set `screenshots_enabled` back to `false`; the agents stop capturing at their next login/restart and the server immediately refuses uploads and ignores metadata.

**Gates.** A screenshot is taken, uploaded or accepted only if all of these hold: agent `ENABLE_SCREENSHOTS=true`, `screenshots_enabled='true'`, the employee's team is allowed, **and the employee has accepted the current monitoring policy** (see *Consent*). `agent_sync` and the upload route both re-check on the server.

**Compression.** The agent downscales to at most `SCREENSHOT_MAX_WIDTH` (default 1280 px), encodes JPEG at `SCREENSHOT_QUALITY` (default 60) and, if the file is over `SCREENSHOT_MAX_KB` (default 80), lowers quality in steps (down to 30) and then width (down to 320 px) until it fits. Org defaults live in `system_config` (`screenshot_quality`, `screenshot_max_width`) and are sent to agents at login and every 10 minutes. Non-images are refused (fail closed).

**Blur.** `screenshot_blur = 'on'` blurs every image on the PC before upload; `screenshot_blur_teams` (JSON array, `*` = all) blurs for listed departments only. The agent's `SCREENSHOT_BLUR=true` can add blur but never weaken the org setting. The upload route returns 409 if blur is required and the image is not marked blurred (`X-Blurred: 1`), and stores the `blurred` flag.

**Audit log.** Every time a manager's browser loads a thumbnail or opens a screenshot full-size, the image route writes a row to `screenshot_views` (manager, screenshot, time, `list` or `open`) *before* it serves the bytes; if logging fails the image is not served. Rows have no foreign key, so the audit survives retention deletes. The Screenshots page shows the manager their **own** views (`GET /api/audit`); nobody can read another manager's log through the portal.

Still not exercised here: real capture on Windows/macOS (`screenshot-desktop`; tests use a fake capturer) and Supabase's real Storage service. Images pass through the portal server on upload, so run it behind HTTPS. If the PC cannot reach the portal the image waits locally (7 days max).

## Reports

Reports page: Summary, Attendance, Timesheet, Productivity, Apps & URLs, each with a date range (presets), a search box, and **CSV and Excel (.xlsx)** download of exactly what is on screen. CSV cells starting with `=`, `+`, `-`, `@` are neutralised; the .xlsx writer stores everything as text/number cells and never writes formulas. Attendance shows Present / Absent / Holiday / Leave / week-off (Sunday), late and early-out flags, and overtime. Today without a punch-in is not counted absent yet. Analytics is a placeholder page.

## Privacy

- **No keystroke content, ever.** The agent reads the foreground app name, the site host (not path or query), the OS idle timer, and **counts** of keystrokes and mouse events per 5 minutes (never which keys, never cursor positions). The window title is read on the PC only to classify the app and is never stored or sent.
- Monitoring happens only while punched in and not on break.
- **Screenshots are OFF by default** and need the org switch, the team allowlist, the agent flag and a recorded employee consent (see *Screenshots*). Images are compressed, optionally blurred on the PC, stored in a private bucket, deleted after `screenshot_retention_days`, and every manager view is audit-logged.
- Raw per-app activity is deleted after `activity_retention_days` (default 90); daily summaries, punches and timesheets are kept.
- Employees should be told what is collected. Check local labour/privacy requirements (e.g. India's DPDP Act) before rollout.

## Known limitations and next steps

- Portal live mode loads 62 days of attendance/stats and 14 days of activity, the latter pre-aggregated in SQL (`portal_activity`: one row per employee/day/app/site instead of raw sessions), so a 50-person snapshot stays small. The dashboard polls every 30 s while the tab is visible.
- Managers are scoped by a single `manager_id` per employee. The `is_admin` flag only gates org-level settings and the retention button; admins do not see other managers' employees. No password-reset UI.
- Per-employee shift, week-offs, screenshot switch/interval and productivity target are edited on User Detail > Settings; the org defaults are on the Settings page.
- Real-time = polling, not Supabase Realtime.
- **Not yet verified against a real Supabase project.** `npm run e2e` runs the real SQL in an in-process Postgres (PGlite) behind a small PostgREST/Storage test double, with the built portal and the real agent core. It does not exercise Supabase's real Storage service, Auth or RLS-with-JWT, so run the schema in a scratch project first.
- Next: device-bound agent tokens, server-side time validation, a password-reset UI, real-device testing of capture, idle prompt and auto-start on Windows.

## Layout

```
app/                 Next.js routes ((portal)/ pages, api/login|logout|snapshot)
components/          Sidebar, SnapshotProvider
lib/                 data.server.ts (Supabase or demo), derive.ts (metrics), session.ts, csv.ts, demoData.json
middleware.ts        redirects unauthenticated users to the login page
supabase/            schema.sql, seed.sql, data/*.csv
scripts/generate-seed.mjs   rebuilds seed.sql + demoData.json from the CSVs (npm run seed)
scripts/build-schema.mjs    builds schema.sql from supabase/migrations (npm run build:schema / check:schema)
scripts/purge-retention.mjs retention fallback (service role; deletes Storage objects + rows)
supabase/migrations/        001_initial.sql, 002_screenshots_retention.sql, 003_activity_buckets.sql, 004_user_detail.sql (all idempotent)
tests/               e2e test (npm run e2e) + PGlite-backed Supabase test double
desktop-agent/       Electron/Node agent + tests
```
