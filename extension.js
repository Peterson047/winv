// WinV — Windows-style clipboard history (Win+V) + emoji picker (Win+.)
// GNOME 50 / ESM entry point.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { Prefs, normalizeSearch } from './constants.js';
import { gettext as _, ngettext, setupTranslations, resetTranslations } from './i18n.js';
import { Registry, ClipboardEntry } from './registry.js';
import { ClipboardManager } from './clipboardManager.js';
import { Keyboard } from './keyboard.js';
import { WinVIndicator } from './panelIndicator.js';
import { KeybindConflictResolver, acceleratorId, formatAccelerator } from './keybindConflict.js';
import { ConfirmDialog } from './confirmDialog.js';
import { clearIconCache } from './icons.js';

const TAB = { CLIPBOARD: 'clipboard', EMOJI: 'emoji' };
const FALLBACK_CLIPBOARD_ACCEL = '<Super><Shift>v';
const FALLBACK_EMOJI_ACCEL = '<Super><Shift>period';

export default class WinVExtension extends Extension {
    enable() {
        try {
            this._enable();
        } catch (e) {
            this.disable();
            throw e;
        }
    }

    _enable() {
        const lifecycle = this._lifecycle = {};
        this._boundKeys = new Map();
        this._declinedConflicts = new Set();
        this._pendingConflictAsk = [];
        this._updatingKeybindings = false;
        this._lastConflictDesc = null;
        this._shortcutRetryCount = 0;
        this._acceleratorActivatedId = global.display.connect('accelerator-activated', (_display, action) => {
            for (const binding of this._boundKeys.values()) {
                if (binding.action === action) { binding.handler(); break; }
            }
        });
        this._loadCancellable = new Gio.Cancellable();
        this._settings = this.getSettings();
        this._applyLanguage();
        this._languageChangedId = this._settings.connect(
            `changed::${Prefs.LANGUAGE}`, () => this._onLanguageChanged());
        this._registry = new Registry({ settings: this._settings, uuid: this.uuid });
        this._manager = new ClipboardManager({ settings: this._settings, registry: this._registry });
        this._keyboard = new Keyboard();
        this._pasteTimeoutId = null;

        // Load persisted history + start listening for clipboard changes.
        // Capture the manager locally: disable() may run before init() resolves,
        // in which case start() must not touch a nulled _manager (it would throw
        // a noisy TypeError in the journal on every fast enable/disable).
        const manager = this._manager;
        manager.init(this._loadCancellable)
            .then(() => { if (manager === this._manager && !manager._destroyed) manager.start(); })
            .catch(e => console.error('WinV init:', e));

        // Preload emoji data so the emoji tab opens fast.
        this._emojiData = [];
        this._loadEmojiData();

        this._recentEmojis = [];
        this._registry.readRecentEmojis(this._loadCancellable).then(emojis => {
            if (this._lifecycle !== lifecycle) return;
            this._recentEmojis = emojis;
            this._indicator?.refreshRecentEmojis();
        }).catch(e => console.error('WinV: load recent emojis failed:', e));

        // Top-bar indicator — owns the PopupMenu (the popup window).
        this._indicator = new WinVIndicator(() => this.open(TAB.CLIPBOARD));
        Main.panel.addToStatusArea('winv', this._indicator, 1, 'right');

        // Keybindings
        // Detect any system shortcut that collides with ours, ask once for user
        // approval, and restore original bindings cleanly when disabled.
        this._keybindResolver = new KeybindConflictResolver();
        this._keybindResolver.watch(() => this._queueKeybindingSync());
        this._syncKeybindings();
        // Let native settings/key grabs settle before the final registration.
        this._queueKeybindingSync();
        this._startupCompleteId = Main.layoutManager.connect('startup-complete', () => this._queueKeybindingSync());
        this._enableKeysChangedId = this._settings.connect(
            `changed::${Prefs.ENABLE_KEYBINDINGS}`, () => {
                if (this._settings.get_boolean(Prefs.ENABLE_KEYBINDINGS))
                    this._declinedConflicts.clear();
                this._shortcutRetryCount = 0;
                this._syncKeybindings();
            });
        // Re-resolve conflicts if the user remaps either shortcut or edits approvals in prefs/settings.
        this._approvalsChangedId = this._settings.connect(
            `changed::${Prefs.SHORTCUT_CONFLICT_APPROVALS}`, () => {
                this._shortcutRetryCount = 0;
                this._queueKeybindingSync();
            });
        this._clipKeyChangedId = this._settings.connect(
            `changed::${Prefs.CLIPBOARD_KEYBINDING}`, () => this._onShortcutRemapped(Prefs.CLIPBOARD_KEYBINDING));
        this._emojiKeyChangedId = this._settings.connect(
            `changed::${Prefs.EMOJI_KEYBINDING}`, () => this._onShortcutRemapped(Prefs.EMOJI_KEYBINDING));
    }

