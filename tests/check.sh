#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

winv_test_cache=$(mktemp -d /tmp/winv-registry.XXXXXX)
winv_check_tmp=$(mktemp -d /tmp/winv-check.XXXXXX)
trap 'rm -rf "$winv_test_cache" "$winv_check_tmp"' EXIT

# 1. Syntax & Structural Checks
for source in ./*.js tests/*.js; do
    node --input-type=module --check < "$source"
done
bash -n install.sh scripts/build.sh tests/check.sh tests/installer.sh tests/runtime.sh \
    tests/fedora51.sh tests/fedora51/entry.sh tests/fedora51/desktop.sh
python3 - <<'PY'
import ast, json, pathlib

ast.parse(pathlib.Path('tests/clipboard-target.py').read_text(encoding='utf-8'))

meta = json.loads(pathlib.Path('metadata.json').read_text(encoding='utf-8'))
assert meta.get('uuid') == 'winv@peterson047.github.io', meta
assert meta.get('version') == 4, meta
assert meta.get('version-name') == '1.1.1', meta
assert meta.get('gettext-domain') == 'winv', meta
assert meta.get('session-modes') == ['user'], meta
for ver in ('46', '47', '48', '49', '50', '51'):
    assert ver in meta.get('shell-version', []), f'Missing shell-version {ver}'

emojis = json.loads(pathlib.Path('emoji.json').read_text(encoding='utf-8'))
assert isinstance(emojis, list) and len(emojis) >= 1500, len(emojis)
for idx, entry in enumerate(emojis):
    assert isinstance(entry.get('char'), str) and entry['char'], f'emoji[{idx}] missing char'
    assert isinstance(entry.get('category'), str) and entry['category'], f'emoji[{idx}] missing category'
    kws = entry.get('keywords')
    assert isinstance(kws, list) and kws and all(isinstance(k, str) and k for k in kws), f'emoji[{idx}] bad keywords'

all_kw = {k.lower() for e in emojis for k in e['keywords']}
for expected_kw in ('heart', 'coração', 'corazón', '红心'):
    assert expected_kw in all_kw, f'Missing multilingual emoji keyword: {expected_kw}'

for doc in ('README.md', 'docs/RELEASE_1.0.md', 'docs/RELEASE_1.1.md', 'docs/RELEASE_1.1.1.md', 'docs/PENDING_ISSUES.md', 'docs/COMPATIBILITY_SPEC.md'):
    p = pathlib.Path(doc)
    assert p.is_file() and p.stat().st_size > 0, f'Missing or empty doc: {doc}'
assert '1.1.1' in pathlib.Path('README.md').read_text(encoding='utf-8'), 'README missing 1.1.1'
print('PASS: syntax, metadata.json, emoji.json, and docs')
PY

glib-compile-schemas --strict --dry-run schemas

# 2. JS Security, Process Isolation & Asset Integrity Checks
python3 - <<'PY'
import pathlib, re, xml.etree.ElementTree as ET

runtime_js = sorted(pathlib.Path('.').glob('*.js'))
all_js = runtime_js + sorted(pathlib.Path('tests').glob('*.js'))

for path in all_js:
    text = path.read_text(encoding='utf-8')
    if re.search(r'\.format\s*\(', text):
        raise AssertionError(f'{path}: forbidden String.prototype.format usage')

for path in runtime_js:
    text = path.read_text(encoding='utf-8')
    for dead in ('CLIPBOARD_TYPE_STR', 'ROW_PREVIEW_CHARS'):
        if re.search(rf'\b{dead}\b', text):
            raise AssertionError(f'{path}: dead symbol {dead} reintroduced')
    for lineno, line in enumerate(text.splitlines(), 1):
        if re.match(r'^[^ \t/].*\b(_|ngettext)\(', line) and not re.match(r'^export function \w+\(', line):
            raise AssertionError(f'{path}:{lineno}: top-level gettext call outside function/class: {line}')
    if path.name == 'prefs.js':
        if re.search(r'gi://(St|Clutter|Meta|Shell)\b', text) or 'resource:///org/gnome/shell/' in text:
            raise AssertionError('prefs.js imports GNOME Shell modules')
    else:
        if re.search(r'gi://(Gtk|Adw|Gdk)\b', text) or 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js' in text:
            raise AssertionError(f'{path} imports GTK/Adw/prefs modules')

icons_js = pathlib.Path('icons.js').read_text(encoding='utf-8')
assert 'ICON_NAME_RE = /^[a-z0-9-]+$/' in icons_js, 'icons.js missing ICON_NAME_RE'
assert 'clearIconCache' in icons_js, 'icons.js missing clearIconCache'
assert 'clearIconCache()' in pathlib.Path('extension.js').read_text(encoding='utf-8'), 'extension.js must call clearIconCache()'

icon_names = set()
for path in runtime_js:
    text = path.read_text(encoding='utf-8')
    icon_names.update(re.findall(r"(?:winvIcon|_iconButton)\(\s*'([^']+)'", text))
    for block_name in ('TAB_ICONS', 'CATEGORY_ICONS'):
        m = re.search(rf'const {block_name}\s*=\s*\{{([^}}]+)\}}', text, re.S)
        if m:
            for val in re.findall(r":\s*'([^']+)'", m.group(1)):
                icon_names.add(val)
icon_names.update(('pin', 'pin-filled', 'asterisk'))
for name in sorted(icon_names):
    assert re.fullmatch(r'[a-z0-9-]+', name), f'Invalid icon name {name!r}'
    svg = pathlib.Path('icons') / f'{name}-symbolic.svg'
    assert svg.is_file() and svg.stat().st_size > 0, f'Missing icon SVG: {svg}'
    ET.fromstring(svg.read_text(encoding='utf-8'))
for svg in sorted(pathlib.Path('icons').glob('*-symbolic.svg')):
    assert svg.stat().st_size > 0, f'Empty icon SVG: {svg}'
    ET.fromstring(svg.read_text(encoding='utf-8'))

print(f'PASS: security, Shell/GTK4 isolation, and {len(icon_names)} icon SVGs validated')
PY

# 3. PO/POT/MO Parity, Placeholder Checks & Compilation
if command -v msgfmt >/dev/null 2>&1; then
    msgfmt --check -o /dev/null po/pt_BR.po
    msgfmt --check -o /dev/null po/es.po
    msgfmt --check -o /dev/null po/zh_CN.po
fi

for lang in pt_BR es zh_CN; do
    mkdir -p "$winv_check_tmp/locale/$lang/LC_MESSAGES"
    if command -v msgfmt >/dev/null 2>&1; then
        msgfmt --check -o "$winv_check_tmp/locale/$lang/LC_MESSAGES/winv.mo" "po/$lang.po"
    elif command -v pybabel >/dev/null 2>&1; then
        pybabel compile -d "$winv_check_tmp/locale" -D winv -l "$lang" -i "po/$lang.po"
    else
        msgfmt_py=$(compgen -G "/usr/share/doc/python3*/examples/i18n/msgfmt.py" | head -n1 || true)
        test -n "$msgfmt_py"
        python3 "$msgfmt_py" -o "$winv_check_tmp/locale/$lang/LC_MESSAGES/winv.mo" "po/$lang.po"
    fi
