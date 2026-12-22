# Architecture, development and build

For using TitipPC, see the [README](../README.md).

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
|  - AgentSpawner (WTSQueryUserToken + CreateProcessAsUserW, winsta0\default)  |
|  - TelegramWorker (polls callback queries, grants bonus minutes)              |
|  - WebServerHost (Kestrel :5050 — /request portal, /admin ActivityWatch UI)   |
+------------------------------------+------------------------------------------+
                                     |
                                     | (Shared SQLite via WAL)
                                     v
+-------------------------------------------------------------------------------+
| TitipPC.Core                                                                  |
|  - Database: C:\ProgramData\TitipPC\data.db (ACL: SYSTEM & Admins)            |
|  - Repos: Users, Limits, Schedules, Usage, Requests, AppUsage, Captures       |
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