    disable() {
        this._lifecycle = null;
        this._lastConflictDesc = null;
        this._updatingKeybindings = false;
        if (this._conflictDialog) {
            const dlg = this._conflictDialog;
            this._conflictDialog = null;
            dlg.destroy();
        }
        this._pendingConflictAsk = [];
        if (this._keybindingSyncId) GLib.source_remove(this._keybindingSyncId);
        this._keybindingSyncId = null;
        if (this._shortcutRetryId) GLib.source_remove(this._shortcutRetryId);
        this._shortcutRetryId = null;
        if (this._startupCompleteId) Main.layoutManager.disconnect(this._startupCompleteId);
        this._startupCompleteId = null;
        this._loadCancellable?.cancel();
        this._loadCancellable = null;
        if (this._indicator) {
            this._indicator.close();
            this._indicator.destroy();
            this._indicator = null;
        }
        if (this._manager)  { this._manager.stop();     this._manager = null; }
        if (this._keyboard) { this._keyboard.destroy(); this._keyboard = null; }
        // Cancel any pending auto-paste so it doesn't fire on torn-down state.
        if (this._pasteTimeoutId) {
            GLib.source_remove(this._pasteTimeoutId);
            this._pasteTimeoutId = null;
        }
        if (this._enableKeysChangedId) {
            this._settings.disconnect(this._enableKeysChangedId);
            this._enableKeysChangedId = null;
        }
        if (this._approvalsChangedId) {
            this._settings.disconnect(this._approvalsChangedId);
            this._approvalsChangedId = null;
        }
        if (this._clipKeyChangedId) {
            this._settings.disconnect(this._clipKeyChangedId);
            this._clipKeyChangedId = null;
        }
        if (this._emojiKeyChangedId) {
            this._settings.disconnect(this._emojiKeyChangedId);
            this._emojiKeyChangedId = null;
        }
        if (this._languageChangedId) {
            this._settings.disconnect(this._languageChangedId);
            this._languageChangedId = null;
        }
        this._unbindAll();
        this._boundKeys?.clear();
        this._declinedConflicts?.clear();
        this._blockedShortcuts = null;
        if (this._acceleratorActivatedId) global.display.disconnect(this._acceleratorActivatedId);
        this._acceleratorActivatedId = null;
        // Restore the shell's original bindings (e.g. put Super+V back on the
        // message tray) before tearing down.
        if (this._keybindResolver) {
            this._keybindResolver.destroy();
            this._keybindResolver = null;
        }
        clearIconCache();
        this._registry = null;
        this._settings = null;
        this._pasteTargetWindow = null;
        this._emojiData = [];
        this._recentEmojis = [];
        resetTranslations();
    }

    // ---- language ---------------------------------------------------------

    // "auto" follows the desktop language through the Shell's gettext; any
    // other supported value loads WinV's own catalog (see i18n.js).
    _applyLanguage() {
        setupTranslations({
            extensionPath: this.path,
            language: this._settings.get_string(Prefs.LANGUAGE),
            gettext: this.gettext.bind(this),
            ngettext: this.ngettext.bind(this),
        });
    }