done

python3 - "$winv_check_tmp/locale" <<'PY'
import ast, gettext, json, pathlib, re, sys, xml.etree.ElementTree as ET

tmp_locale = pathlib.Path(sys.argv[1])
PH_RE = re.compile(r'%(?:\d+\$)?[-+ #0]*\d*(?:\.\d+)?[dsf]')
# Expected plural form count per catalog (must match i18n.js LANGUAGES).
NPLURALS = {'pt_BR': 2, 'es': 2, 'zh_CN': 1}

def check_no_bom(path):
    if path.read_bytes().startswith(b'\xef\xbb\xbf'):
        raise AssertionError(f'{path}: UTF-8 BOM forbidden')

from babel.messages.pofile import read_po
pot_path = pathlib.Path('po/winv.pot')
check_no_bom(pot_path)
with pot_path.open('rb') as f:
    pot_cat = read_po(f, abort_invalid=True)
pot_ids = {m.id for m in pot_cat if m.id}
assert pot_ids, 'Empty winv.pot'
for m in pot_cat:
    assert not m.fuzzy, f'Fuzzy POT entry: {m.id!r}'

# Verify metadata description and all GSettings schema summaries exist in POT
flat_pot_ids = {m.id[0] if isinstance(m.id, tuple) else m.id for m in pot_cat if m.id}
meta = json.loads(pathlib.Path('metadata.json').read_text(encoding='utf-8'))
assert meta['description'] in flat_pot_ids, 'metadata.json description missing from winv.pot'
schema_root = ET.fromstring(pathlib.Path('schemas/org.gnome.shell.extensions.winv.gschema.xml').read_text(encoding='utf-8'))
assert schema_root.attrib.get('gettext-domain') == 'winv'
schema_el = schema_root.find('schema')
summaries = [el.text for el in schema_el.findall('key/summary')]
assert len(summaries) == 12, f'Expected 12 schema summaries, got {len(summaries)}'
for s in summaries:
    assert s in flat_pot_ids, f'Schema summary missing from winv.pot: {s!r}'

