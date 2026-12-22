# TitipPC rebrand (v3.0.0): design and plan

Status: approved by the owner on 2026-12-22. P1 is done.
Branch: `feat/titippc-rebrand`, from `main` at v2.1.0.

## Goal
The product is called TitipPC everywhere, with the "Tiket Titip" logo from `branding/`. An installed 2.x PC moves over with its data, a failed move puts the old version back, and nobody has to link a phone or install the PWA again. Seven known small defects are fixed in the same branch.

## Facts that shape the design
| Fact (checked in v2.1.0) | Consequence |
|---|---|
| The 2.x uninstaller deletes `C:\ProgramData\ParentalControl` (`[UninstallDelete]`) | The migration never runs the old uninstaller. It removes the old program files itself. |
| Inno reuses the previous folder when the AppId is unchanged, and overwrites the old uninstall entry | New AppId. The old entry stays valid until the move has succeeded, so a rollback is complete. |
| The VPS secret is DPAPI machine scope with entropy `"ParentalControl.Vps.v1"` | Renaming that string alone would silently unpair the VPS. The migration decrypts with the old entropy and saves with the new one. |
| `screen_captures.file_path` holds absolute paths | The migration rewrites the prefix. |
| The database runs in WAL mode | Copy through the SQLite backup API after the service has stopped, not by copying the .db file alone. |
| `ActivityNames.OwnProcesses` hides our own processes from usage | Keep the old process names next to the new ones, or old rows appear as usage. |
| Per-user files are in `%LocalAppData%\ParentalControl` (widget.json, ui.json) | The Agent and the setup app copy them once, when the new folder does not have them. |
| The 2.x updater asks `repos/DarkTama/WindowsParentalControl/releases/latest` and takes the first `.exe` | After the repository rename GitHub redirects this. The old name must never be reused for a new repository. Every release has exactly one .exe. |
| The PWA manifest has no `id`; its identity is `start_url` `/` | Add `"id": "/"` (the same identity) before the name changes. |
| Dokploy stores the data in the volume `parentalcontrol-data` | The owner keeps that volume. A new volume name would start with an empty database. |

## Names
| What | Old | New |
|---|---|---|
| Product, windows, tray, web titles, Telegram, passkey display name | Parental Control | TitipPC |
| Chat app / PWA name | Keluarga, Parental Control Keluarga | TitipPC (the family group in the chat keeps the name "Keluarga") |
| Projects, namespaces, exe files, solution | `ParentalControl.*` | `TitipPC.*` |
| Windows service | `ParentalControl.Service` | `TitipPC.Service` |
| Program folder | `C:\Program Files\ParentalControl` | `C:\Program Files\TitipPC` |
| Data folder | `C:\ProgramData\ParentalControl` | `C:\ProgramData\TitipPC` |
| Run value, firewall rule, agent mutex | `ParentalControlAgent`, `Parental Control Web`, `Global\ParentalControlAgent_*` | `TitipPCAgent`, `TitipPC Web`, `Global\TitipPCAgent_*` |
| Development variables | `PARENTAL_CONTROL_*` | `TITIPPC_*` (no fallback; none is set on the installed PC) |
| Installer | `ParentalControlSetup.exe` | `TitipPCSetup.exe` |
| Go module | `github.com/darktama/parentalcontrol/server` | `github.com/darktama/titippc/server` |
| Server image | `ghcr.io/darktama/parentalcontrol-server` | `ghcr.io/darktama/titippc-server` |
| Repository | `DarkTama/WindowsParentalControl` | `DarkTama/TitipPC` (renamed, still a fork) |

**Kept on purpose** (they do not contain the old name, and changing them would sign people out or need work on the VPS): `pcserver`, `PCS_*`, `pcserver.db`, the `__Host-pc_*` cookies, `pc.*` localStorage keys, IndexedDB `pcchat-outbox`, `/sw.js`, the VAPID keys, the domain, port 5050, and every tunnel message. Because the tunnel does not change, a 2.x PC works with a 3.0 VPS and the other way round, so the two can be updated in any order.

**Where the old name may still appear:** the migration code and its tests, the old names in `OwnProcesses`, `LICENSE` and the README credits, old release notes, and the dated documents in `docs/superpowers` and `docs/adr`. A guard test fails on any other occurrence.

## Moving an installed PC
The installer drives it. The data work is a command of the new service, `TitipPC.Service.exe migrate-from-2x`, so it can be tested on scratch folders.

1. **Check.** Detect the old service. Check free space (old data size plus 500 MB). Not enough: stop with a message, nothing changed.
2. **Stop the old version.** Close the old Agent and setup app, stop the old service, and wait until it reports STOPPED (30 s limit). Its start type stays automatic until step 6: if the power goes out half way, the old version simply starts again at the next boot.
3. **Install** the new files in the new folder.
4. **Copy the data**, never move it, into `TitipPC.partial` with the SYSTEM and Administrators ACL. Copy the database with the SQLite backup API. Then rewrite the capture paths, re-encrypt the VPS secret, run `PRAGMA integrity_check`, compare the row count of every table, and rename the folder to `TitipPC`.
5. **Start** the new service, registered as manual start for now, and wait up to 60 s until `http://127.0.0.1:5050` answers with version 3.x.
6. **Finish.** Only now: set the new service to automatic, then disable and delete the old service, Run value, firewall rule, shortcuts, uninstall entry and program folder. The old data folder stays as a backup.
7. **After 30 days** the new service deletes the old data folder, once it has started normally on at least 7 different days.

