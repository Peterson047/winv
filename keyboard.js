// Virtual keyboard: Ctrl+V for applications, Ctrl+Shift+V for terminal input.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// VirtualDeviceType is the modern name (GNOME 47+); InputDeviceType is the
// legacy one (still present as an alias on 50). Prefer the new enum and fall
// back so the same code runs on 46–50.
const KEYBOARD_DEVICE_TYPE =
    Clutter.VirtualDeviceType?.KEYBOARD ?? Clutter.InputDeviceType.KEYBOARD_DEVICE;

export class Keyboard {
    #device;
    #contentPurpose;
    #ready = false;

    constructor() {
        try {
            const seat = Clutter.get_default_backend().get_default_seat();
            this.#device = seat.create_virtual_device(KEYBOARD_DEVICE_TYPE);
            this.#ready = true;
        } catch (e) {
            console.error('WinV: could not create virtual keyboard device:', e);
            this.#ready = false;
        }

        // Track what kind of input the focused field expects, so we can pick the
        // right paste chord (terminals need Ctrl+Shift+V).
        try {
            this.#contentPurpose = Main.inputMethod.content_purpose;
            this._purposeId = Main.inputMethod.connect('notify::content-purpose', (method) => {
                this.#contentPurpose = method.content_purpose;
            });
        } catch (e) {
            console.warn('WinV: could not track input content-purpose:', e);
        }
    }

    get ready() { return this.#ready; }

    get isTerminal() {
        if (this.#contentPurpose === Clutter.InputContentPurpose.TERMINAL) return true;
        const appId = Shell.WindowTracker.get_default().focus_app?.get_id() ?? '';
        return /(?:gnome-terminal|ptyxis|kgx|console|konsole|kitty|alacritty|wezterm|tilix|terminator|xterm)/i.test(appId);
    }

    #notify(keyval, state) {
        // notify_keyval expects microseconds; get_monotonic_time() returns them.
        this.#device.notify_keyval(
            GLib.get_monotonic_time(),
            keyval,
            state);
    }

    press(keyval) { this.#notify(keyval, Clutter.KeyState.PRESSED); }
    release(keyval) { this.#notify(keyval, Clutter.KeyState.RELEASED); }

    // Emit the most reliable paste chord for the current input context.
    // Returns true if attempted.
    paste() {
        if (!this.#ready) return false;
        const terminal = this.isTerminal;
        try {
            this.press(Clutter.KEY_Control_L);
            if (terminal) this.press(Clutter.KEY_Shift_L);
            this.press(Clutter.KEY_v);
        } finally {
            this.release(Clutter.KEY_v);
            if (terminal) this.release(Clutter.KEY_Shift_L);
            this.release(Clutter.KEY_Control_L);
        }
        return true;
    }

    destroy() {
        if (this._purposeId) Main.inputMethod.disconnect(this._purposeId);
        this._purposeId = null;
        if (this.#device) this.#device.run_dispose();
        this.#device = null;
        this.#ready = false;
    }
}
