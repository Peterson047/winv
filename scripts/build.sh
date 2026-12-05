#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
output_dir="$PWD/dist"
zip_name="winv@peterson047.github.io.shell-extension.zip"
zip_path="$output_dir/$zip_name"
langs=(pt_BR es zh_CN)

# 1. Pre-flight checks
for tool in python3 glib-compile-schemas gnome-extensions sha256sum; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Error: required build tool not found: %s\n' "$tool" >&2
        exit 1
    fi
done

msgfmt_py=""
if ! command -v msgfmt >/dev/null 2>&1 && ! command -v pybabel >/dev/null 2>&1; then
    shopt -s nullglob
    for candidate in /usr/share/doc/python3*/examples/i18n/msgfmt.py; do
        if [[ -f "$candidate" ]]; then
            msgfmt_py="$candidate"
            break
        fi
    done
    shopt -u nullglob
    if [[ -z "$msgfmt_py" ]]; then
        printf 'Error: no .mo compiler found (need msgfmt, pybabel, or Python msgfmt.py)\n' >&2
        exit 1
    fi
fi

for required_po in po/winv.pot po/pt_BR.po po/es.po po/zh_CN.po; do
    if [[ ! -s "$required_po" ]]; then
        printf 'Error: missing or empty catalog: %s\n' "$required_po" >&2
        exit 1
    fi
done

# 2. Strict PO/POT validation (uses babel when installed, pure stdlib fallback otherwise)
python3 - <<'PY'
import ast, pathlib, re

PH_RE = re.compile(r'%(?:\d+\$)?[-+ #0]*\d*(?:\.\d+)?[dsf]')
# Expected plural form count per catalog (must match i18n.js LANGUAGES).
NPLURALS = {'pt_BR': 2, 'es': 2, 'zh_CN': 1}

def check_no_bom(path):
    raw = path.read_bytes()
    if raw.startswith(b'\xef\xbb\xbf'):
        raise ValueError(f'{path}: UTF-8 BOM is forbidden')

try:
    from babel.messages.pofile import read_po
    HAS_BABEL = True
except ImportError:
    HAS_BABEL = False

if HAS_BABEL:
    pot_path = pathlib.Path('po/winv.pot')
    check_no_bom(pot_path)
    with pot_path.open('rb') as f:
        pot_cat = read_po(f, abort_invalid=True)

    pot_ids = {m.id for m in pot_cat if m.id}
    if not pot_ids:
        raise ValueError('po/winv.pot has zero entries')

    for msg in pot_cat:
        if msg.fuzzy:
            raise ValueError(f'po/winv.pot: fuzzy entry {msg.id!r}')

    for lang, nplurals in NPLURALS.items():
        po_path = pathlib.Path(f'po/{lang}.po')
        check_no_bom(po_path)
        with po_path.open('rb') as f:
            cat = read_po(f, locale=lang, abort_invalid=True)

        if cat.fuzzy:
            raise ValueError(f'{po_path}: header must not be fuzzy')
        if (cat.charset or '').lower() != 'utf-8':
            raise ValueError(f'{po_path}: expected UTF-8 charset, got {cat.charset!r}')
        if cat.num_plurals != nplurals:
            raise ValueError(f'{po_path}: expected nplurals={nplurals}, got {cat.num_plurals}')
        if cat.obsolete:
            raise ValueError(f'{po_path}: contains {len(cat.obsolete)} obsolete entries')

        po_ids = set()
        for msg in cat:
            if not msg.id:
                if msg.fuzzy:
                    raise ValueError(f'{po_path}: header entry is marked fuzzy')
                continue
            po_ids.add(msg.id)
            if msg.fuzzy:
                raise ValueError(f'{po_path}: fuzzy entry {msg.id!r}')
            if msg.pluralizable:
                if not isinstance(msg.string, tuple) or len(msg.string) != cat.num_plurals or not all(msg.string):
                    raise ValueError(f'{po_path}: incomplete plural translation for {msg.id!r}')
                src_ph = sorted(PH_RE.findall(msg.id[0]))
                for idx, tr in enumerate(msg.string):
                    if sorted(PH_RE.findall(tr)) != src_ph:
                        raise ValueError(f'{po_path}: placeholder mismatch in msgstr[{idx}] for {msg.id!r}')
            else:
                if not msg.string:
                    raise ValueError(f'{po_path}: empty translation for {msg.id!r}')
                if sorted(PH_RE.findall(msg.string)) != sorted(PH_RE.findall(msg.id)):
                    raise ValueError(f'{po_path}: placeholder mismatch for {msg.id!r}')

        missing = pot_ids - po_ids
        stale = po_ids - pot_ids
        if missing:
            raise ValueError(f'{po_path}: missing {len(missing)} POT entries (e.g. {sorted(missing)[:3]})')
        if stale:
            raise ValueError(f'{po_path}: has {len(stale)} stale entries not in POT (e.g. {sorted(stale)[:3]})')
