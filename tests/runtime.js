// This extension runs only in the isolated headless GNOME started by runtime.sh.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ClipboardEntry} from '../winv@peterson047.github.io/registry.js';

const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

function check(condition, message) {
    if (!condition) throw new Error(message);
}

async function waitUntil(predicate, timeoutMs = 4000, message = 'Timed out waiting for condition') {
    const deadline = GLib.get_monotonic_time() + timeoutMs * 1000;
    while (GLib.get_monotonic_time() < deadline) {
        const result = predicate();
        if (result) return result;
        await wait(25);
    }
    const finalResult = predicate();
    if (!finalResult) throw new Error(message);
    return finalResult;
}

const root = GLib.getenv('WINV_TEST_ROOT');
const read = path => JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
let sequence = 0;

async function command(action, fields = {}) {
    const id = ++sequence;
    GLib.file_set_contents(`${root}/command.json`, JSON.stringify({id, action, ...fields}));
    for (let i = 0; i < 120; i++) {
        if (Gio.File.new_for_path(`${root}/target.json`).query_exists(null) && read(`${root}/target.json`).ack === id) return;
        await wait(30);
    }
    throw new Error(`GTK target did not acknowledge ${action}`);
}

async function screenshot(name) {
    const stream = Gio.File.new_for_path(`${root}/${name}.png`).replace(null, false, Gio.FileCreateFlags.NONE, null);
    const indicator = Main.extensionManager.lookup('winv@peterson047.github.io')?.stateObj?._indicator;
    if (!['card-actions', 'drag-shadow', 'drag-straddle', 'shortcut-conflicts', 'bottom-cursor'].includes(name) && indicator?.isOpen) {
        const actor = indicator.menu.actor;
        const [x, y] = actor.get_transformed_position();
        await new Shell.Screenshot().screenshot_area(Math.max(0, Math.floor(x)),
            Math.max(0, Math.floor(y)), Math.ceil(actor.width), Math.ceil(actor.height), stream);
    } else {
        await new Shell.Screenshot().screenshot(false, stream);
    }
    stream.close(null);
}

function assertNoTruncation(dialog) {
    check(dialog && dialog._descLabel, 'Conflict dialog missing _descLabel');
    check(dialog._descLabel.clutter_text.ellipsize === Pango.EllipsizeMode.NONE,
        'Conflict dialog description must have EllipsizeMode.NONE');
    check(!dialog._descLabel.clutter_text.get_layout().is_ellipsized(),
        'Conflict dialog description layout is ellipsized');
    check(dialog._descScroll instanceof St.ScrollView,
        'Conflict dialog description must be wrapped in St.ScrollView');
}

function pressShortcut(keyboard, mods, keyval) {
    for (const mod of mods)
        keyboard.notify_keyval(GLib.get_monotonic_time(), mod, 1);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, 1);
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, 0);
    for (const mod of [...mods].reverse())
        keyboard.notify_keyval(GLib.get_monotonic_time(), mod, 0);
}

async function runPrefsCheck(extPath, localeKey, checkFallback = false) {
    const argv = ['gjs', '-m', `${root}/prefs_check.js`, extPath, localeKey];
    if (checkFallback) argv.push('--check-fallback');
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    const privateLibDirs = ['/usr/lib64/gnome-shell', '/usr/lib/gnome-shell']
        .filter(path => GLib.file_test(path, GLib.FileTest.IS_DIR));
    launcher.setenv('GI_TYPELIB_PATH', [
        ...privateLibDirs.map(path => `${path}/girepository-1.0`),
        GLib.getenv('GI_TYPELIB_PATH'),
    ].filter(Boolean).join(':'), true);
    launcher.setenv('LD_LIBRARY_PATH', [
        ...privateLibDirs, GLib.getenv('LD_LIBRARY_PATH'),
    ].filter(Boolean).join(':'), true);
    const proc = launcher.spawnv(argv);
    const [stdout, stderr] = await new Promise((resolve, reject) => {
        proc.communicate_utf8_async(null, null, (obj, res) => {
            try {
                const [, out, err] = obj.communicate_utf8_finish(res);
                resolve([out ?? '', err ?? '']);
            } catch (e) {
                reject(e);
            }
        });
    });
    check(proc.get_successful(), `prefs_check.js failed (${localeKey}): ${stderr || stdout}`);
    console.log(`WINV-TEST ${stdout.trim()}`);
}

function findConfirmDialogActor(rootActor = Main.uiGroup) {
    if (rootActor._titleLabel && rootActor._descLabel && rootActor.okButton && rootActor.cancelButton)
        return rootActor;
    for (const child of rootActor.get_children?.() ?? []) {
        const found = findConfirmDialogActor(child);
        if (found) return found;
    }
    return null;
}

function detectLocaleKey() {
    const raw = GLib.getenv('WINV_TEST_LOCALE') || GLib.getenv('LANGUAGE') || GLib.getenv('LC_ALL') || GLib.getenv('LANG') || 'C.UTF-8';
    if (raw.startsWith('pt_BR')) return 'pt_BR';
    if (raw.startsWith('es')) return 'es';
    if (raw.startsWith('zh_CN') || raw === 'zh') return 'zh_CN';
    return 'en';
}