**Rollback:** a failure in steps 2 to 5 removes the new service and the data copy of this run, starts the old service, checks that the old Run value is there, and logs the reason. The old data was only read, so nothing is lost. A second run starts cleanly and ignores a leftover `.partial`.

**Going back by hand** within the 30 days: uninstall TitipPC, run the 2.1.0 installer; it finds its old data folder. Usage recorded after the move is not in it. The uninstaller of 3.0 touches only the TitipPC folders.

While the move runs, no time limit is enforced, as with every update today (expected to be a few minutes at most).

## How it is tested without touching the owner's PC
The service on this PC is the real one, so no installer runs here before the owner's own test. A new workflow, `migration-test.yml`, does it on a throwaway GitHub Windows machine: it installs the published v2.1.0, fills it with sample data, then runs the new installer silently, as the dashboard updater does.

| Case | Must hold |
|---|---|
| Upgrade from 2.1.0 | Service runs as `TitipPC.Service`; row counts equal; VPS secret decrypts; capture files open; no old service, Run value, rule, shortcut or program folder |
| Copy fails (the test holds a lock on the old database) | The old service runs again on its old data; exit code is not 0 |
| New service does not answer (the test occupies port 5050) | Same as above |
| Run again after a failure | The upgrade succeeds |
| 3.0 over 3.0 | Data kept, no migration |
| Fresh install, then uninstall | No old names created; nothing outside the TitipPC folders removed |

## Work packages
At most two workers at once; heavy gates one after another (see `CLAUDE.md`).

**P1. Mechanical rename** (one worker, alone, because it touches every file). Folders and files with `git mv`, namespaces, solution, Go module, variables, build script, workflows, tests. No behaviour change. In this step the literals that point at installed state (data folder, service name, entropy) move into one `LegacyNames` / `ProductNames` pair. All gates pass.

**P2. Migration and installer** (worker A). `migrate-from-2x`, new AppId, the steps and rollback above, per-user files, `migration-test.yml`, the 30-day clean-up, .NET tests on scratch folders.

**P3. Brand** (worker B, next to P2). Icons from `branding/dist` for the exe files, tray, installer, dashboard favicon, VPS pages and PWA; the wordmark in the dashboard sidebar, sign-in, setup and offline pages; all visible strings in both languages; manifest `id`; `brand.js`; the chat-window detection accepts the old and the new title.

**P4. Small defects** (after P2 and P3; web and PC parts can be two workers).
1. An empty "Tulis pesan" field shows a scrollbar: `grow()` in `composer.js` leaves out the border height.
2. On the PC, with the chat window focused, a message in another conversation makes no sound.
3. A Penting popup can expire while it waits behind a Mendesak one: its time must start when it is shown.
4. Manual history clear is recorded only in the VPS audit table: also send it to the PC so Aktivitas lists it.
5. "Hubungkan" on Beranda is text: make it open the link flow.
6. Old activity rows of the chat window read "Microsoft Edge": relabel only the rows whose window title identifies the chat.
7. Dead code (`mountAdminChildren`, unused `fam.set` strings), and `ui-audit.mjs` leaving its run folder behind.

Each one is reproduced first; one that no longer happens is reported, not "fixed".

**P5. Documents.** README, deploy guide (with "existing installs keep the volume `parentalcontrol-data`"), `CLAUDE.md`, `CONTEXT.md`, `GLOSSARY.md`, issue templates, new ADR 0009. `LICENSE` keeps "Copyright (c) 2026 Robert Pintilii" and gains the owner's line. The README credits the original project and the fork by Ihor Tuzlukov.

**P6. Coordinator check.** All gates, the migration workflow, and screenshots of every surface with the new brand.

## Release order
1. The owner tests: VPS image of the branch, then the installer on the home PC. Before that installer runs, the owner makes a copy of `C:\ProgramData\ParentalControl`.
2. Merge to `main`.
3. Rename the repository to `DarkTama/TitipPC`. It must come before the release, because 3.0 looks for updates under the new name; 2.x follows GitHub's redirect.
4. Tag `v3.0.0` and `server-v3.0.0`, check the release from a 2.1.0 updater's point of view.
5. The owner switches Dokploy to `ghcr.io/darktama/titippc-server:latest`, keeping the volume and the variables. A new GHCR package may start private: make it public or use the existing registry sign-in.

## Known limits
- Android updates the name and icon of an installed PWA by itself, sometimes days later and after asking. An iPhone keeps the old name and icon until the app is added again; it keeps working either way.
- An authenticator app keeps showing the old label for the existing sign-in code. The code stays valid.
- Windows Firewall and antivirus see new exe files, and may ask or scan again. The Defender exclusions for development folders are not affected.
- The name has not had a trademark or domain check.