else:
    def parse_po_stdlib(path):
        check_no_bom(path)
        text = path.read_text(encoding='utf-8')
        entries = []
        obsolete = 0
        flags = set()
        cur_field = None
        cur = {}

        def flush():
            nonlocal cur, flags
            if 'msgid' in cur:
                entries.append({
                    'msgid': cur['msgid'],
                    'msgid_plural': cur.get('msgid_plural'),
                    'msgstr': cur.get('msgstr'),
                    'msgstr_plural': cur.get('msgstr_plural', {}),
                    'fuzzy': 'fuzzy' in flags,
                })
            cur = {}
            flags = set()

        for raw in text.splitlines():
            line = raw.strip()
            if not line:
                flush()
                cur_field = None
                continue
            if line.startswith('#~'):
                obsolete += 1
                continue
            if line.startswith('#,'):
                for flag in line[2:].split(','):
                    flags.add(flag.strip())
                continue
            if line.startswith('#'):
                continue
            if line.startswith('msgid_plural '):
                cur_field = ('msgid_plural', None)
                cur['msgid_plural'] = ast.literal_eval(line[13:].strip())
            elif line.startswith('msgid '):
                if 'msgid' in cur:
                    flush()
                cur_field = ('msgid', None)
                cur['msgid'] = ast.literal_eval(line[6:].strip())
            elif line.startswith('msgstr['):
                idx_end = line.index(']')
                idx = int(line[7:idx_end])
                cur.setdefault('msgstr_plural', {})[idx] = ast.literal_eval(line[idx_end + 1:].strip())
                cur_field = ('msgstr_plural', idx)
            elif line.startswith('msgstr '):
                cur_field = ('msgstr', None)
                cur['msgstr'] = ast.literal_eval(line[7:].strip())
            elif line.startswith('"') and cur_field is not None:
                part = ast.literal_eval(line)
                key, idx = cur_field
                if key == 'msgstr_plural':
                    cur['msgstr_plural'][idx] += part
                else:
                    cur[key] += part
            else:
                raise ValueError(f'{path}: unexpected PO syntax: {line!r}')
        flush()
        return entries, obsolete

    def entry_key(entry):
        return (entry['msgid'], entry['msgid_plural']) if entry['msgid_plural'] is not None else entry['msgid']

    pot_entries, pot_obs = parse_po_stdlib(pathlib.Path('po/winv.pot'))
    if pot_obs:
        raise ValueError(f'po/winv.pot: contains {pot_obs} obsolete entries')
    pot_ids = set()
    for e in pot_entries:
        if e['fuzzy']:
            raise ValueError(f"po/winv.pot: fuzzy entry {e['msgid']!r}")
        if e['msgid']:
            pot_ids.add(entry_key(e))
    if not pot_ids:
        raise ValueError('po/winv.pot has zero entries')

    for lang, nplurals in NPLURALS.items():
        po_path = pathlib.Path(f'po/{lang}.po')
        entries, obsolete = parse_po_stdlib(po_path)
        if obsolete:
            raise ValueError(f'{po_path}: contains {obsolete} obsolete entries')
        header = next((e for e in entries if e['msgid'] == ''), None)
        if not header or header['fuzzy']:
            raise ValueError(f'{po_path}: missing or fuzzy header')
        hdr_text = header['msgstr'] or ''
        if 'charset=utf-8' not in hdr_text.lower():
            raise ValueError(f'{po_path}: expected UTF-8 charset in header')
        if f'nplurals={nplurals};' not in hdr_text:
            raise ValueError(f'{po_path}: expected nplurals={nplurals} in header')

        po_ids = set()
        for e in entries:
            if not e['msgid']:
                continue
            key = entry_key(e)
            po_ids.add(key)
            if e['fuzzy']:
                raise ValueError(f'{po_path}: fuzzy entry {key!r}')
            if e['msgid_plural'] is not None:
                plurals = e['msgstr_plural']
                if len(plurals) != nplurals or not all(plurals.get(i) for i in range(nplurals)):
                    raise ValueError(f'{po_path}: incomplete plural translation for {key!r}')
                src_ph = sorted(PH_RE.findall(e['msgid']))
                for idx in range(nplurals):
                    if sorted(PH_RE.findall(plurals[idx])) != src_ph:
                        raise ValueError(f'{po_path}: placeholder mismatch in msgstr[{idx}] for {key!r}')
            else:
                if not e['msgstr']:
                    raise ValueError(f'{po_path}: empty translation for {key!r}')
                if sorted(PH_RE.findall(e['msgstr'])) != sorted(PH_RE.findall(e['msgid'])):
                    raise ValueError(f'{po_path}: placeholder mismatch for {key!r}')

        missing = pot_ids - po_ids
        stale = po_ids - pot_ids
        if missing:
            raise ValueError(f'{po_path}: missing {len(missing)} POT entries (e.g. {sorted(missing)[:3]})')
        if stale:
            raise ValueError(f'{po_path}: has {len(stale)} stale entries not in POT (e.g. {sorted(stale)[:3]})')

