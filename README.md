<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/dist/titippc-symbol-mono-d8b46a.svg">
    <img src="branding/dist/titippc-symbol-black.svg" alt="TitipPC logo" width="96">
  </picture>
</p>

# TitipPC

Screen time for a family PC. The admin sets how long and when each child may use a shared Windows 10/11 PC, and manages it from a browser, a phone or Telegram.

## Features

- **Time limits and schedules** per child and per weekday, with a month calendar for holidays and exceptions. When time is up the screen locks; open programs stay open.
- **Requests**: a child asks for more time or another schedule, and the admin answers on the dashboard, in the chat or in Telegram.
- **Turns** between siblings who share the PC.
- **Activity**: an hourly timeline, the apps used and the sign-ins, and screenshots on demand. Screenshots are taken without a notice on the child's screen.
- **On the child's PC**: a countdown widget, quiet notices, and messages that can ask for an answer.
- **Family chat and access from anywhere** (optional, with a small server of your own): passkey sign-in, a chat app for phones that also works while the PC is off, and linking of each child's phone.
- Indonesian and English, light and dark.

Every feature in detail: [docs/features.md](docs/features.md).

## Install

1. Download `TitipPCSetup.exe` from the [latest release](https://github.com/DarkTama/TitipPC/releases/latest) and run it as an administrator. It needs 64-bit Windows 10 or 11.
2. Open **TitipPC** and follow the wizard: the child accounts, a base schedule, Telegram (optional) and the sign-in code.
3. Manage everything on the dashboard: `http://localhost:5050/` on the PC, or `http://<PC address>:5050/` on the home network.

Children need standard Windows accounts. An administrator account is never limited.

**Access from outside the home and the family chat** need a server: see the [server guide](server/deploy/README.md) (in Indonesian).

## Upgrade from 2.x

Version 2.x was called "Parental Control". Run `TitipPCSetup.exe` on top of it, or use the update button on its dashboard.

- **Do not uninstall 2.x first**: its uninstaller deletes your data.
- The data is copied and checked before the old version is removed. If anything fails, the old version starts again; the reason is in `C:\Windows\Logs\TitipPC`.
- The old data stays in `C:\ProgramData\ParentalControl` for at least 30 days. To go back in that time, uninstall TitipPC and run the 2.1.0 installer. Usage recorded after the upgrade is then lost.
- Phones do not have to be linked again. On an iPhone the new name and icon appear only after adding the app to the Home Screen again.
- On the server, change only the image name and **keep the data volume**: see [section D.14](server/deploy/README.md#d14-pindah-dari-image-lama-server-2x).

## Development

Architecture, running from source, tests and building the installer: [docs/development.md](docs/development.md). Decisions are in [docs/adr](docs/adr).

## Credits

TitipPC started as a fork of [robertpin/WindowsParentalControl](https://github.com/robertpin/WindowsParentalControl) by Robert Pintilii (MIT), the original project.

Several fixes (bonus time that extends the schedule window, administrator detection by SID, times without a colon, event log cap) were ported from [ituzlukov/WindowsParentalControl](https://github.com/ituzlukov/WindowsParentalControl) by Ihor Tuzlukov (MIT).

## License

This project is licensed under the [MIT License](LICENSE).
