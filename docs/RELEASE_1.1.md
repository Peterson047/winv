# WinV 1.1.0

WinV now supports Simplified Chinese throughout the clipboard popup, emoji picker, confirmation dialogs, and Preferences, alongside English, Brazilian Portuguese, and Spanish.

## What's new

- Complete Simplified Chinese (`zh_CN`) gettext catalog covering 219 messages, including relative timestamps and shortcut conflict dialogs.
- Automatic desktop-language selection, with English used when the system language is unsupported.
- A new **Interface language** selector in Preferences: System default, English, Português (Brasil), Español, and 简体中文.
- Language changes update Preferences immediately and rebuild the popup the next time it opens, without restarting GNOME Shell.
- Simplified Chinese emoji keyword search, plus localized symbol and kaomoji search when Chinese is selected.
- Translation update tooling and checks for language overrides, plural forms, malformed catalogs, and fallback behavior.

## Install or update

```bash
curl -fsSL https://raw.githubusercontent.com/Peterson047/winv/main/install.sh | bash
```

Alternatively, download `winv@peterson047.github.io.shell-extension.zip` and `SHA256SUMS` from this release and install with the repository's `install.sh --local` command. The installer verifies the checksum when both downloads are in the same directory and preserves clipboard history and preferences.

On Wayland, log out and log back in to load the updated extension.

## Validation and compatibility

The build, static/schema/catalog checks, package checksum and source parity, registry security tests, and installer tests passed. GNOME 50.1 / Wayland runtime tests covered clipboard and image paste, all five tabs, shortcuts, lifecycle, all four languages, unsupported-language fallback, and live language switching. The installed candidate was also confirmed working in the user's desktop session.

GNOME Shell 46–50 compatibility remains declared; runtime testing was performed on GNOME 50.1. GNOME 46–49 still need validation on their respective versions.
