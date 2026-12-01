// WinV translation layer with an optional per-extension language override.
//
// GNOME Shell's gettext follows the language of the whole Shell process, so an
// extension cannot switch only its own catalog through the system gettext.
// When the user picks a language in Preferences, WinV reads the bundled .mo
// catalog itself and answers lookups from it; with "auto" (the default) every
// lookup is delegated to the gettext functions injected by the caller, which
// follow the desktop language. Source strings are English, so any missing
// catalog or message falls back to English.
//
// This module must stay free of GNOME Shell and GTK imports: it is shared by
// extension.js (Shell process) and prefs.js (GTK4 preferences process).

import Gio from 'gi://Gio';

export const LANGUAGE_AUTO = 'auto';

// Supported override languages. `plural` mirrors the Plural-Forms header of
// each catalog; it is declared here so no expression is ever evaluated.
export const LANGUAGES = [
    {id: 'en', name: 'English', plural: n => (n !== 1 ? 1 : 0)},
    {id: 'pt_BR', name: 'Português (Brasil)', plural: n => (n > 1 ? 1 : 0)},
    {id: 'es', name: 'Español', plural: n => (n !== 1 ? 1 : 0)},
    {id: 'zh_CN', name: '简体中文', plural: () => 0},
];

const DOMAIN = 'winv';
const MAX_CATALOG_BYTES = 1024 * 1024;
const MO_MAGIC_LE = 0x950412de;
const MO_MAGIC_BE = 0xde120495;

let systemGettext = s => s;
let systemNgettext = (s, p, n) => (n === 1 ? s : p);
// null = follow the system language; Map = forced catalog (empty for English).
let catalog = null;
let pluralIndex = n => (n !== 1 ? 1 : 0);

export function isSupportedLanguage(id) {
    return id === LANGUAGE_AUTO || LANGUAGES.some(lang => lang.id === id);
}

// Parse a GNU .mo catalog into Map<msgid, string[]>. Context-prefixed and
// header entries are skipped (WinV does not use pgettext).
export function parseMo(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 28)
        throw new Error('WinV: catalog too small');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    let little;
    if (magic === MO_MAGIC_LE)
        little = true;
    else if (magic === MO_MAGIC_BE)
        little = false;
    else
        throw new Error('WinV: not a gettext catalog');
    const u32 = offset => {
        if (offset < 0 || offset + 4 > bytes.length)
            throw new Error('WinV: truncated catalog');
        return view.getUint32(offset, little);
    };
    const count = u32(8);
    const origTable = u32(12);
    const transTable = u32(16);
    if (count > 100000)
        throw new Error('WinV: catalog has too many entries');
    const decoder = new TextDecoder('utf-8', {fatal: true});
    const readString = (table, index) => {
        const length = u32(table + index * 8);
        const offset = u32(table + index * 8 + 4);
        if (offset + length > bytes.length)
            throw new Error('WinV: string outside catalog');
        return decoder.decode(bytes.subarray(offset, offset + length));
    };
    const messages = new Map();
    for (let i = 0; i < count; i++) {
        const original = readString(origTable, i);
        if (!original || original.includes('\x04'))
            continue;
        const msgid = original.split('\0')[0];
        const forms = readString(transTable, i).split('\0');
        if (forms.some(Boolean))
            messages.set(msgid, forms);
    }
    return messages;
}

function loadCatalog(extensionPath, languageId) {
    const path = `${extensionPath}/locale/${languageId}/LC_MESSAGES/${DOMAIN}.mo`;
    const file = Gio.File.new_for_path(path);
    const info = file.query_info('standard::type,standard::size',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_CATALOG_BYTES)
        throw new Error(`WinV: refusing to read catalog ${path}`);
    const [, bytes] = file.load_contents(null);
    return parseMo(bytes);
}

// Configure translations. `gettext`/`ngettext` are the system functions of
// the calling process; `language` is the value of the `language` setting.
export function setupTranslations({extensionPath, language, gettext, ngettext}) {
    if (gettext)
        systemGettext = gettext;
    if (ngettext)
        systemNgettext = ngettext;
    catalog = null;
    const entry = LANGUAGES.find(lang => lang.id === language);
    if (!entry)
        return;
    try {
        catalog = entry.id === 'en' ? new Map() : loadCatalog(extensionPath, entry.id);
        pluralIndex = entry.plural;
    } catch (e) {
        console.warn(`WinV: could not load ${entry.id} catalog, using the system language: ${e.message}`);
        catalog = null;
    }
}

export function resetTranslations() {
    catalog = null;
    systemGettext = s => s;
    systemNgettext = (s, p, n) => (n === 1 ? s : p);
}

export function gettext(msgid) {
    if (!catalog)
        return systemGettext(msgid);
    return catalog.get(msgid)?.[0] || msgid;
}

export function ngettext(msgid, msgidPlural, n) {
    if (!catalog)
        return systemNgettext(msgid, msgidPlural, n);
    const forms = catalog.get(msgid);
    const index = pluralIndex(n);
    if (forms?.[index])
        return forms[index];
    return n === 1 ? msgid : msgidPlural;
}
