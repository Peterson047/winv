# WinV 1.1.1 — GNOME 51 support

WinV now supports GNOME Shell 51, with the same clipboard history, automatic paste, five tabs and multilingual interface.

## Fixes

- Updated box layouts for GNOME 51's orientation API, with a fallback for GNOME 46–47.
- Updated virtual keyboard creation after GNOME 51 removed `Clutter.get_default_backend()`, preserving the legacy backend fallback needed by GNOME 46.
- Updated popup closing for GNOME 51's new animation parameters.
- Added a repeatable Fedora 45 / GNOME 51 test environment, with both automated headless tests and an interactive desktop window.
- Corrected cross-distribution preferences test library paths, atomic GTK test reports, and the interactive test session's D-Bus activation environment.

## Install or update

```bash
curl -fsSL https://raw.githubusercontent.com/Peterson047/winv/main/install.sh | bash
```

Alternatively, download `winv@peterson047.github.io.shell-extension.zip` and `SHA256SUMS` from this release and install with the repository's `install.sh --local` command. The installer verifies the checksum when both files are together and preserves clipboard history and preferences.

On Wayland, log out and log back in to load the updated extension.

## Validation and compatibility

GNOME Shell 51.1 on Fedora 45 passed the full headless runtime suite and all six locale phases, including clipboard text/images, automatic paste, shortcuts, all five tabs, search, menus, pointer drag, preferences and enable/disable lifecycle. The interactive Fedora session was also tested manually, including preferences.

GNOME Shell 50.1 passed the full `user` suite with all locales and the `ubuntu` suite with the C locale. Build, static/schema/catalog checks, ZIP checksums/source parity, registry security checks and installer tests passed.

GNOME Shell 46–51 compatibility is declared. Full runtime validation on GNOME 46–49 remains pending. The Fedora environment uses real Shell/Mutter/GTK with a logind session/power fixture and does not validate Fedora boot, login or hardware integration.
