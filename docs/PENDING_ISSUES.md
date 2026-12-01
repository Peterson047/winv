# WinV v1.1.0 — Pending Validation & Known Notes

## Automated Verification (GNOME 50.1 / Wayland)
- Static checks, GSettings schema validation, PO/MO integrity (`en`, `pt_BR`, `es`, `zh_CN`), and hardened `Registry` checks (`tests/check.sh`).
- Local & mocked release installer verification including `SHA256SUMS` and ZIP security checks (`tests/installer.sh`).
- Isolated headless Wayland runtime tests (`user` and `ubuntu` session modes) covering compositor shortcuts, conflict approval/restore and decline fallback (`Super+Shift+V` / `Super+Shift+.`), GTK4 paste target, images, pinning, deletion, all 5 tabs, multilingual search, pointer drag, Preferences window, and rapid enable/disable lifecycle (`tests/runtime.sh`).
- The v1.1 language changes passed the full `user` runtime suite, all four interface languages, unsupported-language fallback, and live language switching in the popup and Preferences. The installed candidate was also confirmed working in the user's desktop session before release.

## Remaining Manual / Environmental Items
- **GNOME 46–49 runtime testing**: `metadata.json` declares `46`–`50` using compatible ESM and GI APIs, but automated headless runtime execution has only run on GNOME 50.1 so far.
- **Daily-driver application paste verification**: confirm visual polish, multi-monitor pointer drag, and synthetic `Ctrl+V` / `Ctrl+Shift+V` behavior across the user's preferred desktop apps and terminals.
- **Abrupt Shell crash (`SIGKILL`) note**: `KeybindConflictResolver` restores overridden GNOME/IBus/custom shortcuts cleanly on `disable()`, logout, and normal Shell shutdown; an abrupt `SIGKILL` of `gnome-shell` leaves the overridden DConf values in place until manually restored or re-enabled/disabled cleanly.