    _onLanguageChanged() {
        if (!this._lifecycle || !this._settings) return;
        this._applyLanguage();
        // Drop the built popup so the next open renders in the new language.
        // Dialogs and notifications pick up the language the next time they appear.
        this._indicator?.resetContent();
    }

    // ---- keybindings ------------------------------------------------------

    _queueKeybindingSync() {
        if (!this._lifecycle || this._keybindingSyncId) return;
        this._keybindingSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._keybindingSyncId = null;
            if (this._lifecycle) this._syncKeybindings();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncKeybindings() {
        if (!this._lifecycle || !this._settings || !this._keybindResolver) return;
        const enabled = this._settings.get_boolean(Prefs.ENABLE_KEYBINDINGS);
        const desired = new Set(enabled ? [
            ...this._settings.get_strv(Prefs.CLIPBOARD_KEYBINDING),
            ...this._settings.get_strv(Prefs.EMOJI_KEYBINDING),
        ].filter(Boolean) : []);
        this._blockedShortcuts = enabled ? this._resolveKeybindConflicts() : new Set();
        for (const [accel, binding] of this._boundKeys) {
            if (!desired.has(accel) || this._blockedShortcuts.has(acceleratorId(accel)))
                this._unbindAccelerator(accel, binding);
        }
        if (enabled) {
            const clipboardReady = this._bindKey(Prefs.CLIPBOARD_KEYBINDING, () => this.open(TAB.CLIPBOARD));
            const emojiReady = this._bindKey(Prefs.EMOJI_KEYBINDING, () => this.open(TAB.EMOJI));
            // GSettings can release a competing native grab on the next loop.
            // Retry missing grabs only; never drop working shortcuts to retry.
            if ((!clipboardReady || !emojiReady) && !this._shortcutRetryId) {
                if (this._shortcutRetryCount++ < 10) {
                    this._shortcutRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                        this._shortcutRetryId = null;
                        if (this._lifecycle) this._syncKeybindings();
                        return GLib.SOURCE_REMOVE;
                    });
                } else {
                    console.warn('WinV: shortcut still owned by another service; check shortcut settings');
                }
            } else if (clipboardReady && emojiReady) {
                this._shortcutRetryCount = 0;
            }
        } else {
            this._pendingConflictAsk = [];
            this._lastConflictDesc = null;
            if (this._conflictDialog) {
                const dlg = this._conflictDialog;
                this._conflictDialog = null;
                dlg.close();
            }
            if (this._shortcutRetryId) GLib.source_remove(this._shortcutRetryId);
            this._shortcutRetryId = null;
            this._shortcutRetryCount = 0;
            this._keybindResolver.releaseAll();
        }
    }

    // When a shortcut is remapped in prefs, sync keybindings:
    // return the old accelerator to its previous owner, check the new one, and re-bind.
    _onShortcutRemapped(changedKey) {
        if (this._updatingKeybindings) return;
        if (!changedKey) {
            this._declinedConflicts.clear();
        } else {
            const otherKey = changedKey === Prefs.CLIPBOARD_KEYBINDING
                ? Prefs.EMOJI_KEYBINDING
                : Prefs.CLIPBOARD_KEYBINDING;
            const keepAccelIds = new Set(
                this._settings.get_strv(otherKey).filter(Boolean).map(acceleratorId),
            );
            for (const id of [...this._declinedConflicts]) {
                const accelPart = id.slice(id.lastIndexOf('|') + 1);
                if (!keepAccelIds.has(accelPart))
                    this._declinedConflicts.delete(id);
            }
        }
        this._shortcutRetryCount = 0;
        this._syncKeybindings();
    }

    _declinePendingConflicts() {
        const ask = this._pendingConflictAsk ?? [];
        if (!ask.length || !this._lifecycle) return;

        const toSwitch = [];
        for (const [prefKey, fallbackAccel] of [
            [Prefs.CLIPBOARD_KEYBINDING, FALLBACK_CLIPBOARD_ACCEL],
            [Prefs.EMOJI_KEYBINDING, FALLBACK_EMOJI_ACCEL],
        ]) {
            const current = this._settings.get_strv(prefKey).filter(Boolean);
            const matching = ask.filter(c =>
                current.some(a => acceleratorId(a) === acceleratorId(c.accel)),
            );
            if (!matching.length) continue;

            const fallbackId = acceleratorId(fallbackAccel);
            const alreadyFallback = current.length > 0 &&
                current.every(a => acceleratorId(a) === fallbackId);
            if (alreadyFallback || !this._settings.is_writable(prefKey)) {
                for (const conflict of matching)
                    this._declinedConflicts.add(conflict.id);
            } else {
                toSwitch.push([prefKey, fallbackAccel]);
            }
        }

        if (toSwitch.length > 0) {
            this._updatingKeybindings = true;
            try {
                for (const [prefKey, fallbackAccel] of toSwitch)
                    this._settings.set_strv(prefKey, [fallbackAccel]);
            } finally {
                this._updatingKeybindings = false;
            }

            const labels = toSwitch.map(([, accel]) => formatAccelerator(accel)).join(', ');
            Main.notify(
                _('WinV'),
                ngettext(
                    'Conflicting shortcut switched to %s (editable in Preferences).',
                    'Conflicting shortcuts switched to %s (editable in Preferences).',
                    toSwitch.length,
                ).replace('%s', () => labels),
            );
        }

        this._shortcutRetryCount = 0;
        this._syncKeybindings();
    }

    _formatConflictDescription(ask) {
        const header = ngettext(
            'This shortcut is already in use:',
            'These shortcuts are already in use:',
            ask.length,
        );
        const details = ask.map(conflict =>
            `${formatAccelerator(conflict.accel)} — ${conflict.label}`).join('\n');
        const footer = _('If you confirm, WinV will use these shortcuts while active. When disabled, your previous shortcuts will be restored.');
        return `${header}\n\n${details}\n\n${footer}`;
    }

    // Check our desired accelerators against system/IBus/custom bindings, ask
    // for approval before replacing any conflicting binding, and apply approved ones.
    _resolveKeybindConflicts() {
        const accels = [
            ...this._settings.get_strv(Prefs.CLIPBOARD_KEYBINDING),
            ...this._settings.get_strv(Prefs.EMOJI_KEYBINDING),
        ].filter(Boolean);
        const approvals = new Set(this._settings.get_strv(Prefs.SHORTCUT_CONFLICT_APPROVALS));
        const conflicts = this._keybindResolver.findConflicts(accels);
        const pending = conflicts.filter(conflict => !approvals.has(conflict.id));
        const blockedIds = new Set(pending.map(conflict => acceleratorId(conflict.accel)));
        const claimable = accels.filter(accel => !blockedIds.has(acceleratorId(accel)));
        this._keybindResolver.sync(claimable, approvals);

        const ask = pending.filter(conflict => !this._declinedConflicts.has(conflict.id));
        this._pendingConflictAsk = ask;
        if (ask.length && !Main.layoutManager._startingUp) {
            const desc = this._formatConflictDescription(ask);
            if (this._conflictDialog) {
                if (desc !== this._lastConflictDesc) {
                    this._lastConflictDesc = desc;
                    this._conflictDialog.setDescription(desc);
                }
            } else {
                this._indicator?.close();
                let handled = false;
                this._lastConflictDesc = desc;
                const dialog = this._conflictDialog = new ConfirmDialog(
                    _('Use these shortcuts in WinV?'),
                    desc,
                    _('Use in WinV'),
                    _('Keep current'),
                    () => {
                        if (handled) return;
                        handled = true;
                        if (this._conflictDialog === dialog) {
                            this._conflictDialog = null;
                            this._lastConflictDesc = null;
                        }
                        if (!this._lifecycle) return;
                        const approved = new Set(this._settings.get_strv(Prefs.SHORTCUT_CONFLICT_APPROVALS));
                        for (const conflict of this._pendingConflictAsk ?? []) approved.add(conflict.id);
                        this._settings.set_strv(Prefs.SHORTCUT_CONFLICT_APPROVALS, [...approved]);
                        this._shortcutRetryCount = 0;
                        this._queueKeybindingSync();
                    },
                    () => {
                        if (handled) return;
                        handled = true;
                        if (this._conflictDialog === dialog) {
                            this._conflictDialog = null;
                            this._lastConflictDesc = null;
                        }
                        if (!this._lifecycle) return;
                        this._declinePendingConflicts();
                    },
                );
                dialog.connect('closed', () => {
                    const wasActive = this._conflictDialog === dialog;
                    if (wasActive) {
                        this._conflictDialog = null;
                        this._lastConflictDesc = null;
                    }
                    if (!handled && !dialog._winvActionTaken && wasActive && this._lifecycle) {
                        handled = true;
                        this._declinePendingConflicts();
                    }
                });
                if (!dialog.open()) {
                    if (this._conflictDialog === dialog) {
                        this._conflictDialog = null;
                        this._lastConflictDesc = null;
                    }
                    dialog.destroy();
                }
            }
        } else if (!ask.length && this._conflictDialog) {
            const dialog = this._conflictDialog;
            this._conflictDialog = null;
            this._lastConflictDesc = null;
            dialog.close();
        }
        return blockedIds;
    }

    _bindKey(keyName, handler) {
        let ready = true;
        for (const accel of this._settings.get_strv(keyName).filter(Boolean)) {
            if (this._blockedShortcuts?.has(acceleratorId(accel))) continue;
            const existing = this._boundKeys.get(accel);
            if (existing) { existing.handler = handler; continue; }
            const action = global.display.grab_accelerator(accel, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
            if (action === Meta.KeyBindingAction.NONE) { ready = false; continue; }
            const name = Meta.external_binding_name_for_action(action);
            Main.wm.allowKeybinding(name,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
            this._boundKeys.set(accel, {action, name, handler});
            console.log(`WinV: registered ${keyName} (compositor action ${action})`);
        }
        return ready;
    }

    _unbindAccelerator(accel, binding) {
        global.display.ungrab_accelerator(binding.action);
        Main.wm.allowKeybinding(binding.name, Shell.ActionMode.NONE);
        this._boundKeys.delete(accel);
    }

    _unbindAll() {
        for (const [accel, binding] of this._boundKeys ?? [])
            this._unbindAccelerator(accel, binding);
    }

    // ---- popup launcher ---------------------------------------------------

    open(tab) {
        if (!this._indicator) return;
        if (Main.overview.visible) Main.overview.hide();
        if (this._pasteTimeoutId) {
            GLib.source_remove(this._pasteTimeoutId);
            this._pasteTimeoutId = null;
        }
        // Toggle behavior: switch tabs if already open on a different tab,
        // otherwise close the popup.
        if (this._indicator.isOpen) {
            if (tab && this._indicator.activeTab !== tab) {
                this._indicator.switchTab(tab);
                return;
            }
            this._indicator.close();
            return;
        }
        this._pasteTargetWindow = global.display.focus_window;
        this._indicator.openAtCursor(tab || TAB.CLIPBOARD, this._context());
    }

    _context() {
        return {
            manager: this._manager,
            settings: this._settings,
            extension: this,
            popup: this._indicator,
            emojiData: this._emojiData,
            onClosed: () => this._indicator?.close(),
        };
    }

    // Load emoji.json (bundled) once, in the background.
    _loadEmojiData() {
        const path = `${this.path}/emoji.json`;
        const file = Gio.File.new_for_path(path);
        const lifecycle = this._lifecycle;
        file.load_contents_async(this._loadCancellable, (obj, res) => {
            try {
                const [ok, bytes] = obj.load_contents_finish(res);
                if (!ok || lifecycle !== this._lifecycle) return;
                const text = new TextDecoder().decode(bytes);
                this._emojiData = JSON.parse(text);

                // Pre-process normalized keywords and variation-stripped chars for fast searching
                for (const emoji of this._emojiData) {
                    emoji.normalizedKeywords = emoji.keywords ? emoji.keywords.map(normalizeSearch) : [];
                    emoji._cleanChar = emoji.char.replace(/\ufe0f/g, '');
                }

                if (this._indicator) {
                    this._indicator.setEmojiData(this._emojiData);
                }
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.error('WinV: emoji.json load failed:', e);
            }
        });
    }

    // ---- helpers used by views -------------------------------------------

    // Recently-used emojis (newest first, capped at 16 entries and persisted to recent_emojis.json).
    _recentEmojis = [];
    get recentEmojis() { return this._recentEmojis; }
    pushRecentEmoji(emoji) {
        if (!this._lifecycle || !this._registry) return;
        // Dedup by char, then unshift. Cap at 16 entries.
        this._recentEmojis = this._recentEmojis.filter(e => e.char !== emoji.char);
        this._recentEmojis.unshift(emoji);
        if (this._recentEmojis.length > 16)
            this._recentEmojis.length = 16;
        this._indicator?.refreshRecentEmojis();
        this._registry.writeRecentEmojis(this._recentEmojis).catch(e => console.error(e));
    }

    _closeAndPaste(closePopup) {
        const keyFocus = global.stage.get_key_focus();
        const focusWasInPopup = keyFocus && this._indicator?.menu?.actor?.contains(keyFocus);
        if (closePopup) closePopup();
        // St.Entry can retain stage focus after its menu is hidden. In that
        // case Ctrl+V goes back to the emoji search instead of the application.
        if (focusWasInPopup) global.stage.set_key_focus(null);
        if (!this._lifecycle || !this._settings) return;
        if (this._settings.get_boolean(Prefs.PASTE_ON_SELECT))
            this._schedulePaste(() => this.pasteIntoFocus());
    }

    copyAndPaste(text, closePopup) {
        if (!this._lifecycle || !this._manager) return;
        this._manager.selectItem(new ClipboardEntry('text/plain;charset=utf-8', text));
        this._closeAndPaste(closePopup);
    }

    commitEmoji(char, closePopup) {
        this.copyAndPaste(char, closePopup);
    }

    // Schedule a paste/commit shortly after closing the popup (gives the target
    // app time to regain focus). Tracked so disable() can cancel a pending paste
    // instead of firing it on a torn-down extension (which would null-deref
    // _settings/_keyboard). One slot — a new paste cancels any pending one.
    _schedulePaste(fn) {
        if (this._pasteTimeoutId)
            GLib.source_remove(this._pasteTimeoutId);
        const target = this._pasteTargetWindow;
        const deadline = GLib.get_monotonic_time() + 1_000_000;
        this._pasteTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            // Guard: disable() may have run during the delay.
            if (!this._settings || !target || global.display.focus_window !== target) {
                this._pasteTimeoutId = null;
                return GLib.SOURCE_REMOVE;
            }
            const [, , modifiers] = global.get_pointer();
            const held = modifiers & (Clutter.ModifierType.CONTROL_MASK |
                Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.MOD1_MASK |
                Clutter.ModifierType.SUPER_MASK);
            if (held || Main.modalCount > 0) {
                if (GLib.get_monotonic_time() < deadline) return GLib.SOURCE_CONTINUE;
                this._pasteTimeoutId = null;
                Main.notify(_('WinV'), _('Copied — press Ctrl+V.'));
                return GLib.SOURCE_REMOVE;
            }
            this._pasteTimeoutId = null;
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    pasteIntoFocus() {
        if (!this._keyboard?.ready) {
            Main.notify(_('WinV'), _('Copied — press Ctrl+V.'));
            return;
        }
        this._keyboard.paste();
    }
}
