# WinV — GNOME 46–51 Compatibility Specification

**Status:** Implemented (`v1.1.1`) · **Target:** GNOME Shell 46–51 (single ESM codebase)

---

## 1. API Compatibility Matrix (GNOME 46–51)

WinV uses a single ESM source tree (`import` syntax introduced in GNOME 45) and capability checks where GI bindings evolved between GNOME 46 and 51:

| Capability | API Used in WinV | GNOME 46–51 Notes |
|---|---|---|
| Backend and virtual keyboard | `global.stage.context?.get_backend() ?? Clutter.get_default_backend()`, `Clutter.InputDeviceType.KEYBOARD_DEVICE` | Uses stage context on 47+ and the legacy backend on 46. `Clutter.get_default_backend()` was removed in 51. `create_virtual_device()` takes `InputDeviceType`, not the `VirtualDeviceType` capability bitmask. |
| Virtual key synthesis | `seat.create_virtual_device(...)`, `device.notify_keyval(...)`, `Clutter.KeyState.PRESSED/RELEASED` | Real keyboard and pointer paths verified on 50.1 and 51.1 |
| Box orientation | `boxOrientation()` from `compat.js` | Uses `orientation: Clutter.Orientation.*` where exposed; falls back to `vertical` for 46–47. The old property was removed in 51. |
| Immediate menu close | `closePopupMenu()` from `compat.js` | Uses `{animate: false}` in 51+, `PopupAnimation.NONE` on older releases. |
| Terminal detection | `Clutter.InputContentPurpose.TERMINAL`, `Shell.WindowTracker.get_default().focus_app` | Stable across 46–51 |
| Clipboard monitoring | `Meta.SelectionType.SELECTION_CLIPBOARD`, `Meta.Selection::'owner-changed'` | Event-driven (zero polling) |
| Clipboard read/write | `St.Clipboard.get_default()`, `get_content`, `set_text`, `set_content` | Stable across 46–51 |
| Image thumbnail decoding | `GdkPixbuf.Pixbuf.new_from_stream_at_scale_async` + `St.ImageContent` (`set_bytes` / `set_data` arity check) | Guards `St.ImageContent.set_data.length >= 6` (GNOME 48+ CoglContext `set_bytes` vs older `set_data`) |
| Global shortcuts | `global.display.grab_accelerator`, `Main.wm.allowKeybinding`, `KeybindConflictResolver` | Works across Normal, Overview, and Popup action modes |
| UI & Dialogs | `PanelMenu.Button`, `PopupMenu.PopupMenu`, `PopupMenu.PopupMenuManager(box)`, `ModalDialog.ModalDialog` | Checks `dlg.open()` return value (handles GNOME 46/47 `pushModal` failures) |
| Extension / Prefs | `Extension` / `ExtensionPreferences` (ESM), `Gio.Settings`, `gettext` / `ngettext` | Strict process isolation (Shell vs GTK4/Adw) |

---

## 2. Key Technical Decisions

### D1 — Explicit `shell-version` in `metadata.json`
```json
"shell-version": ["46", "47", "48", "49", "50", "51"]
```

### D2 — Virtual Keyboard Backend (`keyboard.js`)
```js
const backend = global.stage.context?.get_backend() ?? Clutter.get_default_backend();
const seat = backend.get_default_seat();
const device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
```

### D3 — `St.ImageContent` Upload Compatibility (`clipboardView.js`)
```js
if (image.set_data.length >= 6) {
    image.set_bytes(global.stage.context.get_backend().get_cogl_context(),
        pixbuf.read_pixel_bytes(), Cogl.PixelFormat.RGBA_8888,
        width, height, pixbuf.get_rowstride());
} else {
    image.set_data(pixbuf.get_pixels(), Cogl.PixelFormat.RGBA_8888,
        width, height, pixbuf.get_rowstride());
}
```

### D4 — Headless Wayland Verification
Runtime verification uses isolated `dbus-run-session`, `GSETTINGS_BACKEND=keyfile`, isolated `LOCPATH` locales, and headless Wayland `gnome-shell` (`bash tests/runtime.sh`) rather than mutating a live desktop or requiring X11 `Alt+F2` restarts.

`bash tests/fedora51.sh --headless` builds Fedora 45 with GNOME 51. The container runs its own system/session D-Bus and a logind fixture; compositor, clipboard, GTK apps and virtual devices are real. `--desktop` adds a Mutter Development Kit window with separate home/settings and a built WinV ZIP, plus local PipeWire/WirePlumber. It shares the host Wayland socket and bridges the clipboard; it is not a full Fedora VM.

The runtime runner detects the installed Shell major version, preferences tests resolve Ubuntu/Fedora private library paths, and the GTK target publishes reports with atomic rename to avoid partial JSON reads.

---

## 3. Verification Status

- **GNOME 50.1 (Wayland, `user` and `ubuntu` modes)**: Verified end-to-end via `tests/check.sh`, `tests/installer.sh`, and `tests/runtime.sh`.
- **GNOME 51.1 (Fedora 45, Wayland, `user` mode)**: Full runtime suite and all six locale phases passed with no WinV warnings/criticals, including native shortcuts, text/image clipboard, automatic paste, tabs/search, card actions, drag, preferences and lifecycle. The user confirmed the interactive session working, including preferences after correcting the D-Bus activation environment in the container launcher.
- **GNOME 46–49**: API compatibility retained with the legacy orientation fallback, image API arity check and modal-open return check; full per-version runtime testing remains pending.