print(f'PO/POT validation passed ({len(pot_ids)} entries in winv.pot, ' + ', '.join(f'{l}.po' for l in NPLURALS) + ').')
PY

# 3. Compile .po -> .mo
rm -rf locale
mkdir -p locale
for lang in "${langs[@]}"; do
    out_dir="locale/$lang/LC_MESSAGES"
    mkdir -p "$out_dir"
    mo_file="$out_dir/winv.mo"
    if command -v msgfmt >/dev/null 2>&1; then
        msgfmt --check -o "$mo_file" "po/$lang.po"
    elif command -v pybabel >/dev/null 2>&1; then
        pybabel compile -d locale -D winv -l "$lang" -i "po/$lang.po"
    else
        python3 "$msgfmt_py" -o "$mo_file" "po/$lang.po"
    fi
    if [[ ! -s "$mo_file" ]]; then
        printf 'Error: failed to compile %s\n' "$mo_file" >&2
        exit 1
    fi
done

# 4. Compile GSettings schemas
glib-compile-schemas --strict schemas
if [[ ! -s schemas/gschemas.compiled ]]; then
    printf 'Error: schemas/gschemas.compiled was not created\n' >&2
    exit 1
fi

# 5. Stage clean runtime tree (without po/ so gnome-extensions pack won't invoke msgfmt)
stage_dir=""
trap 'rm -rf -- "${stage_dir:-}"' EXIT
stage_dir="$(mktemp -d "${TMPDIR:-/tmp}/winv-build.XXXXXX")"

