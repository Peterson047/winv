<p align="center">
  <img src="./public/logo.svg" width="112" height="112" alt="WinV logo">
</p>

<h1 align="center">WinV — Clipboard &amp; Emoji for GNOME</h1>

<p align="center">Bring the Windows 11 clipboard history and emoji picker experience to GNOME.</p>

![WinV opening on GNOME, zooming in to demonstrate clipboard history, pinned items, emoji search, kaomojis, symbols, images and automatic paste](./public/demo.gif)

WinV is a GNOME Shell extension that recreates the **Windows 11 "Win+V" clipboard**
**history** and the **"Win+." emoji picker** — including the floating, cursor-anchored
popup, drag-to-move window, pinned items, image support, and automatic paste.

| **Clipboard history** (`Super`+`V`) | Text + image cards, pin, contextual actions, clear all |
| **Emoji picker** (`Super`+`.`) | 1,500+ emojis with multilingual keyword search, categories, recents |
| **Kaomojis, symbols & pinned** | Searchable text emoticons, currencies/math/punctuation/arrows, dedicated Pinned tab |
| **Multi-language UI & search** | Full English (`en`), Brazilian Portuguese (`pt_BR`), Spanish (`es`), and Simplified Chinese (`zh_CN`) support, plus a language selector in Preferences |
| **Safe shortcut resolution** | Asks before overriding system/IBus/custom shortcuts; automatic fallback to `Super+Shift+V` / `Super+Shift+.` on decline |
| **Cursor-anchored popup** | Opens at the pointer, clamped to the monitor (or centered) |
| **Draggable window** | Grab the `WinV Clipboard` title bar to reposition |
| **Automatic paste** | Selected item, emoji, kaomoji, or symbol is pasted into the focused app |
| **Top-bar indicator** | Quick access button in the panel |

## How it works

Press `Super+V` anywhere and a compact popup appears next to  
your cursor showing everything you've copied — most recent first. Click an item  
to copy it back (and optionally auto-paste it with a synthesized  
`Ctrl+V`, or `Ctrl+Shift+V` in terminals). Pin frequently-used snippets so they survive a  
"Clear all", or delete individual entries.

Press `Super+.` and the same window switches to the **Emojis** tab:
search by keyword in English, Portuguese, Spanish, or Simplified Chinese (e.g. "heart", "coração", "corazón", "红心"),
browse by category, or switch to **Kaomojis**, **Symbols**, and **Pinned** tabs — all inside
one floating five-tab window.

If `Super+V` or `Super+.` conflicts with an existing GNOME, Mutter, media-keys/custom, or
IBus shortcut, WinV asks before overriding it (and restores original bindings when disabled).
If you choose to keep your existing system shortcuts, WinV automatically switches the
conflicting shortcut(s) to `Super+Shift+V` and/or `Super+Shift+.`.

The popup can be dragged anywhere on screen by its **title bar** (`WinV Clipboard`), and it  
dismisses when you click outside it or press `Esc`.

## Features in detail

### Clipboard history & Pinned tab

*   **Text and images** — copied screenshots and images appear as cached thumbnails.
*   **Pin / unpin** — pinned items appear in the **Pinned** tab, survive "Clear all", and never expire.
*   **Configurable history size** (default: 50 items, 5–500 in Preferences).
*   **Persistence** — atomic JSON + image blob cache under `~/.cache` survives logouts and reboots.
*   **Smart dedup** — re-copying the same content moves it to the top instead of duplicating.
*   **Whitespace trimming** option for cleaner text entries.

### Emojis, Kaomojis & Symbols

*   **1,500+ emojis** sourced from Unicode CLDR annotations, plus curated **Kaomojis** and **Symbols**.
*   **Multilingual search** across **Emojis**, **Kaomojis**, and **Symbols** in English, Portuguese, Spanish, and Simplified Chinese (accent-insensitive).
*   **Category bar & recent row** — jump between Smileys, Animals, Food, Activities, Symbols, Flags, and recently used emojis.
*   **Automatic insertion** into the focused app (with graceful fallback to copy-only notification).

### Window behavior

*   Opens at the **mouse cursor** (like Windows) or centered (configurable).
*   **Draggable** — grab the `WinV Clipboard` header title.
*   **Click-outside-to-close** and `Esc` to dismiss.
*   **Modal grab** — keyboard input is captured while open, then restored.

## Installation

### Install from GitHub

Install or update from the latest stable GitHub release:

```bash
curl -fsSL https://raw.githubusercontent.com/Peterson047/winv/main/install.sh | bash
```

Run as your normal GNOME user, without `sudo`. The installer downloads the latest
release, verifies its SHA-256, checks GNOME compatibility, compiles the settings
schema and enables WinV. An existing installation is backed up under
`~/.local/share/winv/backups/`. Clipboard history and preferences are preserved.

On Wayland, **log out and log back in once** to load the updated code. Save your
work first. Updating files or toggling an extension cannot unload old JavaScript
from a running GNOME Shell.

