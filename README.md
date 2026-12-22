<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/dist/titippc-symbol-mono-d8b46a.svg">
    <img src="branding/dist/titippc-symbol-black.svg" alt="TitipPC logo" width="96">
  </picture>
</p>

# TitipPC

Screen time, app activity and schedule limits for the local accounts of a shared Windows 10/11 PC. The admin hands the family PC over ("titip") to TitipPC: daily allowances and allowed hours per child, quiet in-session notices, requests answered on the web or in Telegram, an embedded web dashboard with an app timeline and an authenticator sign-in code, a floating countdown widget, a small Windows app for first-run setup, and an optional VPS with passkeys and a family chat. Forked from [`robertpin/WindowsParentalControl`](https://github.com/robertpin/WindowsParentalControl).

- [Install](#install) · [Upgrade from 2.x](#upgrade-from-2x) · [VPS](#12-vps-access-passkeys-and-phone-linking) · [Build from source](#building-from-source)

---

## Install

1. Download `TitipPCSetup.exe` from the [latest release](https://github.com/DarkTama/TitipPC/releases/latest).
2. Run it as an administrator on the PC the children use. It needs 64-bit Windows 10 or 11 and nothing else: the .NET runtime is inside the program files.
3. Open **TitipPC** (the setup app). The wizard asks for the child accounts, a base schedule, Telegram (optional) and the authenticator sign-in code (required).
4. Manage everything afterwards on the web dashboard: `http://localhost:5050/` on the PC, or `http://<PC address>:5050/` on the home network.

Children need standard (non-administrator) Windows accounts. An administrator account is never limited.

## Upgrade from 2.x

Version 2.x was called "Parental Control"; 3.0 is TitipPC. Run `TitipPCSetup.exe` on top of it, or use the update button of the 2.x dashboard. Do **not** uninstall 2.x first: its uninstaller deletes its data folder.

What happens:

1. The installer checks for free disk space (the size of the old data plus 500 MB). Too little: it stops and nothing changes.
2. It stops the old service and programs and installs TitipPC in `C:\Program Files\TitipPC`.
3. It **copies** the data from `C:\ProgramData\ParentalControl` to `C:\ProgramData\TitipPC` (database, screen captures, settings, the VPS pairing), then checks the copy: database integrity, row count of every table, number and size of the captures. The old folder is only read.
4. It starts the new service and waits until it answers. Only then are the old service, startup entry, firewall rule, shortcuts, uninstall entry and program files removed. Each child's widget and theme choices are copied the first time the new Agent or setup app starts for them.

**The old data is kept for 30 days.** TitipPC deletes `C:\ProgramData\ParentalControl` once 30 days have passed since the move *and* the service has started on at least 7 different days. It keeps the folder if the old version has been installed again.

**If the upgrade fails**, the installer removes the new service and the copy it made and starts the old version again. Nothing is lost. Run by hand, it says so on its last page; an update started from the dashboard is silent, so there the sign is that the dashboard still shows version 2.x. The reason is in the logs in `C:\Windows\Logs\TitipPC`; you can run the installer again.

While the move runs (normally a few minutes) no time limit is enforced, as during any update.

**Going back within the 30 days:** uninstall TitipPC, then run the 2.1.0 installer; it finds its old data folder. Usage recorded after the move is not in it, and uninstalling TitipPC deletes `C:\ProgramData\TitipPC`.

Phones and the installed web app do not need to be linked again. Android updates the app's name and icon by itself, sometimes days later; an iPhone keeps the old name and icon until the app is added to the Home Screen again. An authenticator app keeps showing the old label for the same code, which stays valid. Windows Firewall or antivirus may ask about, or scan, the new program files.

---

## Key Features

### 1. 7-Day Weekly Schedule Matrix, Sparse Overrides & Curfew Clamping
- **Baseline Limits & Sparse Overrides**: Default quotas and curfew windows are defined once per user. Specific weekdays only store overrides when explicitly marked as custom (`IsCustom = true`), keeping database footprint lean and clean.
- **Quick Presets**: 1-click presets for **School Days (Mon–Fri)**, **Weekend (Sat–Sun)**, or **Reset to Baseline** on the Web Admin schedule editor.
- **Curfew Countdown Clamping**: Widget and user portal timers automatically count down to `Math.Min(dailyRemaining, curfewRemaining)`, visually warning users when curfew arrives before daily quota runs out.
### 2. In-Session Notice Cards, Countdown Warnings & Curfew Alerts
- The service sends every notice to the session Agent, which shows it as a small card in the bottom-right corner that does not take focus, so a game or a typed sentence is never interrupted. If the Agent is not running, the service starts it first.
- **Sign-in card**: "Halo, <name> · sisa 29 menit sampai 19.19", with the same number as the widget (the smaller of today's allowance and the time to the end of today's window).
- Countdown warnings at configurable intervals (default: 15m, 5m, 1m) before the PC locks, and dedicated **curfew warnings** when the window ends before the allowance does.
- A sign-in outside the window or with no time left shows a red card for a few seconds, then signs off.
- Every card plays a sound: a soft one for chat, the Windows "exclamation" sound for time warnings.
- The native Win32 `WTSSendMessageW` box is used only as a fallback, when a sign-off is waiting and no Agent picks the notice up within 10 seconds.

### 3. Remote Grace Time Requests via Telegram Bot
- Restricted user chooses "Ask for extra time" ("Minta tambahan waktu") in the tray or on the floating widget, or visits `http://localhost:5050/request`.
- Selects extension (+15m, +30m, +1h) and enters an optional justification.
- Configurable daily request quota per user (default: 1 submission per calendar day; customizable or disableable on the Web Admin settings tab).
- **Offline-Safe**: Request form verifies internet connectivity and disables submission if the home PC is offline.
- Sends an interactive alert to your private Telegram chat with dynamic 1-tap buttons scaling to the requested minutes (e.g. `[Approve 60m]`, `[Approve 30m]`, `[Approve 15m]`, `[Decline]`).
- **Interactive Decline Feedback Loop**: Declining offers 1-tap preset reasons in the child's language (homework, bedtime, meal time, broken rule, or no reason), the same as on the Web Admin, or your own text through a 3-minute text reply window. The decline reason is immediately dispatched to the child's desktop as an in-session toast notification and pinned on their `/request` portal.
- Approval immediately credits bonus minutes to today's usage without altering baseline limits and displays an instant notification on the user's screen.

### 4. Embedded Web Admin & ActivityWatch Visual Telemetry
- The main control panel: schedules, presets, one-day exceptions, extra time, requests, notifications, the messages shown to the child, the child's language and updates are all managed here.
- Embedded Kestrel web host at `http://0.0.0.0:5050` accessible over LAN or Tailscale VPN. The installer opens TCP 5050 in Windows Firewall for **Private** networks only.
- Protected by RFC 6238 Authenticator TOTP (Google Authenticator, Microsoft Authenticator, 1Password) with constant-time equality checks and setup QR code generator.
- **ActivityWatch-Style Dashboard**:
  - **Hourly timeline**: stacked bars per child (all children) or per app (one child: the top 5 plus "Lainnya"), with a minute axis and the details of a bar on hover, tap or keyboard focus. For one child on one day the allowed hours are shaded. Today has a "now" line, and a lane above the bars shows each session from sign-in to sign-out.
  - **Live App Pulse**: Real-time foreground app indicator displaying active window titles and process names.
  - **Filters & Date Presets**: Quick filters for all restricted users, today, yesterday, last 7 days, and last 30 days.
  - **Ranked Process Table & Stacked Share Bar**: Visual distribution of app usage time (e.g., `RobloxPlayerBeta.exe`, `chrome.exe`).
  - **Frequently Used Apps**: per child, every app of the last 30 days with its 7-day total, 30-day total and last used date, to help decide what to uninstall. It counts the foreground window only (sampled every 20 s): a game left open and idle counts, a program running in the background does not.
  - **Two panels on a desktop** (1200 px and wider): the apps on the left (top 8, "Tampilkan semua" for the rest) and a scrollable events list on the right. On a narrower screen they stack.
  - **Real app names**: apps show the name from the exe file (for example "Roblox" instead of `RobloxPlayerBeta.exe`). The family chat window is "Chat Keluarga". TitipPC's own programs are never counted as usage.
- **Remote Session Management**: 1-click bonus grants, emergency force logoffs, or remote session locking with custom warning messages and 15-second countdowns.

### 5. Floating Desktop Countdown Widget & Tray Agent
- **Floating Countdown Widget**:
  - Frameless widget showing a live HH:MM:SS countdown, the locked state, and the allowed hours.
  - Follows the Windows light/dark theme (or a manual choice) and the child language set on the web.
  - Draggable with position persistence across reboots.
  - Double-click or tray click to toggle visibility.
  - **Adaptive Fullscreen & Multi-Monitor Docking**: Automatically detects foreground fullscreen games and applications, docking cleanly to configurable corner presets (`TopRight`, `TopLeft`, `BottomRight`, `BottomLeft`) or collapsing to a mini pill mode.
  - Configurable monitor targeting and interactive visual corner preview in Settings, persisted per-user in `%LOCALAPPDATA%\TitipPC\widget.json` without requiring administrator elevation.
- **Session Tray Agent (`TitipPC.Agent.exe`)**:
  - Native WPF message loop running in standard user sessions without dispatcher lag.
  - Samples `GetForegroundWindow()` every 20s and posts telemetry to the service API.
  - Automatic admin bypass (exits immediately if run under an elevated Administrator account).

### 6. Anti-Bypass, Session Tracking & Auto-Heal Architecture
- **Non-Destructive Enforced Workstation Lock**: When daily quotas or curfew limits expire, the service enforces a workstation lock (`WTSDisconnectSession`) rather than a destructive logoff (`WTSLogoffSession`), preserving open documents, school work, and game state safely in memory.
- **Enforcement on Unlock**: Re-evaluates curfew and daily quota immediately upon unlock (`SessionUnlock`, `ConsoleConnect`, `RemoteConnect`). If expired while locked, displays an unskippable 5-second modal warning and immediately re-locks the desktop.
- **Monotonic Clock Tampering Watchdog**: `UsageMonitorWorker` continuously compares monotonic CPU uptime (`Environment.TickCount64`) against wall-clock time (`DateTime.UtcNow`). Detected clock rollbacks or advances > 60s trigger security audit events, instant session lock, and Telegram alerts.
- **Disconnected Session Monitoring**: Captures `WTSDisconnected` sessions across fast user switching and lock screens; service maintains state without accumulating usage during lock.
- **LocalSystem Agent Auto-Spawner**: Service uses `WTSQueryUserToken`, `DuplicateTokenEx`, and `CreateProcessAsUserW` targeting `winsta0\default` to spawn or revive `TitipPC.Agent.exe` on service startup, user unlock, and monitor ticks (recovers automatically even if killed via Task Manager or during upgrades).
- **Non-Destructive Installer Upgrades**: Inno Setup installer stops the service, updates files, and restarts without deleting the service registration, eliminating Windows error 1072 (`ERROR_SERVICE_MARKED_FOR_DELETE`).

### 7. Silent Screen Capture & Web Admin Watch Mode
- **Completely Silent GDI Capture**: The session agent captures the full virtual desktop (`SystemInformation.VirtualScreen`) covering all monitors in-memory using native GDI without triggering camera sounds, system toasts, clipboard changes, or window flashes.
- **Single-Shot & 10s Watch Mode**: Admins can capture a single snapshot on-demand or toggle 10-second Watch Mode with live viewport preview, thumbnail strip of recent captures, and full-resolution click-to-zoom lightbox modal.
- **Guarded Execution**: Rejects capture requests if the user session is locked or disconnected, avoiding blank/black screen storage.
- **Mobile Telegram Integration**: Capture desktop on-the-go via `/capture [username]`, check real-time status with `/status`, or send any Web Admin capture directly to Telegram with 1 click.
- **Dynamic Telegram Approval Buttons**: Grace request approval keyboards dynamically scale to match requested minutes (e.g., offering `[Approve 60m]`, `[Approve 30m]`, `[Approve 15m]`, `[Decline]`).
- **Storage Auto-Pruning**: JPEGs downscaled to 1920px max width (quality 70, ~150–250 KB) stored in `%ProgramData%\TitipPC\captures\` with automatic rolling pruning (7-day retention + 500 MB hard storage cap).


### 8. Transparent User Portal ("Jadwal Main") & In-Place GitHub Updater
- **"Jadwal Main" Segmented Day Strip**: Children visiting `http://localhost:5050/request` see a modern 7-day segmented strip with active day indicators, remaining quota, curfew windows, and pinned rejection notices so expectations are clear without exposing admin settings.
- **Touch-Responsive Mobile UI**: Web Admin and User Portal feature touch-friendly horizontal table scrolling and responsive card layouts tailored for phones and tablets.
- **Built-in GitHub Releases Updater**: The Web Admin checks `DarkTama/TitipPC` for new releases, displays changelogs, downloads `TitipPCSetup.exe`, and performs automated silent upgrades with service restart.

### 9. Schedule Exceptions & Advance Change Requests
- **Self-Contained Single-Day Overrides**: Grant temporary quota or curfew exceptions for holidays, sick days, or exam weeks without modifying baseline 7-day schedules.
- **Independent Schema**: Stored in `schedule_exceptions` with fully copied boundary fields to prevent baseline schedule drift.
- **Advance Requests by Children**: Children can submit advance schedule change requests directly from the `/request` portal.
- **Month Calendar**: The Web Admin schedule tab shows what applies on each date of the month (Monday first). Exceptions are gold, a school holiday is one band, and tapping a date changes or removes its exception. On a phone the days carry a dot and the details appear below the grid. The standard week sits under the calendar.
- **Presets**: "Today until…" (also raises today's allowance so the child can really use the PC until then), "Day off tomorrow" (the child's Saturday schedule) and a school holiday range of up to 92 days, listed and removed as one row.
- **Overlap Highlight**: The weekly schedule editor shows where a child's window overlaps another child's.

### 10. Interactive Session Prompts & Multi-Monitor Desktop Delivery
- **Bi-Directional Interactive Communication**: Administrators can dispatch messages into active desktop sessions from both Web Admin and Telegram bot (`/ask [user] [message]`).
- **Targeted Multi-Monitor Presentation**: Dialog can target Monitor 1, Monitor 2, or automatically follow the user's active foreground application display, automatically clamping to the primary screen if disconnected.
- **Urgency Levels & Audible Alerts**: Messages support `Normal` or `Urgent` priority (triggering system exclamation chime and high-contrast red styling).
- **Progressive Child Response UX**: Quick 1-tap `[ Ya / Siap ]` confirmation, or expand `[ Tidak ]` with customizable preset chips (`"Sebentar lagi selesai game"`, `"Sedang tugas sekolah"`, `"Oke, segera logout"`) and custom text notes.
- **Turnaround Timing & Parent Adjudication**: Telegram card reports response with turnaround duration (e.g. *"Dijawab dalam 14 detik"*), plus inline adjudication buttons: `[+15m]`, `[+30m]`, `[🔒 Kunci PC]`.
- **Durable Offline Telegram Notification Queue**: Captures immutable timestamps on cold boot or host network disconnection, draining queued alerts when network restores and displaying deferred dispatch tags (`• Waktu: 08:00:12 (Terkirim tertunda: 08:45:00)`), eliminating timestamp drift.

### 11. Turns Between Siblings
- **Asking**: A child opens `http://<PC address>:5050/request` on a phone on the home network, picks their name ("Saya:", remembered on that phone) and asks on the **Minta giliran** tab. No internet is needed, and turns do not count against the daily request limit.
- **Answer on the PC**: The child using the PC gets a popup with "5 more minutes", "15 more minutes" or "Not now", with 5 minutes to answer. When it is the asking child's time slot (their window started later, or the other child has no time left), there is no choice: only a wrap-up countdown (default 10 minutes, adjustable on the web).
- **Parent Decides**: "Not now" or no answer goes to the parent, on the Web Admin home page and Telegram. The first decision wins. After a "no", that child cannot ask again for 15 minutes.
- **Hand-over**: The screen locks (programs stay open) and the first child is held out until the other one has been away from the PC for 10 minutes, runs out of time, or the parent lets them back in. Turns do not block Windows' own "Switch user" for a child inside their own window.

### 12. VPS Access, Passkeys and Phone Linking
An optional small server on a VPS (`server/`, one static Go binary with SQLite) is the single HTTPS front door, so the web admin and the child portal work from outside the home without opening any port on the home router.

- **How it connects**: the PC opens one outbound WebSocket (the *tunnel*) to the VPS. The VPS passes allow-listed requests (`/`, `/admin`, `/api/admin/`, `/assets/`, `/request`, `/api/request`, `/api/turn`) down the tunnel; the service replays them to its own web host on loopback and keeps being the source of truth for every rule and screen. `/api/agent/` is never forwardable.
- **Parent sign-in**: passkeys (fingerprint or Windows Hello), enrolled from a single-use 10-minute link made on the VPS (`pcserver admin-invite`) or from the web admin. A session lasts 12 hours, or 30 days with "Ingat perangkat ini". A passkey session through the VPS is admin even when the authenticator code (TOTP) is off; the LAN keeps its TOTP rules.
- **Linking a child's phone**: on the PC the child opens the Agent and chooses "Hubungkan HP". A QR (valid 2 minutes, single use) is scanned by the phone; the phone gets a device key bound to that one child. Each child has one active phone (see section 13). Through the VPS the portal always acts for the linked child: `?user=` and a username in the body are ignored. The parent sees and revokes phones in Pengaturan, and gets a Telegram message when one links.
- **What the VPS can do**: authenticate (passkeys and phone keys), serve its own pages (login, enrol, link, "PC sedang mati"), keep presence, and hold the **offline queue**. **What it cannot do**: it never decides a rule, never grants time, never talks to Windows, and stores no child data except the child's SID, name, device keys (hashed) and queued asks.
- **Offline queue**: when the PC is off, a linked child can leave a time request and a schedule change request (one of each waiting per child, at most 20 per PC, kept 24 hours; a time request is also dropped when the day changes). When the PC is back the VPS delivers it once; the service turns it into an ordinary request through the same rules as a live one, remembers its sequence number, and acknowledges. A tunnel that dies between create and ack does not create it twice.
- **LAN fallback**: `http://<PC IP>:5050/` works as before, with the authenticator code if it is on. LAN admin sessions are now stored in the database (12 hours, 30 days with "Ingat perangkat ini", 5 wrong codes per 5 minutes per address). Requests that carry the tunnel headers from the LAN are ignored. The data folder is closed to standard users (the Agent only reads its own `%LocalAppData%` and talks HTTP).
- **Deploy**: Indonesian beginner guide in [`server/deploy/README.md`](server/deploy/README.md). The recommended way is Dokploy with the image `ghcr.io/darktama/titippc-server`; the alternative is the binary with systemd (autocert, or behind Caddy/nginx; daily backup; update script with rollback), built with `pwsh server/scripts/build.ps1`. Domains in the docs are placeholders (`pc.example.com`). A 2.x PC works with a 3.0 server and the other way round, so the two can be updated in any order.

### 13. Family Chat, Mandatory Phone Link and the PWA
The VPS also serves a small chat app for the family (a PWA: it installs from the browser, no store). It is installed under the name TitipPC and keeps working with the home PC off.

- **Turning it on**: the chat is on by default. Its own section in Pengaturan on the dashboard switches it off, which really closes it. The dashboard is the parent's home: `/` sends a parent to `/admin` while the PC is online and to `/chat` while it is off. A linked child lands on one app at `/` with bottom tabs (Waktu, Keluarga and Chat), and the old `/request` page redirects there (its API keeps working).
- **Who talks to whom**: one family group ("Keluarga"), one direct chat between the parent and each child, and one private chat between each pair of children. A child never sees a chat they are not in, over REST or WebSocket: it answers 404, and an image of another conversation answers 404 too. The parent can read the children's chats with each other as a hidden *observer*: they cannot post there, get no push or unread count from it, and the children do not see them in the member list.
- **Messages**: text and emoji up to 2000 characters, replies, "Dibaca" receipts (in the group "n/m"), photos. A photo is compressed on the phone (longest side 2048 px, at most 1.5 MiB, metadata removed) and checked again on the server. A photo can be picked, pasted or dropped; it waits in a preview above the input, where a caption can be added, until Send. Animated GIFs are sent as they are (longest side 1024 px, 300 frames, metadata removed); Pengaturan switches them on or off and sets the size limit (2, 5 or 10 MiB, default 5). A parent can delete any message (a tombstone stays); a child can delete their own within 15 minutes.
- **Online and last seen**: a green dot and "online" while a person has the chat visible and focused, otherwise "terakhir dilihat". The parent also sees "di PC" for a child who is on the PC. Children see each other's status; they never see the parent as the hidden observer of their private chat.
- **Status strip**: the chat says when the connection to the server is lost and when the PC is off.
- **PC off**: a dashboard page, also one that is already open, moves to the "PC sedang mati" page, which has a button to the chat and returns to the dashboard when the PC is back.
- **Urgency levels** (parent only): Biasa, **Penting** and **Mendesak**. Penting and Mendesak also pop up on the child's PC with answer options; the answer goes back into the chat, and is shown on the dashboard and mirrored to Telegram.
- **Cards**: a request for extra time, a schedule change, a turn between siblings or a second phone appears as a card in the child's direct chat. There is one schedule flow, "Minta ubah jadwal": tap a day, choose Libur or Atur jam (prefilled hours with -15/+15 steps), check the summary, and send; the reason is optional. The parent approves, approves partly (for example 15 of 30 minutes), or declines with a quick reason. The PC remains the source of truth: it applies the decision and sends the card its real state, so a decision made in Telegram or on the PC web updates the open card, and two taps grant once. A request sent while the PC is off shows "Dikirim saat PC menyala" and becomes a normal pending card, once, when the PC is back.
- **Time and schedule**: a child sees their own remaining time, today's window and the week, counting down only while the PC is online and the last snapshot is under 2 minutes old; otherwise it says "per HH:mm". A parent sees every child and who is on the PC now, and has quick actions (+15, -15, lock, pop-up message) that are disabled with "PC mati" while the PC is off.
- **Offline outbox**: messages and asks written without a connection wait on the phone (50 items, 10 images), keep their order, show a clock until they are acknowledged and are sent once even if the answer is lost. An ask older than 24 hours is dropped with a notice. The outbox is cleared on sign-out, revoke and PIN lock.
- **Mandatory phone link** (per child in Pengaturan: Required, the default; Remind; Off). A child in Required mode has 15 minutes of PC time a day until their phone is linked (the time on the link window itself is not charged). The "Hubungkan HP" window opens by itself after sign-in; when the 15 minutes are used a full-screen QR covers the screen, and a child who leaves it alone for 3 minutes is signed off. Linking closes the cover at once and the rest of the normal quota is available. This is not the "limit reached" lock. If the VPS cannot be reached, no cap applies, and the PC logs a `LINK_SKIPPED_VPS_DOWN` event (once a day). Remind shows the window with "Nanti" (until tomorrow); Off shows nothing.
- **One phone per child**: a second phone waits for approval on a card; approving it signs the old phone out in the same step, declining keeps the old one. A parent can also make a link for a child who is signed off (valid 10 minutes). A phone shared by several people can have a PIN (4 to 6 digits, 5 wrong tries lock it for 15 minutes, idle for 30 minutes asks again).
- **Install (PWA)**: Android Chrome shows "Pasang aplikasi"; right after linking, the button opens the native install dialog in one tap. On an iPhone the unlinked page shows Share, then Add to Home Screen *before* the scan control, because linking continues inside the installed app (scan the QR or type the 6-digit code there). The service worker caches only the app shell: never `/api/`, `/auth/`, a photo or any non-GET request, so with no connection the app opens with "Tidak ada koneksi" and shows no cached chat data.
- **Push**: Web Push with VAPID keys kept in the VPS database (a restored backup keeps every subscription valid). The notification shows the sender and the first words, and every one plays a sound and vibrates, also when it replaces an earlier one. A thread counts as seen only while its page is visible *and* focused; messages within 10 seconds become one ("3 pesan baru"); a request card for a parent always goes through. An open chat page plays its own short chime, which the "Suara pesan" switch turns off. Children's quiet hours default to 21:30-06:30 (admin messages then make no push). "Sembunyikan isi" hides the text on one device. iPhone push works from the installed app only and is best effort.
- **On the PC**: the Agent's tray and widget have "Obrolan" and "Permintaan". They open the same pages in an app-style window with the identity of the Windows session: the Agent asks the service (`/api/agent/chat/open`), which asks the VPS for a single-use 60-second token for the owner of that connection only (a name or SID in the request is ignored), and the page trades it for a 12-hour cookie. No name picker; a sibling signed in on the same PC gets their own identity. Each child has one PC chat session. It gets no web push: new messages arrive as a quiet Agent card (`chat.notice`, skipped during quiet hours or while the chat window is open). The PC menu shows only what makes sense at the PC: no turn asks, no extra time and no "install app". The tray icon shows a dot for unread messages. The old LAN `/request` page has no "Saya:" picker any more; from a LAN phone with no link it explains how to link.
- **VPS health alerts**: the PC checks the VPS every minute (`/healthz?deep=1`, also counting the tunnel). After `vps_alert_minutes` (default 5, 0 turns it off) of failure it sends one Telegram message, and one more with the length when the VPS is back. No internet on the PC means no blame on the VPS; a restart mid-outage keeps the state.
- **What the VPS stores**: person names and the child's SID, conversations and message text, photo files and their thumbnails, read marks, request and link cards, the latest PC snapshot (remaining time and today's window per child, no screen captures, no app lists), push subscriptions (endpoint and keys), PIN hashes, device keys (hashed) and the settings (retention, day-off template, chat on/off). It never stores Windows passwords or decides a rule.
- **Retention**: messages are kept 3 months by default (1, 2, 3, 6 or 12 in Pengaturan, which first shows how many messages and photos a new value would delete). Photos can be kept shorter than the messages (1 week, 2 weeks, 1 month or 3 months); a removed photo leaves a placeholder in the chat. The parent can also clear the history by hand. A job runs daily at `PCS_RETENTION_TIME` (default 03:40), deletes in batches, can be stopped and re-run, and never touches persons, devices or passkeys. Photos live in the data folder (`chat/img`) and are **not** in the daily backup copy. Pengaturan shows the disk bar and the chat's size; uploads are refused when less than 10% of the disk is free.
- **Dashboard Pengaturan**: one tab per group, and the tab is part of the address, so a reload or a link opens the right one. A linked phone can also be revoked from Beranda.
- **Deploy notes** (new variables, volume size, disk encryption, rotating push keys): `server/deploy/README.md`, section D.13. Images are built by GitHub Actions and run by Dokploy, as before.

## Architecture
```
                               +-----------------------------+
                               |     Admin Mobile / Laptop   |
                               |    (Tailscale / Telegram)   |
                               +--------------+--------------+
                                              |
                     +------------------------+------------------------+
                     | (Telegram Bot API)                              | (Web Admin :5050 + TOTP)
                     v                                                 v
+-------------------------------------------------------------------------------+
| TitipPC.Service (Windows Service as LocalSystem, Session 0)                   |
|                                                                               |
|  - UsageMonitorWorker (60s tick, curfew warnings, agent watchdog, lock)       |
|  - SessionTracker (tracks active/disconnected sessions, unlock verification)  |
|  - AgentSpawner (WTSQueryUserToken + CreateProcessAsUserW into winsta0\default)|
|  - TelegramWorker (polls callback queries, grants bonus minutes)              |
|  - WebServerHost (Kestrel :5050 — /request portal, /admin ActivityWatch UI)   |
+------------------------------------+------------------------------------------+
                                     |
                                     | (Shared SQLite via WAL)
                                     v
+-------------------------------------------------------------------------------+
| TitipPC.Core                                                                  |
|  - Database: C:\ProgramData\TitipPC\data.db (ACL: SYSTEM & Admins)            |
|  - Repositories: Users, Limits, Schedules, Usage, GraceRequests, AppUsage, Captures|
|  - Security: TotpService (RFC 6238 Base32 + QR PNG + constant-time verify)    |
|  - Platform: SessionManager & NativeMethods (WTSSendMessage, WTSDisconnect)   |
+------------------------------------+------------------------------------------+
               ^                     ^                     ^
               |                     |                     |
+----------------------------+               +----------------------------+
| TitipPC.Admin              |               | TitipPC.Agent              |
| (Windows setup and status) |               | (Session Tray & Widget)    |
|                            |               |                            |
| - First-run setup wizard   |               | - Floating Countdown Widget|
| - Service status           |               |   (Adaptive Fullscreen)    |
| - Web address & QR code    |               | - Live Tray Countdown      |
| - Sign-in code (TOTP)      |               | - 1-Click Request Launcher |
| - Telegram connection      |               | - Foreground App Telemetry |
|                            |               | - Silent Screen Capture    |
|                            |               | - Decline Toast Receiver   |
+----------------------------+               +-------------+--------------+
                                                           |
                                                           v
                                        +---------------------------------------+
                                        | Restricted User Desktop (winsta0)     |
                                        | - Quiet notice cards (Agent)          |
                                        | - Floating HH:MM:SS Countdown Widget  |
                                        | - Browser Request Portal (/request)   |
                                        +---------------------------------------+
```

### VPS and tunnel (optional)
```
Phone / laptop --HTTPS--> pcserver (VPS: passkeys, devices, offline queue)
                                 ^
                                 | one outbound WebSocket (wss) opened by the PC, pinged every 20 s
                                 v
TitipPC.Service  --loopback replay-->  WebServerHost (:5050)  (identity attached by the service itself)
```
With chat on, the VPS also serves `/chat`, `/pc`, `/ws/chat`, `/api/chat/` and `/api/fam/` by itself; none of them is ever forwarded down the tunnel. The PC sends it a snapshot (`fam.snapshot`), card changes (`fam.card.upsert`) and settings (`fam.settings.set`), and asks it for a Windows-session token (`fam.session.create`); the VPS tells the PC the unread count (`fam.unread`).

---

## Technology Stack

| Layer | Technologies & Frameworks | Description |
| :--- | :--- | :--- |
| **Language & Runtime** | **C# 12**, **.NET 8.0 Windows** (`net8.0-windows`) | High-performance modern managed runtime targeting Windows 10/11 x64 with full native API access. |
| **Windows Service** | **Microsoft.Extensions.Hosting**, `BackgroundService` | Session 0 background daemon running as `NT AUTHORITY\LocalSystem` with resilient worker loops. |
| **Web Server & API** | **ASP.NET Core Kestrel** (Embedded) | In-process HTTP server on `0.0.0.0:5050`, serving responsive HTML5 dashboards, REST endpoints and polling. |
| **Desktop Setup App** | **WPF**, **CommunityToolkit.Mvvm** | First-run setup wizard and a status page. Day-to-day management is on the Web Admin. |
| **Session Agent & Widget** | **WPF**, Win32 Tray Context | Per-session tray app and frameless floating countdown widget with corner docking. Shares colour tokens, strings and control styles with the setup app (`src/Shared/`). |
| **Native Interop (P/Invoke)** | `wtsapi32.dll`, `user32.dll`, `advapi32.dll`, `kernel32.dll`, `shell32.dll` | Direct Win32 integration: `WTSSendMessageW`, `WTSDisconnectSession`, `WTSQueryUserToken`, `CreateProcessAsUserW`, `GetForegroundWindow`, `SHAppBarMessage`. |
| **Database & Storage** | **SQLite 3** (`Microsoft.Data.Sqlite`), **WAL Mode** | Embedded ACID database at `%ProgramData%\TitipPC\data.db` secured with SYSTEM & Admin ACLs; non-blocking concurrent reads. |
| **Security & 2FA** | **RFC 6238 TOTP**, **QRCoder**, `RandomNumberGenerator` | Hardware-agnostic two-factor authentication with QR code generation, `FixedTimeEquals` timing-safe comparison, and HttpOnly cookies. |
| **Messaging & Bot** | **Telegram Bot API** (HTTPS long polling) | Bidirectional mobile management with interactive inline keyboards, callback routing, and custom reply window trackers. |
| **Telemetry & Capture** | **GDI+** (`System.Drawing.Common`) | Silent virtual desktop capture across all monitors (`SystemInformation.VirtualScreen`) with JPEG compression and rolling 7-day / 500 MB retention pruning. |
| **Installer & Packaging** | **Inno Setup 6**, Self-Contained Single-File Publish | Non-destructive service upgrade installer with elevation delegation (`runascurrentuser`) and auto-spawning hooks. |
| **VPS server** | **Go 1.26**, SQLite, WebSocket, WebAuthn, Web Push | One static binary (`server/`), built as an image by GitHub Actions. |
| **CI/CD & Automation** | **GitHub Actions**, SemVer Releases | Automated multi-project compilation, test execution, installer packaging, and automated GitHub Releases publishing. |

---

## Requirements for running from source

- **OS**: Windows 10 or Windows 11 (x64).
- **.NET SDK**: 9.0.200 or newer (needed for `TitipPC.slnx`; the projects target `net8.0-windows`).
- **Go 1.26** for the VPS server and the end-to-end checks; **Node.js** for the web tests, plus Edge or Chrome for the browser tests.
- **Inno Setup 6**: only to build the installer with `build.ps1`.

---

## How to Test Locally

### 1. Run Automated Verification Tests
Run the built-in assert verification suite to test database models, TOTP crypto, 1-per-day grace rules, weekly schedule fallbacks, hourly activity bucketing, and curfew clamping logic:

```powershell
dotnet run --project tests/TitipPC.Tests
```

Every check prints a `✅` line and the run ends with `ALL ASSERTIONS PASSED`. A `⚠️ skipped (GitHub rate limit)` line for the update check is fine.

Besides the repository and rule checks, the suite scans the sources:
- Web: colour contrast, banned CSS, asset links, API routes, and ID/EN dictionary parity.
- Turns, portal and schedule rules: turn state changes, whose page `/request` shows, error code translations. The pure schedule rules run with `node tests/web/schedule-model.test.mjs`.
- VPS (project 4): the `Phase4` checks run the real service tunnel against a fake VPS, and `EndToEndChecks` builds the Go server from `server/`, runs it on localhost in dev TLS mode, pairs the PC, links a phone with a fake child SID, signs in a virtual passkey, queues a request while the PC is off, revokes a device and kills the server to watch the tunnel reconnect (skipped with "skipped: go not found" when Go is missing). The Go side: `cd server; go vet ./...; go test ./... -race -count=1`. `server/cmd/e2eclient` is the development stand-in for the parent's phone (never for a real domain).
- WPF: the colour tokens match `tokens.css`, every string key exists in both languages and is used, no hard-coded colours or literal user text, and muted text never sits on the raised surface.
- Installer: the firewall rule is private-profile only and is removed on uninstall.

The web logic tests and the real-browser check of the VPS pages:

```powershell
node --test tests/web/
node tests/browser/family-app.e2e.mjs
```

### Render every Windows screen

This renders each screen of the setup app and the agent to PNG, in both themes and both languages, without showing a window:

```powershell
dotnet run --project tests/TitipPC.UiSmoke -c Debug -- <empty output folder>
```

---

### 2. Run in Development Mode

#### Step A: Launch the setup app (as Administrator)
```powershell
dotnet run --project src/TitipPC.Admin
```
- On a first run the wizard opens: pick the child accounts, set a base schedule, connect Telegram (optional) and turn on the sign-in code (required).
- Afterwards it shows a status page with the web dashboard address and QR code. Limits, schedules, messages and updates are managed on the web.

#### Step B: Configure Telegram Bot (Mobile Notifications)
1. **Create Bot**: Message `@BotFather` on Telegram, send `/newbot`, choose a name and username, then copy the bot token (format: `1234567890:ABC...`).
2. **Start Conversation**: Search for your bot in Telegram and tap **Start** (or send `/start`). Telegram bots cannot initiate contact with users until the user messages them first.
3. **Get Your Numeric Chat ID**:
   - *Option A (Built-in)*: In the setup app (wizard step 3 or the status page), enter the Bot Token and click **Detect ID**.
   - *Option B*: Message `@userinfobot` or `@RawDataBot` on Telegram to get your numeric User ID (e.g. `123456789`).
   - *Note*: Telegram rejects `@username` for bot DMs. You must use the numeric ID.
4. **Test & Save**: Click **Send test message** to verify message delivery to your phone, then **Save Telegram**.

#### Step C: Run the Background Service (Elevated)
Open PowerShell as **Administrator** and run:
```powershell
dotnet run --project src/TitipPC.Service
```
- Starts monitoring active sessions every 60 seconds.
- Launches the embedded web server on `http://localhost:5050` (set `TITIPPC_WEB_PORT` to use another port; the installer's firewall rule covers 5050 only).
- Connects to Telegram updates loop if configured.

#### Step D: Run the Session Tray Agent & Floating Widget
In a standard user terminal:
```powershell
dotnet run --project src/TitipPC.Agent
```
- Displays the floating countdown widget on the desktop.
- Shows the TitipPC icon in the taskbar system tray.
- Hover to view live remaining minutes tooltip; double-click or right-click to toggle widget or open request portal.

#### Step E: Test Browser Endpoints
- **User Request Portal**: Open [http://localhost:5050/request](http://localhost:5050/request)
  - Displays remaining time (clamped to curfew), curfew schedule, and request form.
  - It never redirects to the admin pages. When it cannot tell which child is asking (for example from a phone with two children), it asks and remembers the answer on that phone.
  - Submitting sends a notification to your Telegram and records a pending request.
- **ActivityWatch Web Admin Dashboard**: Open [http://localhost:5050/admin](http://localhost:5050/admin)
  - Prompts for the TOTP code if the sign-in code is on.
  - View 24-hour visual activity timeline, live app pulse, ranked processes, and grant extra minutes or force logoffs remotely over Tailscale.

---

## Building from source

Build everything with `dotnet build TitipPC.slnx -c Debug`.

### Option 1: Publish Self-Contained `.exe` Binaries Directly
Run `dotnet publish` for each component to generate standalone Windows x64 executables that run without requiring the .NET SDK installed:

```powershell
# 1. Publish Service
dotnet publish src/TitipPC.Service -c Release -r win-x64 --self-contained true -o publish/service

# 2. Publish Admin UI
dotnet publish src/TitipPC.Admin -c Release -r win-x64 --self-contained true -o publish/admin

# 3. Publish Session Agent
dotnet publish src/TitipPC.Agent -c Release -r win-x64 --self-contained true -o publish/agent
```

Binaries will be placed in:
- `publish/service/TitipPC.Service.exe`
- `publish/admin/TitipPC.Admin.exe`
- `publish/agent/TitipPC.Agent.exe`

---

### Option 2: Build Complete Inno Setup Installer
If [Inno Setup 6](https://jrsoftware.org/isdownload.php) is installed, run the automated packaging script:

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\build.ps1
```

The script publishes all three components and compiles the final setup executable:
- `installer/Output/TitipPCSetup.exe`

The installer automatically:
1. Installs files to `C:\Program Files\TitipPC\`
2. Registers and starts `TitipPC.Service` as an auto-start Windows Service under `LocalSystem`.
3. Configures `TitipPC.Agent.exe` in `HKLM\Software\Microsoft\Windows\CurrentVersion\Run` to start at user logon.
4. Auto-spawns the Agent into active user sessions on install/reinstall without requiring user logout.
5. Creates Start Menu and Desktop shortcuts for the setup app.
6. Adds an inbound Windows Firewall rule for TCP 5050 (Private networks only), removed again on uninstall.

---
## Contributing & Issues

Contributions, suggestions, and issue reports are welcome!

- **Bug Reports**: Open a [Bug Report](https://github.com/DarkTama/TitipPC/issues/new?template=bug_report.yml) with your Windows version, affected component (Service, Admin UI, Agent/Widget, Web Portal, Telegram), reproduction steps, and sanitized logs from `C:\ProgramData\TitipPC\logs`.
- **Feature Requests**: Open a [Feature Request](https://github.com/DarkTama/TitipPC/issues/new?template=feature_request.yml) to suggest enhancements.
- **Questions & Ideas**: Join the conversation in [GitHub Discussions](https://github.com/DarkTama/TitipPC/discussions).

---

## Credits

TitipPC started as a fork of [robertpin/WindowsParentalControl](https://github.com/robertpin/WindowsParentalControl) by Robert Pintilii (MIT), the original project.

Several fixes (bonus time that extends the schedule window, administrator detection by SID, times without a colon, event log cap) were ported from [ituzlukov/WindowsParentalControl](https://github.com/ituzlukov/WindowsParentalControl) by Ihor Tuzlukov (MIT).

## License

This project is licensed under the [MIT License](LICENSE).
