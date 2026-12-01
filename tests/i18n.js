// Unit & security tests for i18n.js (.mo parser, overrides, plurals, fallbacks).
import GLib from 'gi://GLib';
import {
    LANGUAGE_AUTO,
    LANGUAGES,
    isSupportedLanguage,
    parseMo,
    setupTranslations,
    resetTranslations,
    gettext,
    ngettext,
} from '../i18n.js';

function check(cond, msg) {
    if (!cond) throw new Error(msg);
}

function checkThrows(fn, msg) {
    let threw = false;
    try { fn(); } catch { threw = true; }
    if (!threw) throw new Error(msg);
}

const root = GLib.get_current_dir();

// 1. Supported language list
check(isSupportedLanguage(LANGUAGE_AUTO), 'auto should be supported');
for (const id of ['en', 'pt_BR', 'es', 'zh_CN'])
    check(isSupportedLanguage(id), `${id} should be supported`);
check(!isSupportedLanguage('fr'), 'fr should not be supported');
check(LANGUAGES.length === 4, `Expected 4 override languages, got ${LANGUAGES.length}`);

// 2. Malformed / truncated / invalid .mo buffers rejected cleanly
checkThrows(() => parseMo(new Uint8Array(0)), 'empty buffer must throw');
checkThrows(() => parseMo(new Uint8Array(28)), 'bad magic must throw');
{
    // Valid magic, bogus count > 100000
    const buf = new Uint8Array(28);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x950412de, true);
    dv.setUint32(8, 200000, true);
    checkThrows(() => parseMo(buf), 'excessive entry count must throw');
}
{
    // Valid big-endian magic, out-of-bounds string offset
    const buf = new Uint8Array(44);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x950412de, false);
    dv.setUint32(8, 1, false);
    dv.setUint32(12, 28, false);
    dv.setUint32(16, 36, false);
    dv.setUint32(28, 100, false);
    dv.setUint32(32, 40, false);
    checkThrows(() => parseMo(buf), 'out-of-bounds string must throw');
}

// 3. System delegation when language='auto'
let sysCalls = 0;
const fakeSys = s => { sysCalls++; return `SYS:${s}`; };
const fakeSysN = (s, p, n) => { sysCalls++; return `SYSN:${n}:${n === 1 ? s : p}`; };

setupTranslations({
    extensionPath: root,
    language: LANGUAGE_AUTO,
    gettext: fakeSys,
    ngettext: fakeSysN,
});
check(gettext('Clipboard') === 'SYS:Clipboard', 'auto must delegate gettext');
check(ngettext('%d day', '%d days', 2) === 'SYSN:2:%d days', 'auto must delegate ngettext');
check(sysCalls === 2, `Expected 2 system calls, got ${sysCalls}`);

// 4. Forced English ('en') bypasses system gettext and returns English source strings
setupTranslations({extensionPath: root, language: 'en', gettext: fakeSys, ngettext: fakeSysN});
check(gettext('Clipboard') === 'Clipboard', 'en override must return English');
check(ngettext('%d day', '%d days', 1) === '%d day', 'en singular');
check(ngettext('%d day', '%d days', 0) === '%d days', 'en plural (0)');
check(ngettext('%d day', '%d days', 3) === '%d days', 'en plural (3)');

// 5. Forced zh_CN, pt_BR, es load bundled .mo catalogs with proper plural rules
setupTranslations({extensionPath: root, language: 'zh_CN', gettext: fakeSys, ngettext: fakeSysN});
check(gettext('Clipboard') === '剪贴板', `zh_CN Clipboard => ${gettext('Clipboard')}`);
check(gettext('Clear all') === '全部清除', `zh_CN Clear all => ${gettext('Clear all')}`);
check(gettext('Nothing copied yet') === '尚未复制任何内容', `zh_CN empty => ${gettext('Nothing copied yet')}`);
check(ngettext('%d day', '%d days', 1) === '%d 天', 'zh_CN n=1');
check(ngettext('%d day', '%d days', 5) === '%d 天', 'zh_CN n=5');
check(gettext('Untranslated fallback string') === 'Untranslated fallback string', 'missing msgid falls back to English');

setupTranslations({extensionPath: root, language: 'pt_BR', gettext: fakeSys, ngettext: fakeSysN});
check(gettext('Clipboard') === 'Área de transferência', 'pt_BR Clipboard');
check(ngettext('%d day', '%d days', 0) === '%d dia', 'pt_BR n=0 uses form 0 (n > 1)');
check(ngettext('%d day', '%d days', 1) === '%d dia', 'pt_BR n=1 uses form 0');
check(ngettext('%d day', '%d days', 2) === '%d dias', 'pt_BR n=2 uses form 1');

setupTranslations({extensionPath: root, language: 'es', gettext: fakeSys, ngettext: fakeSysN});
check(gettext('Clipboard') === 'Portapapeles', 'es Clipboard');
check(ngettext('%d day', '%d days', 0) === '%d días', 'es n=0 uses form 1 (n != 1)');
check(ngettext('%d day', '%d days', 1) === '%d día', 'es n=1 uses form 0');
check(ngettext('%d day', '%d days', 2) === '%d días', 'es n=2 uses form 1');

// 6. Missing catalog falls back gracefully to system gettext
setupTranslations({extensionPath: '/nonexistent/winv-path', language: 'zh_CN', gettext: fakeSys, ngettext: fakeSysN});
check(gettext('Clipboard') === 'SYS:Clipboard', 'missing catalog must fall back to system gettext');

// 7. Reset clears state
resetTranslations();
check(gettext('Clipboard') === 'Clipboard', 'reset restores identity fallback');

print('PASS: i18n.js .mo parser, language overrides, plural rules, and fallbacks');