### Build and install locally

```bash
bash scripts/build.sh
bash tests/check.sh
bash install.sh --local dist/winv@peterson047.github.io.shell-extension.zip
```

The build compiles `.po` translations into `locale/`, compiles `schemas/gschemas.compiled`,
and produces the extension ZIP alongside `dist/SHA256SUMS`. When `dist/SHA256SUMS` is
adjacent to the ZIP (or passed via `--checksum`), `install.sh --local` verifies the
SHA-256 digest before extracting.

### Test without logging out

GNOME 50 and 51 can run the full automated validation suites in isolated temporary
environments (using `GSETTINGS_BACKEND=keyfile` and a separate headless Wayland
compositor) without touching your live desktop session or host shortcuts:

```bash
bash tests/check.sh
bash tests/installer.sh
bash tests/runtime.sh
WINV_TEST_SESSION_MODE=ubuntu bash tests/runtime.sh
```

These exercise static/schema/PO/MO integrity, `--local` installer checksum & security checks,
real GNOME shortcuts, conflict approval/decline fallback, a GTK4 clipboard/paste target,
images, pinning, deletion, all 5 tabs, `en`/`pt_BR`/`es`/`zh_CN` localization & search, full-grid
scrolling, persistence, rapid enable/disable lifecycle, native pointer drag, and the real
Preferences window. Logs and screenshots are saved in the printed `/tmp/winv-runtime.*`
directory.

### Test GNOME 51 on Fedora from Ubuntu

The development tree includes a Fedora 45 / GNOME Shell 51 environment:

```bash
bash tests/fedora51.sh --desktop   # Interactive GNOME 51 window
bash tests/fedora51.sh --headless  # Complete automated runtime suite
```

Docker must be running. To select a Docker context, prefix either command with
`WINV_DOCKER_CONTEXT=default`. The first run downloads Fedora and installs its
test packages inside the image; subsequent runs reuse the image cache.
The image uses your desktop user's UID/GID so it can access the Wayland socket.
Run the launcher as your desktop user with Docker access, without `sudo`.

Desktop mode requires a Wayland host and opens **Mutter Development Kit** with
the built WinV ZIP and a text editor. Use the window menu's system-shortcut
capture option to send `Super+V` and `Super+.` to the test desktop, or click the
clipboard indicator in its top panel. Closing the window stops the environment.
Logs and screenshots are collected in the printed `/tmp/winv-fedora51.*` directory.

This is Fedora userspace in a container using the host kernel. It has a separate
home, settings, history and D-Bus session; desktop mode shares a Wayland socket,
and Mutter Development Kit bridges the clipboard while open. Shell, Mutter, GTK,
clipboard and virtual input are real; logind session/power management uses a test
fixture. No Ubuntu desktop packages are changed. This does not validate Fedora's
boot, login or hardware integration.

### Publish 1.1.1

After validating the installed candidate in the real desktop session, publish tag
`v1.1.1` with both files from `dist/`: the extension ZIP and `SHA256SUMS`. The curl
installer uses GitHub's latest stable release and requires both assets.

### Verify it's running

```plaintext
gnome-extensions list | grep winv
gnome-extensions info winv@peterson047.github.io
```

## Configuration

Open preferences from the **gear button inside the popup**,
from `gnome-extensions prefs winv@peterson047.github.io`, or via the Extensions app.

| Setting | Default | Description |
| --- | --- | --- |
| Enable shortcuts | On | Enable or disable WinV keyboard shortcuts globally |
| Open clipboard history | `Super+V` | Opens the clipboard history (falls back to `Super+Shift+V` if conflict declined) |
| Open emoji picker | `Super+.` | Opens the emoji picker (falls back to `Super+Shift+.` if conflict declined) |
| History size | 50 | Maximum number of items kept (5–500; pinned items excluded) |
| Save images | On | Include screenshots and copied images |
| Paste automatically | On | Simulate Ctrl+V in the focused app when selecting an item |
| Move reused item to top | On | Re-copying moves the item to position 1 |
| Confirm before clearing all | On | Ask before clearing history |
| Trim whitespace from copied text | On | Strip leading/trailing whitespace from text |
| Open popup at cursor | On | Turn off to open centered on screen |
| Interface language | System default | Follow the desktop language (falling back to English), or choose English, Português (Brasil), Español, or 简体中文 |

## Compatibility

| GNOME Shell | Status |
| --- | --- |
| **51** | ✅ Verified in Fedora 45 headless Wayland (`user` mode) and manual desktop testing |
| **50** | ✅ Verified in headless Wayland (`user` and `ubuntu` modes) |
| 49, 48, 47, 46 | ⚠️ Compatible ESM & GI APIs declared; awaiting per-version runtime test |

The extension uses the modern **ESM module system** (`import` syntax) introduced  
in GNOME 45 and declares `shell-version` `46`–`51` starting with WinV **1.1.1**.

**Requirements:**