base_files=(metadata.json extension.js prefs.js stylesheet.css)
extra_sources=(
    characterData.js characterView.js clipboardManager.js clipboardView.js
    compat.js confirmDialog.js constants.js emoji.json emojiView.js i18n.js keyboard.js
    keybindConflict.js panelIndicator.js registry.js winvView.js icons.js
    icons icon.svg LICENSE locale
)

for f in "${base_files[@]}"; do
    cp -a -- "$f" "$stage_dir/$f"
done

mkdir -p "$stage_dir/schemas"
cp -a -- schemas/org.gnome.shell.extensions.winv.gschema.xml "$stage_dir/schemas/"

for src in "${extra_sources[@]}"; do
    cp -a -- "$src" "$stage_dir/$src"
done

# 6. Pack extension ZIP and inject schemas/gschemas.compiled
mkdir -p "$output_dir"
rm -f -- "$zip_path"

pack_args=()
for src in "${extra_sources[@]}"; do
    pack_args+=("--extra-source=$src")
done

gnome-extensions pack "$stage_dir" --force --out-dir="$output_dir" "${pack_args[@]}"

python3 - "$zip_path" <<'PY'
import sys, zipfile

zip_path = sys.argv[1]
with zipfile.ZipFile(zip_path, 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    if 'schemas/gschemas.compiled' not in zf.namelist():
        zf.write('schemas/gschemas.compiled', 'schemas/gschemas.compiled')
PY

# 7. Post-build ZIP verification and SHA256SUMS
python3 -m zipfile -t "$zip_path"

python3 - "$zip_path" <<'PY'
import stat, sys, zipfile

zip_path = sys.argv[1]
MAX_MEMBERS = 1000
MAX_BYTES = 64 * 1024 * 1024
required = {
    'extension.js',
    'prefs.js',
    'stylesheet.css',
    'metadata.json',
    'schemas/org.gnome.shell.extensions.winv.gschema.xml',
    'schemas/gschemas.compiled',
    'locale/pt_BR/LC_MESSAGES/winv.mo',
    'locale/es/LC_MESSAGES/winv.mo',
    'locale/zh_CN/LC_MESSAGES/winv.mo',
    'i18n.js',
    'compat.js',
}
forbidden_prefixes = ('po/', 'tests/', 'docs/', '.git/', '.agents/', 'scripts/', 'dist/', 'public/')

with zipfile.ZipFile(zip_path, 'r') as zf:
    infos = zf.infolist()
    if len(infos) > MAX_MEMBERS:
        raise ValueError(f'Too many ZIP members: {len(infos)}')
    if sum(i.file_size for i in infos) > MAX_BYTES:
        raise ValueError('ZIP total uncompressed size exceeds 64 MiB limit')
    names = set()
    for info in infos:
        name = info.filename
        if '\x00' in name or name.startswith('/') or '\\' in name or '..' in name.split('/'):
            raise ValueError(f'Unsafe ZIP path: {name!r}')
        mode = info.external_attr >> 16
        ftype = stat.S_IFMT(mode)
        if stat.S_ISLNK(mode) or ftype not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise ValueError(f'Unsupported ZIP entry file type: {name!r}')
        if name == 'gschemas.compiled' or name.startswith(forbidden_prefixes):
            raise ValueError(f'Forbidden ZIP entry: {name!r}')
        names.add(name)

    missing = required - names
    if missing:
        raise ValueError(f'Missing required ZIP entries: {sorted(missing)}')

print(f'Verified ZIP bundle ({len(infos)} members): {zip_path}')
PY

(
    cd "$output_dir"
    tmp_sums=$(mktemp "$output_dir/.SHA256SUMS.XXXXXX")
    sha256sum "$zip_name" > "$tmp_sums"
    chmod 0644 -- "$tmp_sums"
    mv -f -- "$tmp_sums" SHA256SUMS
    sha256sum -c SHA256SUMS
)

printf 'Build 1.1.1: %s\n' "$zip_path"
