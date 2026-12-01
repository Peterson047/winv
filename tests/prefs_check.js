// Isolated GTK4 / libadwaita verification for WinVPrefs (prefs.js).
// Runs inside the headless Wayland session launched by tests/runtime.sh.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const resource = Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource');
Gio.resources_register(resource);

const { default: Adw } = await import('gi://Adw?version=1');
const { default: Gtk } = await import('gi://Gtk?version=4.0');

const { extensionManager } = await import('resource:///org/gnome/Shell/Extensions/js/extensionsService.js');
const { ExtensionType, ExtensionState, serializeExtension } = await import('resource:///org/gnome/Shell/Extensions/js/misc/extensionUtils.js');

Adw.init();

function check(condition, message) {
    if (!condition) throw new Error(message);
}

const extDir = ARGV[0];
const localeKey = ARGV[1] || 'en';
const checkFallback = ARGV.includes('--check-fallback');
check(extDir, 'Missing extension directory argument');

const metaFile = Gio.File.new_for_path(`${extDir}/metadata.json`);
const [, metaBytes] = metaFile.load_contents(null);
const metadata = JSON.parse(new TextDecoder().decode(metaBytes));

const extObj = extensionManager.createExtensionObject(serializeExtension({
    metadata,
    type: ExtensionType.PER_USER,
    state: ExtensionState.ACTIVE,
    enabled: true,
    path: extDir,
    error: '',
    hasPrefs: true,
    hasUpdate: false,
    canChange: true,
    sessionModes: ['user'],
}));

const EXPECTED = {
    en: {
        pageTitle: 'WinV',
        shortcutsGroup: 'Shortcuts',
        enableShortcuts: 'Enable shortcuts',
        openClip: 'Open clipboard history',
        openEmoji: 'Open emoji picker',
        behaviorGroup: 'Behavior',
        historySize: 'History size',
        saveImages: 'Save images',
        pasteAuto: 'Paste automatically',
        moveTop: 'Move reused item to top',
        confirmClear: 'Confirm before clearing all',
        stripText: 'Trim whitespace from copied text',
        openAtCursor: 'Open popup at cursor',
        languageGroup: 'Language',
        interfaceLanguage: 'Interface language',
        systemDefault: 'System default',
        disabled: 'Disabled',
        pressShortcut: 'Press shortcut…',
        subtitlePrefix: 'Enable or disable ',
    },
    pt_BR: {
        pageTitle: 'WinV',
        shortcutsGroup: 'Atalhos',
        enableShortcuts: 'Ativar atalhos',
        openClip: 'Abrir histórico da área de transferência',
        openEmoji: 'Abrir seletor de emojis',
        behaviorGroup: 'Comportamento',
        historySize: 'Tamanho do histórico',
        saveImages: 'Guardar imagens',
        pasteAuto: 'Colar automaticamente',
        moveTop: 'Mover item reutilizado para o topo',
        confirmClear: 'Confirmar ao limpar tudo',
        stripText: 'Remover espaços do texto copiado',
        openAtCursor: 'Abrir popup no cursor',
        languageGroup: 'Idioma',
        interfaceLanguage: 'Idioma da interface',
        systemDefault: 'Padrão do sistema',
        disabled: 'Desativado',
        pressShortcut: 'Pressione o atalho…',
        subtitlePrefix: 'Ativa ou desativa ',
    },
    es: {
        pageTitle: 'WinV',
        shortcutsGroup: 'Atajos',
        enableShortcuts: 'Activar atajos',
        openClip: 'Abrir historial del portapapeles',
        openEmoji: 'Abrir selector de emojis',
        behaviorGroup: 'Comportamiento',
        historySize: 'Tamaño del historial',
        saveImages: 'Guardar imágenes',
        pasteAuto: 'Pegar automáticamente',
        moveTop: 'Mover el elemento reutilizado arriba',
        confirmClear: 'Confirmar al borrar todo',
        stripText: 'Recortar espacios del texto copiado',
        openAtCursor: 'Abrir ventana emergente en el cursor',
        languageGroup: 'Idioma',
        interfaceLanguage: 'Idioma de la interfaz',
        systemDefault: 'Predeterminado del sistema',
        disabled: 'Desactivado',
        pressShortcut: 'Pulsa el atajo…',
        subtitlePrefix: 'Activa o desactiva ',
    },
    zh_CN: {
        pageTitle: 'WinV',
        shortcutsGroup: '快捷键',
        enableShortcuts: '启用快捷键',
        openClip: '打开剪贴板历史记录',
        openEmoji: '打开表情符号选择器',
        behaviorGroup: '行为',
        historySize: '历史记录大小',
        saveImages: '保存图片',
        pasteAuto: '自动粘贴',
        moveTop: '将重复使用的项目移到顶部',
        confirmClear: '全部清除前确认',
        stripText: '去除复制文本首尾的空白',
        openAtCursor: '在光标处打开弹出窗口',
        languageGroup: '语言',
        interfaceLanguage: '界面语言',
        systemDefault: '系统默认',
        disabled: '已禁用',
        pressShortcut: '请按快捷键…',
        subtitlePrefix: '全局启用或禁用 ',
    },
};

