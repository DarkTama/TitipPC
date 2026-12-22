# 9. Rename to TitipPC and Move Installed 2.x PCs

## Status
Accepted (2026-12-22), released as 3.0.0. Plan: `docs/superpowers/plans/2026-12-22-titippc-rebrand.md`.

## Context
The fork still carried the name of the project it was forked from, ParentalControl, while it had grown well past it: a web dashboard, turns between siblings, an optional VPS with passkeys and a family chat that works with the PC off. The chat app was installed under placeholder names. The owner chose **TitipPC** on 2026-12-12: "titip" is to entrust something to someone, and the admin hands the family PC over to the app. The logo ("Tiket Titip") and its rules are in `branding/`.

A rename that touches the Windows service, the folders and the installer can lose data or silently turn enforcement off on a PC that is already in use. The facts that shaped the decision:

- The 2.x uninstaller deletes `C:\ProgramData\ParentalControl`.
- Inno Setup, given an unchanged AppId, reuses the old program folder and overwrites the old uninstall entry.
- The VPS secret is DPAPI-encrypted with the entropy string `ParentalControl.Vps.v1`.
- `screen_captures.file_path` holds absolute paths, and the database runs in WAL mode.

## Decision

### Renamed
Product name on every screen, message, passkey display name and PWA; .NET projects, namespaces, exe files and solution (`TitipPC.*`); Windows service `TitipPC.Service`; `C:\Program Files\TitipPC` and `C:\ProgramData\TitipPC`; Run value, firewall rule, agent mutex and DPAPI entropy; development variables (`TITIPPC_*`, without a fallback); installer `TitipPCSetup.exe`; Go module `github.com/darktama/titippc/server`; image `ghcr.io/darktama/titippc-server`; repository `DarkTama/TitipPC` (renamed, still a fork).

Installed names are in `ProductNames`; the 2.x names are in `LegacyNames`, used only to move a PC over. `tests/web/oldname-guard.test.mjs` fails on any other use of the old name and lists every allowed one with its reason.

### Kept on purpose

| Kept | Why |
|---|---|
| `pcserver`, `PCS_*`, `pcserver.db`, port 5050, the domain | They do not carry the old name; changing them means work on the VPS for nothing. |
| `__Host-pc_*` cookies, `pc.*` localStorage keys, IndexedDB `pcchat-outbox` | Renaming them signs people and phones out, or loses unsent messages. |
| `/sw.js`, the VAPID keys, the PWA identity (`"id": "/"`) | The installed PWA and its push subscriptions stay valid. |
| Tunnel messages | A 2.x PC works with a 3.0 VPS and the other way round, so they update in any order. |
| Dokploy volume `parentalcontrol-data` (existing servers) | A new volume name starts with an empty database. |
| The old process names in `ActivityNames.OwnProcesses` | Without them, usage rows recorded by 2.x would show as a child's app usage. |
| "Keluarga" | Still the name of the family group inside the chat (the app around it is TitipPC). |
| The copyright line of Robert Pintilii and the credits | The MIT license requires the line; the credits are owed. |

The old repository name must never be used for a new repository: the 2.x updater asks for `DarkTama/WindowsParentalControl` and relies on GitHub's redirect.

### A new AppId
The installer has a new, random AppId. The 2.x program folder and uninstall entry therefore stay whole and working until the move has succeeded, so a rollback is complete. The 2.x AppId was also a placeholder GUID that other software could share; the installer trusts that entry only when its folder holds the old service.

### The move
The installer drives it; the data work is `TitipPC.Service.exe migrate-from-2x`, so it can be tested on scratch folders.

1. Check free space (old data plus 500 MB); stop with nothing changed when it is too little.
2. Stop the old programs and service. Its start type stays automatic, so after a power cut 2.x simply starts again.
3. Install the new files in the new folder.
4. Copy the data into `TitipPC.partial` (SYSTEM and Administrators only), never move it. The database is copied with the SQLite backup API; capture paths are rewritten, the VPS secret is encrypted again, `PRAGMA integrity_check`, row counts and capture files are compared; then the folder is renamed.
5. Start the new service as manual and wait up to 60 s for `/api/health` to answer with the new version.
6. Only now make it automatic and remove the old service, Run value, firewall rule, shortcuts, uninstall entry and program folders. The old uninstaller is never run.

A failure in steps 2 to 5 removes the new service and this run's copy and starts the old service again. A marker file (`migration.json`) records whether a data folder came from a move and whether it was finished; the migration never overwrites or deletes a database it did not make. Per-user files (`widget.json`, `ui.json`) are copied by the Agent and the setup app, which run as that user.

The old data folder stays as a backup until 30 days have passed and the service has started on 7 different days.

## Consequences
- Nobody has to link a phone, add a passkey or install the PWA again. Android updates the PWA name and icon by itself, sometimes days later; an iPhone keeps the old ones until the app is added again. Authenticator apps keep the old label.
- During the move, a few minutes, no time limit is enforced, as with every update.
- Going back within 30 days: uninstall TitipPC and run the 2.1.0 installer, which finds the old data; usage recorded after the move is not in it.
- The move is tested only in GitHub Actions (`.github/workflows/migration-test.yml`, from the published 2.1.0), never on a development PC.
- Windows Firewall and antivirus see new exe files.
- The name has not had a trademark or domain check.