*   GNOME Shell 46 or newer
*   `gjs` 1.78+
*   `Noto Color Emoji` font (pre-installed on most distros for emoji rendering)

## Project structure

```plaintext
winv@peterson047.github.io/
├── metadata.json              # Extension metadata (uuid, shell-version, schema, gettext-domain)
├── extension.js               # Entry point: enable/disable, compositor grabs, orchestration
├── prefs.js                   # Preferences UI (GTK4 / libadwaita)
├── stylesheet.css             # Mac-reference surfaces, cards, tabs and menus
├── constants.js               # Shared keys, mimetypes, normalization, sizing constants
├── compat.js                  # Layout orientation and popup arguments across Shell versions
├── i18n.js                    # Translation helper + optional per-extension .mo loader
├── icons.js / icons/          # Validated bundled symbolic SVG icons
│
├── clipboardManager.js        # Meta.Selection 'owner-changed' listener + history logic
├── registry.js                # Atomic, bounded persistence (JSON + image blobs in ~/.cache)
├── clipboardView.js           # Clipboard & Pinned tab: reconciled cards, thumbnails, pin/delete
├── emojiView.js               # Emoji tab: grid, categories, recents, multilingual search
├── characterData.js           # Localized Kaomoji & Symbol datasets with en/pt_BR/es keywords
├── characterView.js           # Kaomojis & Symbols tabs
├── winvView.js                # Unified window: draggable header, 5-tab bar, shared search
├── panelIndicator.js          # Top-bar button (PanelMenu.Button)
├── keyboard.js                # Virtual keyboard for auto-paste (Ctrl+V / Ctrl+Shift+V)
├── keybindConflict.js         # Shell/WM/Mutter/media-keys/custom/IBus conflict resolver
├── confirmDialog.js           # Scrollable ModalDialog wrapper for confirmations & conflicts
├── emoji.json                 # Bundled emoji + multilingual keyword data
├── po/                        # Source translation template & catalogs (winv.pot, pt_BR.po, es.po, zh_CN.po)
├── locale/                    # Compiled gettext catalogs (pt_BR, es, zh_CN)
│
└── schemas/
    └── org.gnome.shell.extensions.winv.gschema.xml
```

### Architecture notes

*   **No polling.** Clipboard changes are detected via `Meta.Selection::'owner-changed'`,  
    which fires exactly when an app sets the clipboard — zero CPU when idle.
*   **Single window, five tabs.** Clipboard, Emojis, Kaomojis, Symbols, and Pinned share one
    `PopupMenu` instance; `Super+V` and `Super+.` open directly to Clipboard or Emojis.
*   **Reference-driven interface.** Dark surface, blue active tab underline, rounded cards,
    image thumbnail caching, contextual actions, and bundled symbolic SVGs.
*   **Safe lifecycle & security.** Everything allocated in `enable()` is released in `disable()`,
    async reads use `Gio.Cancellable`, and registry/ZIP paths enforce symlink and size bounds.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Super+V` (or `Super+Shift+V`) | Open clipboard history |
| `Super+.` (or `Super+Shift+.`) | Open emoji picker |
| `Esc` | Close popup |
| Click outside | Close popup |
| Drag title (`WinV Clipboard`) | Move popup |
| `↑` `↓` `Enter` | Navigate and select items |

All shortcuts are customizable in Preferences.

## Debugging

```plaintext
# Watch the gnome-shell journal for WinV output
journalctl -f /usr/bin/gnome-shell | grep winv

# Open Looking Glass (live JS inspector + error log)
# Alt+F2 → type "lg" → Enter
```

Useful Looking Glass commands:

*   `Main.extensions['winv@peterson047.github.io']` — inspect extension state
*   Check the **Errors** tab for criticals

## Known limitations

*   **Auto-paste on Wayland** uses a Clutter virtual input device to synthesize  
    `Ctrl+V` (`Ctrl+Shift+V` in terminals). If the focused app ignores synthetic input, the  
    item is still copied to the clipboard — just press `Ctrl+V` manually.
*   **Emoji rendering** depends on `Noto Color Emoji` being installed. Most distros  
    ship it by default.

## Contributing

Contributions are welcome! Please open an issue first to discuss what you'd like  
to change.

1.  Fork the repository
2.  Create a feature branch (`git checkout -b feature/amazing-thing`)
3.  Validate your changes locally (`bash tests/check.sh`, `bash tests/installer.sh`, and `bash tests/runtime.sh` in headless Wayland)
4.  Commit with clear messages
5.  Open a Pull Request

## Credits

*   Emoji keyword data adapted from  
    [emoji-selector-for-gnome](https://github.com/maoschanz/emoji-selector-for-gnome)  
    by maoschanz (GPL-3.0).
*   Clipboard detection pattern informed by  
    [clipboard-indicator](https://github.com/Tudmotu/gnome-shell-extension-clipboard-indicator)  
    by Tudmotu (GPL-2.0+).

## License

Copyright © 2026 Peterson Alves. Licensed under the  
[GNU General Public License v3.0](LICENSE).