const tr = EXPECTED[localeKey];
check(tr, `Unsupported locale key for prefs_check: ${localeKey}`);

function collectWidgets(root, out = []) {
    out.push(root);
    if (typeof root.get_first_child === 'function') {
        for (let child = root.get_first_child(); child; child = child.get_next_sibling())
            collectWidgets(child, out);
    }
    return out;
}

const prefsModule = await import(GLib.filename_to_uri(`${extDir}/prefs.js`, null));
const prefsObj = new prefsModule.default({...metadata, dir: extObj.dir, path: extDir});
extObj.stateObj = prefsObj;

const dialog = new Adw.PreferencesWindow({title: metadata.name, search_enabled: false});
await prefsObj.fillPreferencesWindow(dialog);

check(dialog.visible_page, 'WinVPrefs did not add visible page');
check(dialog.visible_page.get_title() === tr.pageTitle,
    `Page title mismatch: ${dialog.visible_page.get_title()}`);

const widgets = collectWidgets(dialog);
const titles = new Set();
const subtitles = [];
const buttons = [];

for (const w of widgets) {
    if (typeof w.get_title === 'function') {
        const t = w.get_title();
        if (t) titles.add(t);
    }
    if (typeof w.get_subtitle === 'function') {
        const s = w.get_subtitle();
        if (s) subtitles.push(s);
    }
    if (w instanceof Gtk.Button && w.get_label()) {
        buttons.push(w);
    }
}

for (const key of ['shortcutsGroup', 'enableShortcuts', 'openClip', 'openEmoji',
    'behaviorGroup', 'historySize', 'saveImages', 'pasteAuto', 'moveTop',
    'confirmClear', 'stripText', 'openAtCursor', 'languageGroup', 'interfaceLanguage']) {
    check(titles.has(tr[key]), `Missing localized Prefs title ${tr[key]} in ${JSON.stringify([...titles])}`);
}

check(subtitles.some(s => s.startsWith(tr.subtitlePrefix)),
    `Missing dynamic shortcut subtitle starting with ${tr.subtitlePrefix}: ${JSON.stringify(subtitles)}`);