for lang, nplurals in NPLURALS.items():
    po_path = pathlib.Path(f'po/{lang}.po')
    check_no_bom(po_path)
    with po_path.open('rb') as f:
        cat = read_po(f, locale=lang, abort_invalid=True)
    assert not cat.fuzzy, f'{po_path}: fuzzy header'
    assert (cat.charset or '').lower() == 'utf-8', f'{po_path}: charset {cat.charset!r}'
    assert cat.num_plurals == nplurals, f'{po_path}: nplurals={cat.num_plurals}'
    assert not cat.obsolete, f'{po_path}: obsolete entries {len(cat.obsolete)}'
    po_ids = set()
    for m in cat:
        if not m.id:
            assert not m.fuzzy
            continue
        po_ids.add(m.id)
        assert not m.fuzzy, f'{po_path}: fuzzy {m.id!r}'
        if m.pluralizable:
            assert isinstance(m.string, tuple) and len(m.string) == nplurals and all(m.string), f'{po_path}: incomplete plural {m.id!r}'
            src_ph = sorted(PH_RE.findall(m.id[0]))
            for tr in m.string:
                assert sorted(PH_RE.findall(tr)) == src_ph, f'{po_path}: plural placeholder mismatch {m.id!r}'
        else:
            assert m.string, f'{po_path}: empty translation {m.id!r}'
            assert sorted(PH_RE.findall(m.string)) == sorted(PH_RE.findall(m.id)), f'{po_path}: placeholder mismatch {m.id!r}'
    assert po_ids == pot_ids, f'{po_path}: POT parity mismatch'

for base_dir in (tmp_locale, pathlib.Path('locale')):
    for lang, expected in (
        ('pt_BR', {
            'Preferences': 'Preferências',
            'Shortcuts': 'Atalhos',
            'Clipboard': 'Área de transferência',
            'Search emojis…': 'Pesquisar emojis…',
            'Clear all': 'Limpar tudo',
            'Use these shortcuts in WinV?': 'Usar estes atalhos no WinV?',
            'day1': '%d dia',
            'day2': '%d dias',
            'sw1': 'Atalho em conflito alterado para %s (editável nas Preferências).',
            'sw2': 'Atalhos em conflito alterados para %s (editáveis nas Preferências).',
        }),
        ('es', {
            'Preferences': 'Preferencias',
            'Shortcuts': 'Atajos',
            'Clipboard': 'Portapapeles',
            'Search emojis…': 'Buscar emojis…',
            'Clear all': 'Borrar todo',
            'Use these shortcuts in WinV?': '¿Usar estos atajos en WinV?',
            'day1': '%d día',
            'day2': '%d días',
            'sw1': 'Atajo en conflicto cambiado a %s (editable en Preferencias).',
            'sw2': 'Atajos en conflicto cambiados a %s (editables en Preferencias).',
        }),
        ('zh_CN', {
            'Preferences': '首选项',
            'Shortcuts': '快捷键',
            'Clipboard': '剪贴板',
            'Search emojis…': '搜索表情符号…',
            'Clear all': '全部清除',
            'Use these shortcuts in WinV?': '在 WinV 中使用这些快捷键？',
            'day1': '%d 天',
            'day2': '%d 天',
            'sw1': '冲突的快捷键已切换为 %s（可在首选项中修改）。',
            'sw2': '冲突的快捷键已切换为 %s（可在首选项中修改）。',
        }),
    ):
        mo_path = base_dir / lang / 'LC_MESSAGES' / 'winv.mo'
        with mo_path.open('rb') as f:
            tr = gettext.GNUTranslations(f)
        for src in ('Preferences', 'Shortcuts', 'Clipboard', 'Search emojis…', 'Clear all', 'Use these shortcuts in WinV?'):
            assert tr.gettext(src) == expected[src], f'{mo_path} {src!r} => {tr.gettext(src)!r}'
        assert tr.ngettext('%d day', '%d days', 1) == expected['day1']
        assert tr.ngettext('%d day', '%d days', 2) == expected['day2']
        assert tr.ngettext(
            'Conflicting shortcut switched to %s (editable in Preferences).',
            'Conflicting shortcuts switched to %s (editable in Preferences).',
            1,
        ) == expected['sw1']
        assert tr.ngettext(
            'Conflicting shortcut switched to %s (editable in Preferences).',
            'Conflicting shortcuts switched to %s (editable in Preferences).',
            2,
        ) == expected['sw2']
    fr = gettext.translation('winv', localedir=str(base_dir), languages=['fr'], fallback=True)
    assert fr.gettext('Preferences') == 'Preferences'

