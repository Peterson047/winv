# WinV 1.0.0

Release `v1.0.0` (GNOME Shell 46–50).

## Core Fixes & Persistence

- Restore text, image bytes, pins, tags and timestamps after logout/restart.
- Flush pending changes on `disable()`; propagate `Gio.Cancellable` to async startup reads (`registry.read`, `readRecentEmojis`, `emoji.json`) so cancelled reads never trigger corrupt-history backups.
- Commit registry and image files atomically; serialize saves and clean orphaned blobs only after commit.
- Preserve corrupt history as a separate `0600` backup (refusing symlinks, non-regular files, and oversized payloads) before accepting new copies.
- Prevent stale clipboard reads from overtaking newer copies; apply whitespace trimming.
- Use one launcher for panel clicks and keyboard shortcuts; avoid GNOME 50's competing panel gesture.
- Restore application focus before sending `Ctrl+V` (`Ctrl+Shift+V` for terminal input), and cancel pending pastes if the target window changes or the popup reopens.

## Mac Interface Reference

- Reference-style 330×450 logical-pixel popup, branded `WinV Clipboard` title, circular controls, and blue-underlined **Clipboard**, **Emojis**, **Kaomojis**, **Symbols**, and **Pinned** tabs.
- Cursor positioning clamped to the pointer's monitor work area using exact `BoxPointer` preferred dimensions, zero `-arrow-border-radius` X offset, and locked `St.Side.TOP` anchoring so bottom-edge cursors never double-flip the popup upward; centered mode centers properly.
- Drag moves the positioning anchor so layout changes do not snap the popup back.
- Rounded text/image cards with O(1) bounded preview slicing, in-place row reconciliation, instance-scoped `St.ImageContent` thumbnail caching, pin controls, and a floating three-dot action menu.
- Seven-column emoji tiles with visible spacing, labeled Recent/All sections, and bundled symbolic category icons.
- Load additional emoji rows on scroll instead of dropping results after a fixed limit.

## Internationalization (`en`, `pt_BR`, `es`)

- Complete English (`en`) base strings with `pt_BR` and `es` gettext catalogs compiled to `locale/{pt_BR,es}/LC_MESSAGES/winv.mo` and bundled in the release ZIP.
- Multilingual keyword search across **Emojis**, **Kaomojis**, and **Symbols** with NFD diacritic stripping and debounced search updates.

## Shortcut Conflict Resolution & Fallback

- Detect conflicting GNOME Shell, WM, Mutter/Wayland, `media-keys` (built-in and custom), and IBus shortcuts with safe schema/type/relocatable-path checks.
- Scrollable, dynamically updating confirmation dialog asks before replacing system/custom shortcuts, remembers approved conflicts, and restores original bindings cleanly on `disable()`.
- Declining the conflict dialog leaves all external shortcuts untouched and automatically switches conflicting WinV shortcuts to `<Super><Shift>v` and/or `<Super><Shift>period` (immediately active and visible in Preferences).

## Security Hardening & EGO Lifecycle Symmetry

- `Registry` enforces `0700` non-symlink `CACHE_DIR`, `NOFOLLOW_SYMLINKS` regular-file bounded (`<= 10 MiB`) reads/copies, and strict tag/mimetype/history-size bounds.
- `icons.js` validates icon names against `/^[a-z0-9-]+$/` and exposes `clearIconCache()` called in `disable()`.
- Symmetric teardown across all views (`WinvContent`, `ClipboardView`, `EmojiView`, `CharacterView`), `WinVIndicator`, `DialogManager`, `KeybindConflictResolver`, `Keyboard`, `ClipboardManager`, and `WinVPrefs`.

## Installation & Build

- `scripts/build.sh` validates PO/POT catalogs (with `babel` or pure-stdlib fallback), compiles `.mo` catalogs and GSettings schemas, packs only explicit runtime assets, verifies ZIP safety/bounds, and writes `dist/SHA256SUMS` atomically.
- `install.sh` supports remote release installs and `--local` (verifying sibling `SHA256SUMS` or `--checksum`), enforces bounded manual ZIP extraction (`<= 64 MiB`), rejects symlinks/special files/path traversal, and preserves existing history and settings.

## Validation

Run `bash tests/check.sh`, `bash tests/installer.sh`, `bash tests/runtime.sh`, `WINV_TEST_SESSION_MODE=ubuntu bash tests/runtime.sh`, and `bash scripts/build.sh`.
Native Shell runtime coverage is GNOME 50.1 / Wayland (`user` and `ubuntu` modes). GNOME 46–49 declare compatible ESM/GI APIs and remain to be tested on their respective Shell versions.