export default class RuntimeTest extends Extension {
    enable() {
        // The Ubuntu extension manager rebases later extensions when WinV is
        // toggled. Keep the existing async test alive instead of starting it twice.
        if (this._started) return;
        this._started = true;
        this._id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3500, () => {
            this._id = 0;
            this.run().then(() => {
                GLib.file_set_contents(`${root}/PASS`, 'passed');
                console.log('WINV-TEST PASS');
            }).catch(e => console.error('WINV-TEST FAIL', e, e.stack)).finally(async () => {
                Main.extensionManager.lookup('winv@peterson047.github.io')?.stateObj?._indicator?.close();
                if (this._target) {
                    this._target.force_exit();
                    this._target = null;
                }
                await wait(200);
                global.context.terminate();
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._id) GLib.source_remove(this._id);
    }

    async run() {
        const phase = GLib.getenv('WINV_TEST_PHASE') || 'full';
        const uuid = 'winv@peterson047.github.io';
        const record = Main.extensionManager.lookup(uuid);
        check(record?.state === 1, `Extension not ACTIVE: ${record?.error}`);
        const ext = record.stateObj;

        if (GLib.getenv('WINV_TEST_SESSION_MODE') === 'ubuntu') {
            const dock = Main.extensionManager.lookup('ubuntu-dock@ubuntu.com');
            check(dock?.state === 1, `Expected ubuntu-dock@ubuntu.com ACTIVE in ubuntu mode, got state=${dock?.state}`);
        }

        if (phase === 'i18n') {
            await this.runI18nPhase(uuid, ext);
            return;
        }
        await this.runFullPhase(uuid, ext);
    }

    async runFullPhase(uuid, ext) {
        Main.overview.hide();
        await wait(300);

        const native = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        const media = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.media-keys'});
        const fixtureClipPath = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/winv-fixture/';
        const fixtureEmojiPath = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/winv-fixture-emoji/';
        const legacy = new Gio.Settings({
            schema_id: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
            path: fixtureClipPath,
        });
        const legacyEmoji = new Gio.Settings({
            schema_id: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
            path: fixtureEmojiPath,
        });
        const ibus = ext._keybindResolver._targets.find(t =>
            t.schemaId === 'org.freedesktop.ibus.panel.emoji' && t.key === 'hotkey');
        const ibusUnicode = ext._keybindResolver._targets.find(t =>
            t.schemaId === 'org.freedesktop.ibus.panel.emoji' && t.key === 'unicode-hotkey');

        // T1 — Startup conflicts & non-truncating dynamic dialog
        const dialog = await waitUntil(() => ext._conflictDialog, 4000, 'Startup conflict dialog did not open');
        assertNoTruncation(dialog);
        const initialDesc = dialog._descLabel.get_text();
        check(initialDesc.includes('GNOME Notifications'), `Expected GNOME Notifications in conflict dialog: ${initialDesc}`);

        legacy.set_string('name', 'Clipboard antigo (teste)');
        legacy.set_string('command', '/usr/bin/false');
        legacy.set_string('binding', '<Super>v');
        legacyEmoji.set_string('name', 'Emoji antigo (teste)');
        legacyEmoji.set_string('command', '/usr/bin/false');
        legacyEmoji.set_string('binding', '<Super>period');
        media.set_strv('custom-keybindings', [fixtureClipPath, fixtureEmojiPath]);
        if (ibusUnicode?.available)
            ibusUnicode.settings.set_strv('unicode-hotkey', ['<Super>period']);

        await waitUntil(() => {
            const text = dialog._descLabel.get_text();
            return text.includes('Clipboard antigo (teste)') &&
                text.includes('Emoji antigo (teste)') &&
                (!ibusUnicode?.available || text.includes('IBus Unicode Input'));
        }, 3000, 'Open conflict dialog did not dynamically update with late conflicts');
        check(ext._conflictDialog === dialog, 'Late conflicts created duplicate dialog instead of updating open dialog');
        assertNoTruncation(dialog);
        await screenshot('shortcut-conflicts');
        console.log('WINV-TEST T1 dynamic non-truncating conflict dialog passed');

        // T2 — R2 Decline flow & automatic fallback (<Super><Shift>v / <Super><Shift>period)
        dialog.cancelButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitUntil(() => !ext._conflictDialog && ext._boundKeys.size === 2, 3000,
            'Declining conflicts did not activate fallback shortcuts');
        check(ext._settings.get_strv('shortcut-conflict-approvals').length === 0,
            'Decline must not persist conflict approvals');
        check(native.get_strv('toggle-message-tray').includes('<Super>v'),
            'Decline modified toggle-message-tray');
        check(legacy.get_string('binding') === '<Super>v', 'Decline modified custom clipboard shortcut');
        check(legacyEmoji.get_string('binding') === '<Super>period', 'Decline modified custom emoji shortcut');
        if (ibus?.available) {
            check(ibus.settings.get_strv('hotkey').includes('<Super>period'), 'Decline modified IBus hotkey');
        }
        check(JSON.stringify(ext._settings.get_strv('clipboard-keybinding')) === JSON.stringify(['<Super><Shift>v']),
            `Clipboard fallback not persisted: ${JSON.stringify(ext._settings.get_strv('clipboard-keybinding'))}`);
        check(JSON.stringify(ext._settings.get_strv('emoji-keybinding')) === JSON.stringify(['<Super><Shift>period']),
            `Emoji fallback not persisted: ${JSON.stringify(ext._settings.get_strv('emoji-keybinding'))}`);

        const backend = global.stage.context?.get_backend() ?? Clutter.get_default_backend();
        const seat = backend.get_default_seat();
        const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        pressShortcut(keyboard, [Clutter.KEY_Super_L, Clutter.KEY_Shift_L], Clutter.KEY_v);
        await waitUntil(() => ext._indicator.isOpen && ext._indicator.activeTab === 'clipboard', 2500,
            'Fallback virtual-keyboard Super+Shift+V failed to open clipboard tab');
        check(ext._indicator._content._emojiView._populated === false,
            'EmojiView populated eagerly before first Emoji tab switch');
        ext._indicator.close();
        await wait(150);

        // Mutter may match KEY_period or shifted KEY_greater depending on XKB level lookup; verify fallback trigger.
        pressShortcut(keyboard, [Clutter.KEY_Super_L, Clutter.KEY_Shift_L], Clutter.KEY_period);
        await wait(250);
        if (!(ext._indicator.isOpen && ext._indicator.activeTab === 'emoji')) {
            pressShortcut(keyboard, [Clutter.KEY_Super_L, Clutter.KEY_Shift_L], Clutter.KEY_greater);
            await waitUntil(() => ext._indicator.isOpen && ext._indicator.activeTab === 'emoji', 2500,
                'Fallback virtual-keyboard Super+Shift+. failed to open emoji tab');
        }
        check(ext._indicator._content._emojiView._populated === true,
            'EmojiView did not populate on first Emoji tab switch');
        ext._indicator.close();
        await wait(150);

        // Verify Prefs UI reflects the fallback shortcuts cleanly
        await runPrefsCheck(ext.path, 'en', true);

        // Self-fallback loop guard: if fallback itself collides, declining records _declinedConflicts and stops
        legacy.set_string('binding', '<Super><Shift>v');
        const loopDlg = await waitUntil(() => ext._conflictDialog, 3000, 'Self-fallback conflict dialog did not appear');
        loopDlg.cancelButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(250);
        check(!ext._conflictDialog, 'Self-fallback guard failed: conflict dialog reopened');
        check(ext._declinedConflicts.size > 0, 'Self-fallback guard did not record _declinedConflicts');
        check(JSON.stringify(ext._settings.get_strv('clipboard-keybinding')) === JSON.stringify(['<Super><Shift>v']),
            'Self-fallback guard mutated clipboard-keybinding');
        legacy.set_string('binding', '<Super>v');
        if (ibusUnicode?.available)
            ibusUnicode.settings.set_strv('unicode-hotkey', ['<Control><Shift>u']);
        console.log('WINV-TEST T2 decline fallback, Super+Shift+V/., prefs fallback & loop guard passed');

        // T3 — R2 Approve flow, Overview, persistence & restore
        ext._settings.set_strv('clipboard-keybinding', ['<Super>v']);
        ext._settings.set_strv('emoji-keybinding', ['<Super>period']);
        const approveDlg = await waitUntil(() => {
            const d = ext._conflictDialog;
            if (!d) return null;
            const txt = d._descLabel.get_text();
            return txt.includes('Clipboard antigo (teste)') && txt.includes('Emoji antigo (teste)') ? d : null;
        }, 3000, 'Remapping back to Super+V/Super+. did not open approval conflict dialog');
        approveDlg.okButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitUntil(() =>
            !ext._conflictDialog &&
            ext._boundKeys.size === 2 &&
            ext._settings.get_strv('shortcut-conflict-approvals').length > 0 &&
            legacy.get_string('binding') === '' &&
            legacyEmoji.get_string('binding') === '',
        4000, 'Approved conflicts were not reclaimed');

        check(!native.get_strv('toggle-message-tray').includes('<Super>v') &&
            native.get_strv('toggle-message-tray').includes('<Super>m'),
        'toggle-message-tray did not strip only Super+V');
        if (ibus?.available) {
            const curIbus = ibus.settings.get_strv('hotkey');
            check(!curIbus.includes('<Super>period') && curIbus.includes('<Super>semicolon'),
                `IBus hotkey expected Super+semicolon preserved without Super+period: ${JSON.stringify(curIbus)}`);
        }

        const stableActions = [...ext._boundKeys.values()].map(b => b.action);
        check(stableActions.length === 2, 'Both approved accelerators must be grabbed');
        for (let repeat = 0; repeat < 3; repeat++) ext._syncKeybindings();
        check(JSON.stringify(stableActions) === JSON.stringify([...ext._boundKeys.values()].map(b => b.action)),
            'Resync replaced working accelerator IDs');

        Main.overview.show();
        await wait(300);
        for (const [key, tab] of [[Clutter.KEY_period, 'emoji'], [Clutter.KEY_v, 'clipboard']]) {
            pressShortcut(keyboard, [Clutter.KEY_Super_L], key);
            await waitUntil(() => ext._indicator.isOpen && ext._indicator.activeTab === tab, 2500,
                `Overview shortcut failed: ${tab}`);
            ext._indicator.close();
            await wait(150);
        }
        keyboard.run_dispose();
        ext._indicator.menu.toggle();
        await wait(100);
        check(ext._indicator.isOpen, 'Native indicator launcher failed on first open');
        ext._indicator.menu.toggle();
        await wait(50);
        check(!ext._indicator.isOpen, 'Native indicator launcher did not toggle closed');
        console.log('WINV-TEST T3 approve, Overview Super+V/., and indicator toggle passed');

        // T4 — Clipboard text/images, HistoryRow reuse, thumbnail cache/eviction, auto-paste
        this._target = Gio.Subprocess.new(['/usr/bin/python3', `${root}/clipboard-target.py`, root], Gio.SubprocessFlags.NONE);
        await waitUntil(() => global.display.focus_window?.title === 'WinV integration target', 5000,
            'GTK window did not gain focus');
        await command('copy', {text: '  Olá do GTK 👋  '});
        await waitUntil(() => ext._manager.entries[0]?.getStringValue() === 'Olá do GTK 👋', 2000,
            'Real clipboard capture/trim failed');
        ext.open('clipboard');
        await wait(100);
        const firstView = ext._indicator._content._clipboardView;
        const textScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check(firstView._rows.get(ext._manager.entries[0]).height < 120 * textScale,
            'Single text card stretched to viewport');
        await screenshot('single-text');
        ext._indicator.close();
        await command('copy', {text: 'segundo'});
        await wait(150);
        await command('copy', {text: 'terceiro'});
        await wait(150);
        check(ext._manager.entries.length === 3, 'Real clipboard history lost entries');

        ext.open('clipboard');
        await wait(200);
        const content = ext._indicator._content;
        const view = content._clipboardView;
        let entry = ext._manager.entries[0];
        const rowRef = view._rows.get(entry);
        rowRef._pinBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(80);
        check(entry.isFavorite(), 'Pin failed');
        check(view._rows.get(entry) === rowRef, 'HistoryRow was recreated instead of reused in-place on pin');
        rowRef._pinBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(80);
        check(!entry.isFavorite(), 'Unpin failed');
        check(view._rows.get(entry) === rowRef, 'HistoryRow was recreated instead of reused in-place on unpin');

        const removed = ext._manager.entries[1];
        const actionRow = view._rows.get(removed);
        actionRow._moreBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(200);
        check(actionRow._actionsMenu.isOpen && ext._indicator.isOpen, 'Card action popover closed main popup');
        await screenshot('card-actions');
        actionRow._delMenuItem.activate(null);
        await wait(80);
        check(!ext._manager.entries.includes(removed) && !view._rows.has(removed), 'Row deletion failed');
        await screenshot('clipboard');
        ext._indicator.close();

        await command('reset');
        ext.open('clipboard');
        await wait(100);
        entry = ext._manager.entries.find(e => e.getStringValue().startsWith('Olá'));
        view._rows.get(entry)._selectBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitUntil(() => read(`${root}/target.json`).text === 'Olá do GTK 👋', 2000,
            'Automatic paste into real GTK target failed');

        await command('image');
        await waitUntil(() => ext._manager.entries[0]?.isImage(), 2500, 'Real image capture failed');
        const imgEntry = ext._manager.entries[0];
        ext.open('clipboard');
        await wait(150);
        const thumbContent = await waitUntil(() => view._rows.get(imgEntry)?._thumbnail?.get_content(), 2500,
            'Image thumbnail did not render from memory');
        check(thumbContent instanceof St.ImageContent, 'Thumbnail content is not St.ImageContent');
        check(view._thumbnailCache.size >= 1, 'Thumbnail cache not populated');
        await screenshot('clipboard-image');
        ext._indicator.close();
        await wait(80);
        ext.open('clipboard');
        await wait(100);
        check(view._rows.get(imgEntry)._thumbnail.get_content() === thumbContent,
            'Thumbnail cache did not reuse exact St.ImageContent instance');

        ext._manager.toggleFavorite(imgEntry);
        await wait(80);
        ext._indicator.switchTab('favorites');
        await wait(80);
        check(view._onlyFavorites && [...view._rows.values()].filter(row => row.visible).length === 1,
            'Favorites tab did not filter cards');
        await screenshot('favorites');
        ext._manager.toggleFavorite(imgEntry);
        await wait(80);
        console.log('WINV-TEST T4 clipboard capture, HistoryRow reuse, thumbnail cache & paste passed');

        // T5 — Emoji single _populate(), 5 tabs, debounced search & multilingual search
        for (const char of ['😀', '😁', '😂']) {
            const emoji = ext._emojiData.find(item => item.char === char);
            if (emoji) ext.pushRecentEmoji(emoji);
        }
        ext.open('emoji');
        await wait(200);
        const emojis = content._emojiView;
        check(emojis._populated === true, 'EmojiView must be populated on Emoji tab');
        await screenshot('emoji-all');
        check(emojis._rendered === 70 && emojis._visible.length > 140, 'Emoji first page incorrect');
        while (emojis._rendered < emojis._visible.length) emojis._appendPage();
        check(emojis._grid.get_n_children() === emojis._visible.length, 'Some emojis remain inaccessible');
        const gridRef = emojis._grid;
        ext._indicator.switchTab('kaomoji');
        await wait(50);
        ext._indicator.switchTab('emoji');
        await wait(50);
        check(emojis._grid === gridRef, 'Switching back to Emoji tab with empty query re-populated unnecessarily');

        // Multilingual emoji search + 45ms debounce handling
        for (const q of ['heart', 'coração', 'coracao', 'corazón', 'corazon']) {
            content._search.set_text(q);
            await waitUntil(() => emojis._query === q && emojis._visible.length > 0, 1500,
                `Multilingual emoji search failed for "${q}"`);
        }
        content._search.set_text('no-such-emoji-xyz');
        await waitUntil(() => emojis._query === 'no-such-emoji-xyz' && emojis._visible.length === 0, 1500,
            'Empty emoji search failed');
        content._search.set_text('heart');
        await waitUntil(() => emojis._query === 'heart' && emojis._visible.length > 0, 1500,
            'Emoji search recovery failed');
        await screenshot('emoji');
        ext._indicator.close();

        await command('reset');
        ext.open('emoji');
        await wait(100);
        emojis._onSelected({char: '👋', keywords: ['wave'], category: 'Smileys & Body'});
        await waitUntil(() => read(`${root}/target.json`).text === '👋', 2000,
            'Emoji paste into real GTK target failed');

        check(content._tabButtons.size === 5, 'Expected five working tabs');
        await command('reset');
        ext.open('symbols');
        await wait(100);
        const symbols = content._characterViews.get('symbols');
        check(symbols._cells.some(cell => cell.item.text === 'R$') &&
            symbols._cells.some(cell => cell.item.text === '∞'), 'Symbol groups missing');
        await screenshot('symbols');
        for (const q of ['currency', 'moeda', 'moneda']) {
            content._search.set_text(q);
            await waitUntil(() => symbols._query === q && symbols._cells.length === 12, 1500,
                `Multilingual currency search failed for "${q}" (got ${symbols._cells.length})`);
        }
        content._search.set_text('no-such-symbol-xyz');
        await waitUntil(() => symbols._query === 'no-such-symbol-xyz' && symbols._cells.length === 0, 1500,
            'Empty symbol search failed');
        content._search.set_text('real');
        await waitUntil(() => symbols._query === 'real' && symbols._cells.length === 1 && symbols._cells[0].item.text === 'R$',
            1500, 'Currency real search failed');
        symbols._cells[0].button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitUntil(() => read(`${root}/target.json`).text === 'R$', 2000, 'Symbol paste failed');

        await command('reset');
        ext.open('kaomoji');
        await wait(100);
        const kaomojis = content._characterViews.get('kaomoji');
        check(kaomojis._cells.length > 30, 'Kaomoji groups missing');
        await screenshot('kaomoji');
        for (const q of ['shrug', 'ombros', 'hombros']) {
            content._search.set_text(q);
            await waitUntil(() => kaomojis._query === q && kaomojis._cells.length === 1 &&
                kaomojis._cells[0].item.text === '¯\\_(ツ)_/¯', 1500,
            `Multilingual kaomoji search failed for "${q}"`);
        }
        const expectedKaomoji = kaomojis._cells[0].item.text;
        kaomojis._cells[0].button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitUntil(() => read(`${root}/target.json`).text === expectedKaomoji, 2000,
            'Kaomoji paste changed characters');
        console.log('WINV-TEST T5 five tabs, single _populate(), debounced & multilingual search/paste passed');

        // Paste cancellation, clearAll preserving pinned image, and thumbnail cache eviction
        await command('reset');
        ext.open('clipboard');
        await wait(80);
        view._rows.get(ext._manager.entries.find(e => e.isText()))._selectBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        ext.open('clipboard');
        await wait(350);
        check(read(`${root}/target.json`).text === '', 'Reopening did not cancel pending paste');
        ext._indicator.close();

        const pinnedImage = ext._manager.entries.find(e => e.isImage());
        ext._manager.toggleFavorite(pinnedImage);
        ext._settings.set_boolean('confirm-clear', false);
        view._confirmClear();
        await wait(100);
        check(ext._manager.entries.length === 1 && ext._manager.entries[0] === pinnedImage,
            'Clear all did not preserve pinned image');
        ext.open('clipboard');
        await wait(100);
        const imageScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check(view._rows.get(pinnedImage).height < 200 * imageScale, 'Single image card stretched to viewport');
        await screenshot('single-image');
        ext._indicator.switchTab('favorites');
        await wait(100);
        check(view._rows.get(pinnedImage).height < 200 * imageScale, 'Single favorite card stretched to viewport');
        await screenshot('single-favorite');
        ext._indicator.close();

        // Thumbnail cache eviction after deleting the pinned image
        ext._manager.deleteEntry(pinnedImage);
        ext.open('clipboard');
        await wait(80);
        check(view._thumbnailCache.size === 0, `Thumbnail cache did not evict deleted image (size=${view._thumbnailCache.size})`);
        ext._indicator.close();
        // Restore one text item for lifecycle persistence check
        await command('copy', {text: 'persist-after-lifecycle'});
        await waitUntil(() => ext._manager.entries.some(e => e.getStringValue() === 'persist-after-lifecycle'), 2000,
            'Could not copy lifecycle canary entry');

        // T6 — Keybinding disable/re-enable restore & rapid enable/disable lifecycle
        ext._settings.set_boolean('enable-keybindings', false);
        await wait(150);
        check(native.get_strv('toggle-message-tray').includes('<Super>v'),
            'Disabling shortcuts did not restore toggle-message-tray');
        check(legacy.get_string('binding') === '<Super>v',
            'Disabling shortcuts did not restore custom clipboard shortcut');
        check(legacyEmoji.get_string('binding') === '<Super>period',
            'Disabling shortcuts did not restore custom emoji shortcut');
        if (ibus?.available) {
            check(ibus.settings.get_strv('hotkey').includes('<Super>period'),
                'Disabling shortcuts did not restore IBus hotkey');
        }

        ext._settings.set_boolean('enable-keybindings', true);
        await waitUntil(() => ext._boundKeys.size === 2 && !ext._conflictDialog, 3000,
            'Re-enabling shortcuts did not silently reclaim approved shortcuts');

        const directLifecycle = GLib.getenv('WINV_TEST_SESSION_MODE') === 'ubuntu';
        const toggleWaitMs = [0, 20, 50, 0, 25];
        for (const pauseMs of toggleWaitMs) {
            if (directLifecycle) ext.disable();
            else Main.extensionManager.disableExtension(uuid);
            await waitUntil(() => directLifecycle ? !ext._manager : Main.extensionManager.lookup(uuid)?.state === 2,
                3000, 'Rapid disable did not complete');
            if (directLifecycle) ext.enable();
            else Main.extensionManager.enableExtension(uuid);
            await waitUntil(() => directLifecycle ? Boolean(ext._manager) : Main.extensionManager.lookup(uuid)?.state === 1,
                3000, 'Rapid enable did not complete');
            if (pauseMs > 0) await wait(pauseMs);
        }
        let activeExt = await waitUntil(() => {
            const r = Main.extensionManager.lookup(uuid);
            return r?.state === 1 && r.stateObj?._manager?._initialized && r.stateObj?._boundKeys?.size === 2 ? r.stateObj : null;
        }, 6000, 'Rapid enable/disable stress cycles left extension unhealthy');
        ext = activeExt;

        // Clean disable check: verify registry flush AND full restoration of system/IBus/custom bindings on disable()
        const expected = ext._manager.entries.map(e => e.hash());
        const registry = ext._registry;
        if (directLifecycle) ext.disable();
        else Main.extensionManager.disableExtension(uuid);
        await waitUntil(() => directLifecycle ? !ext._manager : Main.extensionManager.lookup(uuid)?.state === 2,
            5000, 'Disable did not finish');
        await registry._writeLock;
        check(JSON.stringify((await registry.read()).map(e => e.hash())) === JSON.stringify(expected),
            'Disable lost unsaved history');
        check(native.get_strv('toggle-message-tray').includes('<Super>v'),
            'disable() did not restore toggle-message-tray');
        check(legacy.get_string('binding') === '<Super>v',
            'disable() did not restore custom clipboard shortcut');
        check(legacyEmoji.get_string('binding') === '<Super>period',
            'disable() did not restore custom emoji shortcut');
        if (ibus?.available) {
            check(ibus.settings.get_strv('hotkey').includes('<Super>period'),
                'disable() did not restore IBus hotkey');
        }

        if (directLifecycle) ext.enable();
        else Main.extensionManager.enableExtension(uuid);
        ext = await waitUntil(() => {
            const restored = Main.extensionManager.lookup(uuid);
            return restored?.state === 1 && restored.stateObj?._manager?._initialized && restored.stateObj?._boundKeys?.size === 2
                ? restored.stateObj
                : null;
        }, 6000, 'Re-enable did not restore initialized extension and both bound shortcuts');

        check(expected.every(hash => ext._manager.entries.some(e => e.hash() === hash)),
            'Re-enable did not restore history');
        check(ext._boundKeys?.size === 2, 'Re-enable did not bind both shortcuts');
        ext.open('clipboard');
        await wait(100);
        check(ext._indicator.isOpen, 'Popup failed after re-enable');
        ext._indicator.close();

        const restoredKeyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        for (const [key, tab] of [[Clutter.KEY_v, 'clipboard'], [Clutter.KEY_period, 'emoji']]) {
            pressShortcut(restoredKeyboard, [Clutter.KEY_Super_L], key);
            await waitUntil(() => ext._indicator.isOpen && ext._indicator.activeTab === tab, 2500,
                `Shortcut lost after re-enable: ${tab}`);
            ext._indicator.close();
            await wait(100);
        }
        restoredKeyboard.run_dispose();
        console.log('WINV-TEST T6 restore on disable, rapid toggles, and re-enable passed');

        // T7 — Centered placement, panel click, pointer drag & GTK4 Preferences window
        ext._settings.set_boolean('open-at-cursor', false);
        ext.open('clipboard');
        await wait(150);
        const area = ext._indicator._workArea;
        const [menuX, menuY] = ext._indicator.menu.actor.get_transformed_position();
        check(Math.abs(menuX + ext._indicator.menu.actor.width / 2 - (area.x + area.width / 2)) < 8,
            'Centered mode is not centered');
        check(menuX >= area.x && menuY >= area.y &&
            menuX + ext._indicator.menu.actor.width <= area.x + area.width &&
            menuY + ext._indicator.menu.actor.height <= area.y + area.height, 'Popup escaped work area');
        ext._indicator.close();

        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const movePointer = async (x, y) => {
            for (let attempt = 0; attempt < 4; attempt++) {
                const [currentX, currentY] = global.get_pointer();
                if (Math.abs(x - currentX) < 2 && Math.abs(y - currentY) < 2) return;
                pointer.notify_relative_motion(GLib.get_monotonic_time(), x - currentX, y - currentY);
                await wait(60);
            }
            const [actualX, actualY] = global.get_pointer();
            check(Math.abs(x - actualX) < 2 && Math.abs(y - actualY) < 2,
                `Pointer did not reach target: ${actualX},${actualY} vs ${x},${y}`);
        };
        const [x, y] = ext._indicator.get_transformed_position();
        // Verify bottom-edge and right-edge cursor placement never double-flips upward
        ext._settings.set_boolean('open-at-cursor', true);
        const bottomCursorX = Math.round(area.x + area.width / 2);
        const bottomCursorY = Math.round(area.y + area.height - 20);
        await movePointer(bottomCursorX, bottomCursorY);
        await wait(60);
        ext.open('clipboard');
        await wait(120);
        const [botMenuX, botMenuY] = ext._indicator.menu.actor.get_transformed_position();
        const botMenuW = ext._indicator.menu.actor.width;
        const botMenuH = ext._indicator.menu.actor.height;
        const bottomGap = (area.y + area.height) - (botMenuY + botMenuH);
        check(Math.abs(botMenuX - bottomCursorX) <= 4,
            `Bottom-cursor X shifted unexpectedly: menuX=${botMenuX}, cursorX=${bottomCursorX}`);
        check(bottomGap >= 4 && bottomGap <= 24,
            `Bottom-cursor popup jumped away from bottom edge (double-flip): menuY=${botMenuY}, menuH=${botMenuH}, areaBottom=${area.y + area.height}, gap=${bottomGap}`);
        await screenshot('bottom-cursor');
        ext._indicator.close();
        ext._settings.set_boolean('open-at-cursor', false);
        await wait(80);

        await movePointer(x + ext._indicator.width / 2, y + ext._indicator.height / 2);
        await wait(100);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(30);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await waitUntil(() => ext._indicator.isOpen, 2000, 'Panel click did not open WinV');

        const liveContent = ext._indicator._content;
        const [handleX, handleY] = liveContent._dragHandle.get_transformed_position();
        const startX = handleX + 30, startY = handleY + liveContent._dragHandle.height / 2;
        const [beforeX, beforeY] = ext._indicator.menu.actor.get_transformed_position();
        await movePointer(startX, startY);
        await wait(60);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        for (let step = 1; step <= 5; step++) {
            await movePointer(startX + 10 * step, startY + 8 * step);
            await wait(50);
        }
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(150);
        const [afterX, afterY] = ext._indicator.menu.actor.get_transformed_position();
        check(afterX - beforeX > 35 && afterY - beforeY > 25,
            `Actual drag failed: ${beforeX},${beforeY} -> ${afterX},${afterY}`);
        await screenshot('drag-shadow');

        // Multi-monitor drag: rest across the boundary, cross over, come back.
        const popup = ext._indicator.menu.actor;
        const from = Main.layoutManager.monitors.find(m => m.x === 0);
        const to = Main.layoutManager.monitors.find(m => m.x === from.x + from.width);
        check(to, 'Multi-monitor drag needs two side-by-side monitors');
        const dragTo = async (targetX, label) => {
            const [px, py] = popup.get_transformed_position();
            const [hx, hy] = liveContent._dragHandle.get_transformed_position();
            const gx = hx + 30, gy = hy + liveContent._dragHandle.height / 2;
            await movePointer(gx, gy);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(60);
            for (let step = 1; step <= 4; step++)
                await movePointer(gx + (targetX - px) * step / 4, gy);
            await wait(60);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await wait(150);
            const [endX, endY] = popup.get_transformed_position();
            check(ext._indicator.isOpen, `${label}: popup closed`);
            check(Math.abs(endX - targetX) <= 3 && Math.abs(endY - py) <= 3,
                `${label}: expected ${targetX},${py}, got ${endX},${endY}`);
        };
        await dragTo(to.x - Math.round(popup.width / 2), 'Straddling monitors');
        await screenshot('drag-straddle');
        await dragTo(to.x + 200, 'Crossing to second monitor');
        await dragTo(from.x + 300, 'Returning to first monitor');

        const [prefsX, prefsY] = liveContent._settingsButton.get_transformed_position();
        await movePointer(prefsX + liveContent._settingsButton.width / 2,
            prefsY + liveContent._settingsButton.height / 2);
        await wait(60);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(30);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await waitUntil(() => global.get_window_actors().some(actor =>
            actor.meta_window.title?.includes('WinV') &&
            actor.meta_window.title !== 'WinV integration target'),
        15000, 'Preferences did not open');
        check(!ext._indicator.isOpen, 'Preferences did not close popup');
        pointer.run_dispose();
        console.log('WINV-TEST T7 centered placement, panel click, drag & preferences window passed');
    }

    async runI18nPhase(_uuid, ext) {
        const localeKey = detectLocaleKey();
        const STR = {
            en: {
                conflictTitle: 'Use these shortcuts in WinV?',
                conflictOk: 'Use in WinV',
                conflictCancel: 'Keep current',
                conflictBody: 'GNOME Notifications',
                dragTitle: 'WinV Clipboard',
                settingsName: 'Preferences',
                tabs: {
                    clipboard: 'Clipboard',
                    emoji: 'Emojis',
                    kaomoji: 'Kaomojis',
                    symbols: 'Symbols',
                    favorites: 'Pinned',
                },
                searchHints: {
                    emoji: 'Search emojis…',
                    kaomoji: 'Search kaomojis…',
                    symbols: 'Search symbols…',
                },
                clipHeading: 'Clipboard',
                favHeading: 'Pinned',
                emptyClipTitle: 'Nothing copied yet',
                emptyClipHint: 'Copy something and it will appear here.',
                emptyFavTitle: 'No pinned items',
                emptyFavHint: 'Use the pin button to save items here.',
                clearAll: 'Clear all',
                allEmojis: 'All emojis',
                smileysCat: 'Smileys & People',
                noEmojis: 'No emojis found',
                noResults: 'No results found',
                currenciesGroup: 'Currencies',
                emojiQuery: 'heart',
                symbolQuery: 'currency',
                kaomojiQuery: 'shrug',
                justNow: 'just now',
                min1: '1 min',
                min5: '5 mins',
                hr1: '1 hr',
                hr2: '2 hrs',
                day1: '1 day',
                day3: '3 days',
                pinItem: 'Pin item',
                unpinItem: 'Unpin item',
                delItem: 'Delete from history',
                clearTitle: 'Clear history?',
                clearDesc: 'All unpinned items will be removed.',
                clearOk: 'Clear',
                clearCancel: 'Cancel',
            },
            pt_BR: {
                conflictTitle: 'Usar estes atalhos no WinV?',
                conflictOk: 'Usar no WinV',
                conflictCancel: 'Manter atuais',
                conflictBody: 'Notificações do GNOME',
                dragTitle: 'WinV Clipboard',
                settingsName: 'Preferências',
                tabs: {
                    clipboard: 'Área de transferência',
                    emoji: 'Emojis',
                    kaomoji: 'Kaomojis',
                    symbols: 'Símbolos',
                    favorites: 'Fixados',
                },
                searchHints: {
                    emoji: 'Pesquisar emojis…',
                    kaomoji: 'Pesquisar kaomojis…',
                    symbols: 'Pesquisar símbolos…',
                },
                clipHeading: 'Área de transferência',
                favHeading: 'Fixados',
                emptyClipTitle: 'Nada copiado ainda',
                emptyClipHint: 'Copie algo e ele aparecerá aqui.',
                emptyFavTitle: 'Nenhum item fixado',
                emptyFavHint: 'Use o alfinete para guardar seus itens aqui.',
                clearAll: 'Limpar tudo',
                allEmojis: 'Todos os emojis',
                smileysCat: 'Rostos e pessoas',
                noEmojis: 'Nenhum emoji encontrado',
                noResults: 'Nenhum resultado encontrado',
                currenciesGroup: 'Moedas',
                emojiQuery: 'coração',
                symbolQuery: 'moeda',
                kaomojiQuery: 'ombros',
                justNow: 'agora',
                min1: '1 min',
                min5: '5 min',
                hr1: '1 h',
                hr2: '2 h',
                day1: '1 dia',
                day3: '3 dias',
                pinItem: 'Fixar item',
                unpinItem: 'Desafixar item',
                delItem: 'Excluir do histórico',
                clearTitle: 'Limpar histórico?',
                clearDesc: 'Todos os itens não fixados serão removidos.',
                clearOk: 'Limpar',
                clearCancel: 'Cancelar',
            },
            es: {
                conflictTitle: '¿Usar estos atajos en WinV?',
                conflictOk: 'Usar en WinV',
                conflictCancel: 'Mantener actuales',
                conflictBody: 'Notificaciones de GNOME',
                dragTitle: 'Portapapeles WinV',
                settingsName: 'Preferencias',
                tabs: {
                    clipboard: 'Portapapeles',
                    emoji: 'Emojis',
                    kaomoji: 'Kaomojis',
                    symbols: 'Símbolos',
                    favorites: 'Fijados',
                },
                searchHints: {
                    emoji: 'Buscar emojis…',
                    kaomoji: 'Buscar kaomojis…',
                    symbols: 'Buscar símbolos…',
                },
                clipHeading: 'Portapapeles',
                favHeading: 'Fijados',
                emptyClipTitle: 'Nada copiado todavía',
                emptyClipHint: 'Copia algo y aparecerá aquí.',
                emptyFavTitle: 'No hay elementos fijados',
                emptyFavHint: 'Usa el botón de fijar para guardar elementos aquí.',
                clearAll: 'Borrar todo',
                allEmojis: 'Todos los emojis',
                smileysCat: 'Caras y personas',
                noEmojis: 'No se encontraron emojis',
                noResults: 'No se encontraron resultados',
                currenciesGroup: 'Monedas',
                emojiQuery: 'corazón',
                symbolQuery: 'moneda',
                kaomojiQuery: 'hombros',
                justNow: 'ahora',
                min1: '1 min',
                min5: '5 min',
                hr1: '1 h',
                hr2: '2 h',
                day1: '1 día',
                day3: '3 días',
                pinItem: 'Fijar elemento',
                unpinItem: 'Desfijar elemento',
                delItem: 'Eliminar del historial',
                clearTitle: '¿Borrar el historial?',
                clearDesc: 'Se eliminarán todos los elementos no fijados.',
                clearOk: 'Borrar',
                clearCancel: 'Cancelar',
            },
            zh_CN: {
                conflictTitle: '在 WinV 中使用这些快捷键？',
                conflictOk: '在 WinV 中使用',
                conflictCancel: '保持当前设置',
                conflictBody: 'GNOME 通知',
                dragTitle: 'WinV 剪贴板',
                settingsName: '首选项',
                tabs: {
                    clipboard: '剪贴板',
                    emoji: '表情符号',
                    kaomoji: '颜文字',
                    symbols: '符号',
                    favorites: '已固定',
                },
                searchHints: {
                    emoji: '搜索表情符号…',
                    kaomoji: '搜索颜文字…',
                    symbols: '搜索符号…',
                },
                clipHeading: '剪贴板',
                favHeading: '已固定',
                emptyClipTitle: '尚未复制任何内容',
                emptyClipHint: '复制一些内容，它将显示在这里。',
                emptyFavTitle: '没有固定的项目',
                emptyFavHint: '使用固定按钮将项目保存在这里。',
                clearAll: '全部清除',
                allEmojis: '所有表情符号',
                smileysCat: '笑脸和人物',
                noEmojis: '未找到表情符号',
                noResults: '未找到结果',
                currenciesGroup: '货币',
                emojiQuery: '红心',
                symbolQuery: '货币',
                kaomojiQuery: '耸肩',
                justNow: '刚刚',
                min1: '1 分钟',
                min5: '5 分钟',
                hr1: '1 小时',
                hr2: '2 小时',
                day1: '1 天',
                day3: '3 天',
                pinItem: '固定项目',
                unpinItem: '取消固定',
                delItem: '从历史记录中删除',
                clearTitle: '清除历史记录？',
                clearDesc: '所有未固定的项目都将被删除。',
                clearOk: '清除',
                clearCancel: '取消',
            },
        }[localeKey];

        // 1. Conflict dialog localization
        const dialog = await waitUntil(() => ext._conflictDialog, 4000, `Conflict dialog missing (${localeKey})`);
        assertNoTruncation(dialog);
        check(dialog._titleLabel.text === STR.conflictTitle, `Conflict title (${localeKey}): ${dialog._titleLabel.text}`);
        check(dialog.okButton.label === STR.conflictOk, `Conflict OK (${localeKey}): ${dialog.okButton.label}`);
        check(dialog.cancelButton.label === STR.conflictCancel, `Conflict Cancel (${localeKey}): ${dialog.cancelButton.label}`);
        check(dialog._descLabel.text.includes(STR.conflictBody), `Conflict desc (${localeKey}): ${dialog._descLabel.text}`);
        dialog.okButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitUntil(() => !ext._conflictDialog, 3000, 'Conflict dialog did not close');

        // 2. Top bar, 5 tabs, empty Clipboard & Pinned views
        ext.open('clipboard');
        await wait(120);
        const content = ext._indicator._content;
        const view = content._clipboardView;
        check(content._dragHandle.text === STR.dragTitle, `Drag handle (${localeKey}): ${content._dragHandle.text}`);
        check(content._settingsButton.accessible_name === STR.settingsName,
            `Settings accessible_name (${localeKey}): ${content._settingsButton.accessible_name}`);
        for (const [tabId, expectedLabel] of Object.entries(STR.tabs)) {
            check(content._tabButtons.get(tabId).accessible_name === expectedLabel,
                `Tab ${tabId} (${localeKey}): ${content._tabButtons.get(tabId).accessible_name}`);
        }
        check(view._heading.text === STR.clipHeading, `Clipboard heading (${localeKey}): ${view._heading.text}`);
        check(view._emptyTitle.text === STR.emptyClipTitle, `Empty clip title (${localeKey}): ${view._emptyTitle.text}`);
        check(view._emptyHint.text === STR.emptyClipHint, `Empty clip hint (${localeKey}): ${view._emptyHint.text}`);
        const clearLabel = view.actor.get_first_child().get_last_child().label;
        check(clearLabel === STR.clearAll, `Clear all label (${localeKey}): ${clearLabel}`);

        ext._indicator.switchTab('favorites');
        await wait(60);
        check(view._heading.text === STR.favHeading, `Pinned heading (${localeKey}): ${view._heading.text}`);
        check(view._emptyTitle.text === STR.emptyFavTitle, `Empty fav title (${localeKey}): ${view._emptyTitle.text}`);
        check(view._emptyHint.text === STR.emptyFavHint, `Empty fav hint (${localeKey}): ${view._emptyHint.text}`);

        // 3. Emoji, Kaomoji, Symbols localized labels + multilingual search + empty states
        ext._indicator.switchTab('emoji');
        await wait(120);
        const emojis = content._emojiView;
        check(content._search.hint_text === STR.searchHints.emoji, `Emoji search hint (${localeKey}): ${content._search.hint_text}`);
        check(emojis._gridHeading.text === STR.allEmojis, `Emoji heading (${localeKey}): ${emojis._gridHeading.text}`);
        check(emojis._catButtons['Smileys & Body'].accessible_name === STR.smileysCat,
            `Smileys cat (${localeKey}): ${emojis._catButtons['Smileys & Body'].accessible_name}`);
        content._search.set_text(STR.emojiQuery);
        await waitUntil(() => emojis._query === STR.emojiQuery && emojis._visible.length > 0, 1500,
            `Localized emoji search failed (${localeKey}): ${STR.emojiQuery}`);
        content._search.set_text('no-such-emoji-xyz');
        await waitUntil(() => emojis._query === 'no-such-emoji-xyz' && emojis._visible.length === 0, 1500,
            `Empty emoji search failed (${localeKey})`);
        check(emojis._gridContainer.get_first_child().text === STR.noEmojis,
            `Empty emoji label (${localeKey}): ${emojis._gridContainer.get_first_child().text}`);

        ext._indicator.switchTab('kaomoji');
        await wait(80);
        const kaomojis = content._characterViews.get('kaomoji');
        check(content._search.hint_text === STR.searchHints.kaomoji, `Kaomoji hint (${localeKey}): ${content._search.hint_text}`);
        content._search.set_text(STR.kaomojiQuery);
        await waitUntil(() => kaomojis._query === STR.kaomojiQuery && kaomojis._cells.length === 1, 1500,
            `Localized kaomoji search failed (${localeKey}): ${STR.kaomojiQuery}`);
        content._search.set_text('no-such-kaomoji-xyz');
        await waitUntil(() => kaomojis._query === 'no-such-kaomoji-xyz' && kaomojis._cells.length === 0, 1500,
            `Empty kaomoji search failed (${localeKey})`);
        check(kaomojis._body.get_first_child().text === STR.noResults,
            `Empty kaomoji label (${localeKey}): ${kaomojis._body.get_first_child().text}`);

        ext._indicator.switchTab('symbols');
        await wait(80);
        const symbols = content._characterViews.get('symbols');
        check(content._search.hint_text === STR.searchHints.symbols, `Symbols hint (${localeKey}): ${content._search.hint_text}`);
        check(symbols._body.get_first_child().text === STR.currenciesGroup,
            `Symbols first group (${localeKey}): ${symbols._body.get_first_child().text}`);
        content._search.set_text(STR.symbolQuery);
        await waitUntil(() => symbols._query === STR.symbolQuery && symbols._cells.length === 12, 1500,
            `Localized symbol search failed (${localeKey}): ${STR.symbolQuery}`);

        // 4. relativeTime singular/plural, contextual menu, and confirm-clear dialog
        const sample = new ClipboardEntry('text/plain', `i18n-${localeKey}`);
        ext._manager._addEntry(sample);
        ext._indicator.switchTab('clipboard');
        await waitUntil(() => view._rows.get(sample), 1500, 'Row for i18n sample not built');
        const row = view._rows.get(sample);
        check(row._timeLabel.text === STR.justNow, `just now (${localeKey}): ${row._timeLabel.text}`);
        for (const [offsetMs, key] of [
            [65_000, 'min1'],
            [5 * 60_000 + 5_000, 'min5'],
            [3_600_000 + 5_000, 'hr1'],
            [2 * 3_600_000 + 5_000, 'hr2'],
            [86_400_000 + 5_000, 'day1'],
            [3 * 86_400_000 + 5_000, 'day3'],
        ]) {
            sample.setTimestamp(Date.now() - offsetMs);
            row.update(true);
            check(row._timeLabel.text === STR[key],
                `relativeTime ${key} (${localeKey}): expected ${STR[key]}, got ${row._timeLabel.text}`);
        }

        row._moreBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(120);
        check(row._pinMenuItem.label.text === STR.pinItem, `Pin menu (${localeKey}): ${row._pinMenuItem.label.text}`);
        check(row._delMenuItem.label.text === STR.delItem, `Delete menu (${localeKey}): ${row._delMenuItem.label.text}`);
        row._pinMenuItem.activate(null);
        await wait(80);
        row._moreBtn.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(120);
        check(row._pinMenuItem.label.text === STR.unpinItem, `Unpin menu (${localeKey}): ${row._pinMenuItem.label.text}`);
        row.closeActions();

        ext._settings.set_boolean('confirm-clear', true);
        view._confirmClear();
        const clearDlg = await waitUntil(() => findConfirmDialogActor(), 2000, `Clear dialog did not open (${localeKey})`);
        check(clearDlg._titleLabel.text === STR.clearTitle, `Clear title (${localeKey}): ${clearDlg._titleLabel.text}`);
        check(clearDlg._descLabel.text === STR.clearDesc, `Clear desc (${localeKey}): ${clearDlg._descLabel.text}`);
        check(clearDlg.okButton.label === STR.clearOk, `Clear OK (${localeKey}): ${clearDlg.okButton.label}`);
        check(clearDlg.cancelButton.label === STR.clearCancel, `Clear Cancel (${localeKey}): ${clearDlg.cancelButton.label}`);
        clearDlg.cancelButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        await wait(150);

        // 5. Runtime language selector override (auto -> zh_CN -> en -> auto)
        ext._settings.set_string('language', 'zh_CN');
        await wait(60);
        check(ext._indicator._content === null, 'Language change did not reset built popup content');
        ext.open('clipboard');
        await wait(120);
        check(ext._indicator._content._dragHandle.text === 'WinV 剪贴板',
            `Override zh_CN drag title: ${ext._indicator._content._dragHandle.text}`);
        check(ext._indicator._content._clipboardView._heading.text === '剪贴板',
            `Override zh_CN heading: ${ext._indicator._content._clipboardView._heading.text}`);

        ext._settings.set_string('language', 'en');
        await wait(60);
        ext.open('clipboard');
        await wait(120);
        check(ext._indicator._content._dragHandle.text === 'WinV Clipboard',
            `Override en drag title: ${ext._indicator._content._dragHandle.text}`);
        check(ext._indicator._content._clipboardView._heading.text === 'Clipboard',
            `Override en heading: ${ext._indicator._content._clipboardView._heading.text}`);

        ext._settings.set_string('language', 'auto');
        await wait(60);
        ext.open('clipboard');
        await wait(120);
        check(ext._indicator._content._dragHandle.text === STR.dragTitle,
            `Restored auto (${localeKey}) drag title: ${ext._indicator._content._dragHandle.text}`);
        ext._indicator.close();
        await wait(60);

        // 6. GTK4 WinVPrefs localized UI verification + live openPreferences window
        await runPrefsCheck(ext.path, localeKey, false);
        ext.openPreferences();
        await waitUntil(() => global.get_window_actors().some(actor =>
            actor.meta_window.title?.includes('WinV')), 15000,
        `openPreferences window did not open (${localeKey})`);

        console.log(`WINV-TEST i18n (${localeKey}) passed`);
    }
}