if (checkFallback) {
    const accelLabel = accel => {
        const [ok, keyval, mods] = Gtk.accelerator_parse(accel);
        check(ok, `Could not parse accel ${accel}`);
        return Gtk.accelerator_get_label(keyval, mods);
    };
    const clipLabel = accelLabel('<Super><Shift>v');
    const emojiLabel = accelLabel('<Super><Shift>period');
    const buttonLabels = buttons.map(b => b.get_label());
    check(buttonLabels.includes(clipLabel), `Missing fallback clipboard button label ${clipLabel} in ${JSON.stringify(buttonLabels)}`);
    check(buttonLabels.includes(emojiLabel), `Missing fallback emoji button label ${emojiLabel} in ${JSON.stringify(buttonLabels)}`);
    check(subtitles.some(s => s.includes(clipLabel) && s.includes(emojiLabel)),
        `Enable shortcuts subtitle did not include fallback labels ${clipLabel} / ${emojiLabel}`);

    // Test capture controller replacement (no duplicate controllers) & live GSettings update
    const countKeyControllers = btn => {
        let count = 0;
        const model = btn.observe_controllers();
        for (let i = 0; i < model.get_n_items(); i++) {
            if (model.get_item(i) instanceof Gtk.EventControllerKey) count++;
        }
        return count;
    };
    const clipBtn = buttons.find(b => b.get_label() === clipLabel);
    const baselineControllers = countKeyControllers(clipBtn);
    clipBtn.emit('clicked');
    check(clipBtn.get_label() === tr.pressShortcut, `Clicked shortcut button label expected ${tr.pressShortcut}, got ${clipBtn.get_label()}`);
    check(countKeyControllers(clipBtn) === baselineControllers + 1,
        `Expected ${baselineControllers + 1} EventControllerKey after click, got ${countKeyControllers(clipBtn)}`);
    clipBtn.emit('clicked');
    check(countKeyControllers(clipBtn) === baselineControllers + 1,
        `Expected ${baselineControllers + 1} EventControllerKey after re-click, got ${countKeyControllers(clipBtn)}`);

    const settings = dialog._settings;
    check(settings, 'window._settings missing on open Prefs dialog');
    const prevClip = settings.get_strv('clipboard-keybinding');
    settings.set_strv('clipboard-keybinding', []);
    check(clipBtn.get_label() === tr.disabled, `Cleared shortcut expected ${tr.disabled}, got ${clipBtn.get_label()}`);
    settings.set_strv('clipboard-keybinding', prevClip);
    check(clipBtn.get_label() === clipLabel, `Restored shortcut expected ${clipLabel}, got ${clipBtn.get_label()}`);
}

// Verify language selector ComboRow and live page rebuild when switching language
const findLanguageRow = root => collectWidgets(root).find(w => w instanceof Adw.ComboRow);
const langRow = findLanguageRow(dialog);
check(langRow, 'Missing language ComboRow');
check(langRow.get_model().get_n_items() === 5, `Expected 5 language choices, got ${langRow.get_model().get_n_items()}`);
check(langRow.get_model().get_string(0) === tr.systemDefault,
    `Expected first language choice ${tr.systemDefault}, got ${langRow.get_model().get_string(0)}`);
check(langRow.get_model().get_string(4) === '简体中文',
    `Expected fifth language choice 简体中文, got ${langRow.get_model().get_string(4)}`);

const flushIdle = () => {
    const ctx = GLib.MainContext.default();
    for (let i = 0; i < 20 && ctx.pending(); i++)
        ctx.iteration(false);
};

// Switch to zh_CN (index 4) and verify live rebuild, then en (index 1), then restore auto (index 0)
langRow.set_selected(4);
flushIdle();
const zhTitles = new Set(collectWidgets(dialog).filter(w => typeof w.get_title === 'function').map(w => w.get_title()));
check(zhTitles.has(EXPECTED.zh_CN.shortcutsGroup) && zhTitles.has(EXPECTED.zh_CN.languageGroup),
    `Live switch to zh_CN failed: ${JSON.stringify([...zhTitles])}`);

findLanguageRow(dialog).set_selected(1);
flushIdle();
const enTitles = new Set(collectWidgets(dialog).filter(w => typeof w.get_title === 'function').map(w => w.get_title()));
check(enTitles.has(EXPECTED.en.shortcutsGroup) && enTitles.has(EXPECTED.en.languageGroup),
    `Live switch to en failed: ${JSON.stringify([...enTitles])}`);

findLanguageRow(dialog).set_selected(0);
flushIdle();
const restoredTitles = new Set(collectWidgets(dialog).filter(w => typeof w.get_title === 'function').map(w => w.get_title()));
check(restoredTitles.has(tr.shortcutsGroup) && restoredTitles.has(tr.languageGroup),
    `Restore to auto (${localeKey}) failed: ${JSON.stringify([...restoredTitles])}`);

// Verify close-request cleanup disconnects signals and nulls window._settings
dialog.emit('close-request');
check(dialog._settings === null, 'close-request did not clean up window._settings');
dialog.close();
print(`WINV-PREFS PASS (${localeKey}${checkFallback ? ', fallback' : ''})`);
