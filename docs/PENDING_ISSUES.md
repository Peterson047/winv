# WinV — Pending Validation & Known Notes

## WinV 1.1.1 — GNOME 51
- Fedora 45 / GNOME Shell 51.1: full headless runtime and all six locale phases passed with zero WinV warnings/criticals. The updated candidate also passed GNOME 50.1 `user` (all locales) and `ubuntu` (full + C locale) regression suites.
- `bash tests/fedora51.sh --desktop` opens an interactive GNOME 51 window with the built WinV ZIP and a text editor. The user confirmed everything working, including preferences after fixing the launcher's D-Bus activation environment (`XDG_RUNTIME_DIR`, settings backend and XDG directories). It uses a container with its own settings/history and logind fixture; Mutter Development Kit bridges the host clipboard while the window is open.
- Release metadata: version 4 / version-name 1.1.1, declaring GNOME Shell 46–51.

## Automated Verification (GNOME 50.1 / Wayland)
- Static checks, GSettings schema validation, PO/MO integrity (`en`, `pt_BR`, `es`, `zh_CN`), and hardened `Registry` checks (`tests/check.sh`).
- Local & mocked release installer verification including `SHA256SUMS` and ZIP security checks (`tests/installer.sh`).
- Isolated headless Wayland runtime tests (`user` and `ubuntu` session modes) covering compositor shortcuts, conflict approval/restore and decline fallback (`Super+Shift+V` / `Super+Shift+.`), GTK4 paste target, images, pinning, deletion, all 5 tabs, multilingual search, pointer drag, Preferences window, and rapid enable/disable lifecycle (`tests/runtime.sh`).
- The v1.1 language changes passed the full `user` runtime suite, all four interface languages, unsupported-language fallback, and live language switching in the popup and Preferences. The installed candidate was also confirmed working in the user's desktop session before release.

## Remaining Manual / Environmental Items
- **GNOME 46–49 runtime testing**: the development metadata declares `46`–`51`, while full runtime execution has been verified on GNOME 50.1 and 51.1. Older versions remain pending.
- **Daily-driver application paste verification**: confirm visual polish, multi-monitor pointer drag, and synthetic `Ctrl+V` / `Ctrl+Shift+V` behavior across the user's preferred desktop apps and terminals.
- **Abrupt Shell crash (`SIGKILL`) note**: `KeybindConflictResolver` restores overridden GNOME/IBus/custom shortcuts cleanly on `disable()`, logout, and normal Shell shutdown; an abrupt `SIGKILL` of `gnome-shell` leaves the overridden DConf values in place until manually restored or re-enabled/disabled cleanly.