print(f'PASS: PO/POT parity ({len(pot_ids)} entries), compilation, and .mo resolution (pt_BR, es, zh_CN, fr fallback)')
PY

# 4. Release ZIP & SHA256SUMS Verification
test -s dist/SHA256SUMS
test -s dist/winv@peterson047.github.io.shell-extension.zip
(cd dist && sha256sum -c SHA256SUMS)
python3 -m zipfile -t dist/winv@peterson047.github.io.shell-extension.zip
python3 - <<'PY'
import gettext, hashlib, pathlib, stat, zipfile

zip_path = pathlib.Path('dist/winv@peterson047.github.io.shell-extension.zip')
forbidden_prefixes = ('po/', 'tests/', 'docs/', '.git/', '.agents/', 'scripts/', 'dist/', 'public/')
required = {
    'metadata.json', 'extension.js', 'prefs.js', 'stylesheet.css',
    'schemas/org.gnome.shell.extensions.winv.gschema.xml', 'schemas/gschemas.compiled',
    'locale/pt_BR/LC_MESSAGES/winv.mo', 'locale/es/LC_MESSAGES/winv.mo',
    'locale/zh_CN/LC_MESSAGES/winv.mo',
}
parity_files = [
    'metadata.json', 'extension.js', 'prefs.js', 'stylesheet.css',
    'characterData.js', 'characterView.js', 'clipboardManager.js', 'clipboardView.js',
    'compat.js', 'confirmDialog.js', 'constants.js', 'emoji.json', 'emojiView.js', 'i18n.js', 'keyboard.js',
    'keybindConflict.js', 'panelIndicator.js', 'registry.js', 'winvView.js', 'icons.js',
    'icon.svg', 'LICENSE', 'schemas/org.gnome.shell.extensions.winv.gschema.xml',
] + sorted(str(p) for p in pathlib.Path('icons').glob('*.svg'))

with zipfile.ZipFile(zip_path, 'r') as zf:
    infos = zf.infolist()
    assert len(infos) <= 1000, len(infos)
    assert sum(i.file_size for i in infos) <= 64 * 1024 * 1024
    seen = set()
    for info in infos:
        name = info.filename
        assert '\x00' not in name and not name.startswith('/') and '\\' not in name
        assert '..' not in name.split('/')
        assert name not in seen, f'Duplicate ZIP entry {name!r}'
        seen.add(name)
        mode = info.external_attr >> 16
        ftype = stat.S_IFMT(mode)
        assert not stat.S_ISLNK(mode) and ftype in (0, stat.S_IFREG, stat.S_IFDIR)
        assert name != 'gschemas.compiled' and not name.startswith(forbidden_prefixes), f'Forbidden ZIP entry {name!r}'
    assert not (required - seen), f'Missing required ZIP entries: {sorted(required - seen)}'
    for rel in parity_files:
        assert rel in seen, f'Missing workspace file in ZIP: {rel}'
        zip_hash = hashlib.sha256(zf.read(rel)).hexdigest()
        ws_hash = hashlib.sha256(pathlib.Path(rel).read_bytes()).hexdigest()
        assert zip_hash == ws_hash, f'ZIP/workspace mismatch for {rel}'
    for lang, word in (('pt_BR', 'Preferências'), ('es', 'Preferencias'), ('zh_CN', '首选项')):
        with zf.open(f'locale/{lang}/LC_MESSAGES/winv.mo') as mf:
            assert gettext.GNUTranslations(mf).gettext('Preferences') == word

print(f'PASS: release ZIP ({len(infos)} members) SHA-256, allowlist, .mo, and workspace parity')
PY

# 5. Isolated Registry & i18n Unit & Security Suites
XDG_CACHE_HOME="$winv_test_cache" gjs -m tests/registry.js
gjs -m tests/i18n.js
