// WinV preferences — GTK4 / libadwaita.
// Runs in a separate process (org.gnome.Shell.Extensions), so it cannot touch
// gnome-shell globals.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { Prefs } from './constants.js';
import { gettext as _, LANGUAGES, LANGUAGE_AUTO, setupTranslations } from './i18n.js';

export default class WinVPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        const applyLanguage = () => setupTranslations({
            extensionPath: this.path,
            language: settings.get_string(Prefs.LANGUAGE),
            gettext: this.gettext.bind(this),
            ngettext: this.ngettext.bind(this),
        });
        applyLanguage();

        const signalIds = [];
        let activeCancel = null;
        const cancelActiveCapture = (restoreLabel = true) => {
            const fn = activeCancel;
            activeCancel = null;
            fn?.(restoreLabel);
        };
        const setActiveCapture = fn => {
            cancelActiveCapture();
            activeCancel = fn;
        };
        const clearActiveCapture = fn => {
            if (activeCancel === fn)
                activeCancel = null;
        };

        let page = null;
        const buildPage = () => {
            page = new Adw.PreferencesPage({ title: _('WinV'), icon_name: 'edit-paste-symbolic' });
            this._buildShortcuts(page, settings, signalIds, setActiveCapture, clearActiveCapture, cancelActiveCapture);
            this._buildBehaviour(page, settings);
            this._buildLanguage(page, settings);
            window.add(page);
        };
        const disconnectPageSignals = () => {
            for (const id of signalIds)
                settings.disconnect(id);
            signalIds.length = 0;
        };
        buildPage();

        // Rebuild the page in the newly selected language. Deferred to idle so
        // the combo row that triggered the change is not destroyed mid-signal.
        let cleanedUp = false;
        let rebuildId = 0;
        const languageChangedId = settings.connect(`changed::${Prefs.LANGUAGE}`, () => {
            if (rebuildId) return;
            rebuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                rebuildId = 0;
                if (cleanedUp) return GLib.SOURCE_REMOVE;
                cancelActiveCapture(false);
                disconnectPageSignals();
                applyLanguage();
                const oldPage = page;
                buildPage();
                window.set_visible_page(page);
                window.remove(oldPage);
                return GLib.SOURCE_REMOVE;
            });
        });

        const cleanup = (restoreLabel = true) => {
            if (cleanedUp) return;
            cleanedUp = true;
            cancelActiveCapture(restoreLabel);
            if (rebuildId) GLib.source_remove(rebuildId);
            rebuildId = 0;
            settings.disconnect(languageChangedId);
            disconnectPageSignals();
            window._settings = null;
        };
        window.connect('close-request', () => {
            cleanup(true);
            return false;
        });
        window.connect('destroy', () => cleanup(false));
    }

    _buildShortcuts(page, settings, signalIds, setActiveCapture, clearActiveCapture, cancelActiveCapture) {
        const group = new Adw.PreferencesGroup({ title: _('Shortcuts') });

        const enableKeys = new Adw.SwitchRow({
            title: _('Enable shortcuts'),
        });
        const formatAccelLabel = prefKey => {
            const val = settings.get_strv(prefKey)[0];
            if (!val) return null;
            const [ok, keyval, mods] = Gtk.accelerator_parse(val);
            return ok ? Gtk.accelerator_get_label(keyval, mods) : val;
        };
        const updateSubtitle = () => {
            const clipLabel = formatAccelLabel(Prefs.CLIPBOARD_KEYBINDING);
            const emojiLabel = formatAccelLabel(Prefs.EMOJI_KEYBINDING);
            if (clipLabel && emojiLabel) {
                enableKeys.set_subtitle(
                    _('Enable or disable %s and %s globally')
                        .replace('%s', () => clipLabel)
                        .replace('%s', () => emojiLabel),
                );
            } else {
                enableKeys.set_subtitle(_('Enable or disable WinV keyboard shortcuts globally'));
            }
        };
        updateSubtitle();
        signalIds.push(settings.connect(`changed::${Prefs.CLIPBOARD_KEYBINDING}`, updateSubtitle));
        signalIds.push(settings.connect(`changed::${Prefs.EMOJI_KEYBINDING}`, updateSubtitle));
        group.add(enableKeys);

        const clipRow = this._makeShortcutRow(
            _('Open clipboard history'),
            _('Click and press the desired shortcut'),
        );
        const clipBtn = this._makeShortcutButton(
            settings, Prefs.CLIPBOARD_KEYBINDING, clipRow,
            signalIds, setActiveCapture, clearActiveCapture, cancelActiveCapture,
        );
        clipRow.add_suffix(clipBtn);
        clipRow.set_activatable_widget(clipBtn);
        group.add(clipRow);

        const emojiRow = this._makeShortcutRow(
            _('Open emoji picker'),
            _('Click and press the desired shortcut'),
        );
        const emojiBtn = this._makeShortcutButton(
            settings, Prefs.EMOJI_KEYBINDING, emojiRow,
            signalIds, setActiveCapture, clearActiveCapture, cancelActiveCapture,
        );
        emojiRow.add_suffix(emojiBtn);
        emojiRow.set_activatable_widget(emojiBtn);
        group.add(emojiRow);

        page.add(group);

        settings.bind(Prefs.ENABLE_KEYBINDINGS, enableKeys, 'active', Gio.SettingsBindFlags.DEFAULT);
    }

    _makeShortcutRow(title, subtitle) {
        return new Adw.ActionRow({ title, subtitle });
    }

    // Manual key capture so the user can press Super+V (a plain accelerator
    // label can't capture a chord). Robust against modifiers-only presses.
    _makeShortcutButton(settings, prefKey, _row, signalIds, setActiveCapture, clearActiveCapture, cancelActiveCapture) {
        const button = new Gtk.Button({ has_frame: false, valign: Gtk.Align.CENTER });

        const refresh = () => {
            const val = settings.get_strv(prefKey)[0];
            if (val) {
                const [ok, keyval, mods] = Gtk.accelerator_parse(val);
                if (ok) {
                    button.set_label(Gtk.accelerator_get_label(keyval, mods));
                } else {
                    button.set_label(val);
                }
            } else {
                button.set_label(_('Disabled'));
            }
        };
        refresh();

        signalIds.push(settings.connect(`changed::${prefKey}`, refresh));

        let activeEc = null;
        let activeKeyId = 0;

        const finish = (restoreLabel = true) => {
            if (activeEc) {
                if (activeKeyId)
                    activeEc.disconnect(activeKeyId);
                button.remove_controller(activeEc);
                activeEc = null;
                activeKeyId = 0;
            }
            clearActiveCapture(finish);
            if (restoreLabel)
                refresh();
        };

        button.connect('clicked', () => {
            cancelActiveCapture();
            setActiveCapture(finish);
            button.set_label(_('Press shortcut…'));
            const ec = new Gtk.EventControllerKey({
                propagation_phase: Gtk.PropagationPhase.CAPTURE,
            });
            activeEc = ec;
            button.add_controller(ec);

            activeKeyId = ec.connect('key-pressed', (_ec, keyval, keycode, mask) => {
                // Strip Caps/NumLock noise.
                const mods = mask & Gtk.accelerator_get_default_mod_mask();

                // Escape cancels, BackSpace clears.
                if (mods === 0) {
                    if (keyval === Gdk.KEY_Escape) { finish(true); return true; }
                    if (keyval === Gdk.KEY_BackSpace) {
                        settings.set_strv(prefKey, []);
                        finish(true);
                        return true;
                    }
                }

                // Normalize shifted punctuation (e.g. Super+Shift+. -> period instead of greater)
                // so saved accelerators and GTK labels match '<Super><Shift>period'.
                let captureKeyval = keyval;
                if ((mods & Gdk.ModifierType.SHIFT_MASK) && keyval === Gdk.keyval_to_lower(keyval)) {
                    const display = button.get_display() ?? Gdk.Display.get_default();
                    const layout = ec.get_current_event()?.get_layout?.() ?? 0;
                    const [ok, baseKeyval] = display?.translate_key(keycode, mods & ~Gdk.ModifierType.SHIFT_MASK, layout) ?? [false, 0];
                    if (ok && (baseKeyval === Gdk.KEY_period || baseKeyval === Gdk.KEY_comma || baseKeyval === Gdk.KEY_semicolon))
                        captureKeyval = baseKeyval;
                }

                // Require a real key (not modifiers alone): a valid accelerator
                // needs a non-modifier keyval. Gtk.accelerator_valid checks that.
                const accel = Gtk.accelerator_name_with_keycode(button.get_display(), captureKeyval, keycode, mods);
                if (accel && Gtk.accelerator_valid(captureKeyval, mods)) {
                    settings.set_strv(prefKey, [accel]);
                    finish(true);
                    return true;
                }

                // Otherwise it's a modifier alone — keep listening.
                button.set_label(_('Press shortcut…'));
                return true;
            });
        });
        return button;
    }

    _buildBehaviour(page, settings) {
        const group = new Adw.PreferencesGroup({ title: _('Behavior') });

        const historySize = new Adw.SpinRow({
            title: _('History size'),
            subtitle: _('Maximum number of items kept'),
            adjustment: new Gtk.Adjustment({
                lower: 5, upper: 500, step_increment: 5, page_increment: 25, value: 50,
            }),
        });
        group.add(historySize);

        const addSwitch = (key, title, subtitle = null) => {
            const row = new Adw.SwitchRow({ title, subtitle });
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };

        addSwitch(Prefs.CACHE_IMAGES, _('Save images'), _('Include screenshots and copied images'));
        addSwitch(Prefs.PASTE_ON_SELECT, _('Paste automatically'), _('Simulate Ctrl+V in the focused app when selecting an item'));
        addSwitch(Prefs.MOVE_ITEM_FIRST, _('Move reused item to top'));
        addSwitch(Prefs.CONFIRM_CLEAR, _('Confirm before clearing all'));
        addSwitch(Prefs.STRIP_TEXT, _('Trim whitespace from copied text'));
        addSwitch(Prefs.OPEN_AT_CURSOR, _('Open popup at cursor'), _('Turn off to open centered on screen'));

        settings.bind(Prefs.HISTORY_SIZE, historySize, 'value', Gio.SettingsBindFlags.DEFAULT);

        page.add(group);
    }

    _buildLanguage(page, settings) {
        const group = new Adw.PreferencesGroup({ title: _('Language') });
        const ids = [LANGUAGE_AUTO, ...LANGUAGES.map(lang => lang.id)];
        // Language names stay in their own language so users can always find theirs.
        const labels = [_('System default'), ...LANGUAGES.map(lang => lang.name)];
        const row = new Adw.ComboRow({
            title: _('Interface language'),
            subtitle: _('System default follows the desktop language and falls back to English'),
            model: Gtk.StringList.new(labels),
        });
        const current = ids.indexOf(settings.get_string(Prefs.LANGUAGE));
        row.set_selected(current >= 0 ? current : 0);
        row.set_sensitive(settings.is_writable(Prefs.LANGUAGE));
        row.connect('notify::selected', () => {
            const id = ids[row.get_selected()];
            if (id && id !== settings.get_string(Prefs.LANGUAGE))
                settings.set_string(Prefs.LANGUAGE, id);
        });
        group.add(row);
        page.add(group);
    }
}
