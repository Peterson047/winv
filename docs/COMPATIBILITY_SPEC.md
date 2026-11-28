# WinV — GNOME 46–50 Compatibility Specification

**Status:** Implemented (`v1.0.0`) · **Target:** GNOME Shell 46–50 (single ESM codebase)

---

## 1. API Compatibility Matrix (GNOME 46–50)

WinV uses a single ESM source tree (`import` syntax introduced in GNOME 45) and capability sniffing where GI bindings evolved between Mutter/Clutter 14 (GNOME 46) and GNOME 50:

| Capability | API Used in WinV | GNOME 46–50 Notes |
|---|---|---|
| Virtual keyboard device | `Clutter.VirtualDeviceType?.KEYBOARD ?? Clutter.InputDeviceType.KEYBOARD_DEVICE` | Capability fallback handles deprecation of `InputDeviceType` in GNOME 47+ |
| Virtual key synthesis | `seat.create_virtual_device(...)`, `device.notify_keyval(...)`, `Clutter.KeyState.PRESSED/RELEASED` | Stable across 46–50 |
| Terminal detection | `Clutter.InputContentPurpose.TERMINAL`, `Shell.WindowTracker.get_default().focus_app` | Stable across 46–50 |
| Clipboard monitoring | `Meta.SelectionType.SELECTION_CLIPBOARD`, `Meta.Selection::'owner-changed'` | Event-driven (zero polling) |
| Clipboard read/write | `St.Clipboard.get_default()`, `get_content`, `set_text`, `set_content` | Stable across 46–50 |
| Image thumbnail decoding | `GdkPixbuf.Pixbuf.new_from_stream_at_scale_async` + `St.ImageContent` (`set_bytes` / `set_data` arity check) | Guards `St.ImageContent.set_data.length >= 6` (GNOME 48+ CoglContext `set_bytes` vs older `set_data`) |
| Global shortcuts | `global.display.grab_accelerator`, `Main.wm.allowKeybinding`, `KeybindConflictResolver` | Works across Normal, Overview, and Popup action modes |
| UI & Dialogs | `PanelMenu.Button`, `PopupMenu.PopupMenu`, `PopupMenu.PopupMenuManager(box)`, `ModalDialog.ModalDialog` | Checks `dlg.open()` return value (handles GNOME 46/47 `pushModal` failures) |
| Extension / Prefs | `Extension` / `ExtensionPreferences` (ESM), `Gio.Settings`, `gettext` / `ngettext` | Strict process isolation (Shell vs GTK4/Adw) |

---

## 2. Key Technical Decisions

### D1 — Explicit `shell-version` in `metadata.json`
```json
"shell-version": ["46", "47", "48", "49", "50"]
```

### D2 — Virtual Keyboard Capability Sniffing (`keyboard.js`)
```js
const KEYBOARD_DEVICE_TYPE =
    Clutter.VirtualDeviceType?.KEYBOARD ?? Clutter.InputDeviceType.KEYBOARD_DEVICE;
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

---

## 3. Verification Status

- **GNOME 50.1 (Wayland, `user` and `ubuntu` modes)**: Verified end-to-end via `tests/check.sh`, `tests/installer.sh`, and `tests/runtime.sh`.
- **GNOME 46–49**: Static ESM/GI API compatibility verified by symbol guards (`Clutter.VirtualDeviceType?.KEYBOARD`, `St.ImageContent.set_data.length >= 6`, `ModalDialog.open()` return check); full per-version runtime testing pending on GNOME 46–49 hosts/containers.
