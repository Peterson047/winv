#!/usr/bin/env bash
# Exercise the real installer against disposable data/settings and adversarial ZIP fixtures.
set -euo pipefail
cd "$(dirname "$0")/.."

asset='winv@peterson047.github.io.shell-extension.zip'
uuid='winv@peterson047.github.io'
winv_install_test=$(mktemp -d /tmp/winv-install-test.XXXXXX)
trap 'rm -rf "$winv_install_test"' EXIT

export XDG_DATA_HOME="$winv_install_test/data"
export XDG_CONFIG_HOME="$winv_install_test/config"
export XDG_CACHE_HOME="$winv_install_test/cache"
export GSETTINGS_BACKEND=keyfile
export WINV_INSTALL_FIXTURE="$winv_install_test/fixtures"
mkdir -p "$WINV_INSTALL_FIXTURE" "$winv_install_test/bin" "$XDG_CACHE_HOME/$uuid"

# Seed user history + image blob + other enabled extension
printf 'keep history' > "$XDG_CACHE_HOME/$uuid/registry.txt"
blob_name='0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
printf 'keep image bytes' > "$XDG_CACHE_HOME/$uuid/$blob_name"
gsettings set org.gnome.shell enabled-extensions "['other@local']"

cli_log="$winv_install_test/cli-output.log"
: > "$cli_log"

# 1. Sibling SHA256SUMS, explicit --checksum, standalone --local, and locale/schema/history preservation
mkdir -p "$winv_install_test/sibling" "$winv_install_test/explicit"
cp "dist/$asset" "$winv_install_test/sibling/$asset"
cp "dist/SHA256SUMS" "$winv_install_test/sibling/SHA256SUMS"
out=$(bash install.sh --local "$winv_install_test/sibling/$asset" 2>&1)
printf '%s\n' "$out" >> "$cli_log"
printf '%s\n' "$out" | grep -Fq 'SHA-256 checksum verified.'

target="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
test -f "$target/schemas/gschemas.compiled"
test -s "$target/locale/pt_BR/LC_MESSAGES/winv.mo"
test -s "$target/locale/zh_CN/LC_MESSAGES/winv.mo"
test -s "$target/i18n.js"
test -s "$target/locale/es/LC_MESSAGES/winv.mo"
test "$(cat "$XDG_CACHE_HOME/$uuid/registry.txt")" = 'keep history'
test "$(cat "$XDG_CACHE_HOME/$uuid/$blob_name")" = 'keep image bytes'
gsettings get org.gnome.shell enabled-extensions | grep -q 'other@local'
gsettings get org.gnome.shell enabled-extensions | grep -q "$uuid"

# Explicit --local=... --checksum=... with renamed ZIP (triggers asset_name fallback in SHA256SUMS)
cp "dist/$asset" "$winv_install_test/explicit/custom-name.zip"
out=$(bash install.sh --local="$winv_install_test/explicit/custom-name.zip" --checksum="$winv_install_test/sibling/SHA256SUMS" 2>&1)
printf '%s\n' "$out" >> "$cli_log"
printf '%s\n' "$out" | grep -Fq 'SHA-256 checksum verified.'

# Standalone --local without sibling SHA256SUMS or --checksum
printf 'previous installation' > "$target/previous-marker"
out=$(bash install.sh --local "$winv_install_test/explicit/custom-name.zip" 2>&1)
printf '%s\n' "$out" >> "$cli_log"
printf '%s\n' "$out" | grep -Fq 'Note: no sibling SHA256SUMS found; skipping checksum verification for standalone local package.'
find "$XDG_DATA_HOME/winv/backups" -name previous-marker | grep -q .

before=$(sha256sum "$target/extension.js")

# 2. Tampered ZIP & malformed/empty SHA256SUMS abort
cp "dist/$asset" "$winv_install_test/sibling/tampered.zip"
python3 - "$winv_install_test/sibling/tampered.zip" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
data = bytearray(p.read_bytes())
data[-1] ^= 0xff
p.write_bytes(data)
PY
printf '%s  %s\n' "$(awk '{print $1}' dist/SHA256SUMS)" 'tampered.zip' > "$winv_install_test/sibling/TAMPERED_SUMS"
if out=$(bash install.sh --local "$winv_install_test/sibling/tampered.zip" --checksum "$winv_install_test/sibling/TAMPERED_SUMS" 2>&1); then
    printf 'FAIL: tampered ZIP accepted\n' >&2; exit 1
fi
printf '%s\n' "$out" >> "$cli_log"
printf '%s\n' "$out" | grep -Fq 'Error: SHA-256 mismatch. Installation aborted.'
test "$before" = "$(sha256sum "$target/extension.js")"

printf 'not-a-valid-sha256-line\n' > "$winv_install_test/malformed.sums"
if out=$(bash install.sh --local "$winv_install_test/explicit/custom-name.zip" --checksum "$winv_install_test/malformed.sums" 2>&1); then
    printf 'FAIL: malformed SHA256SUMS accepted\n' >&2; exit 1
fi
printf '%s\n' "$out" >> "$cli_log"
test "$before" = "$(sha256sum "$target/extension.js")"

: > "$winv_install_test/empty.sums"
if out=$(bash install.sh --local "$winv_install_test/explicit/custom-name.zip" --checksum "$winv_install_test/empty.sums" 2>&1); then
    printf 'FAIL: empty SHA256SUMS accepted\n' >&2; exit 1
fi
printf '%s\n' "$out" >> "$cli_log"
test "$before" = "$(sha256sum "$target/extension.js")"

# 3. Adversarial ZIP fixture rejections
python3 - "dist/$asset" "$winv_install_test/adv" <<'PY'
import json, pathlib, stat, sys, zipfile

src_zip = pathlib.Path(sys.argv[1])
out_dir = pathlib.Path(sys.argv[2])
out_dir.mkdir(parents=True, exist_ok=True)

with zipfile.ZipFile(src_zip) as src:
    base_entries = [(info, src.read(info.filename)) for info in src.infolist()]

def write_fixture(name, mutate):
    with zipfile.ZipFile(out_dir / f'{name}.zip', 'w', compression=zipfile.ZIP_DEFLATED) as dst:
        mutate(dst)

def copy_base(dst, skip=()):
    for info, data in base_entries:
        if info.filename in skip:
            continue
        dst.writestr(info, data)

write_fixture('traversal', lambda d: (copy_base(d), d.writestr('../escaped', 'unsafe')))
write_fixture('absolute', lambda d: (copy_base(d), d.writestr('/tmp/abs-escaped', 'unsafe')))
write_fixture('backslash', lambda d: (copy_base(d), d.writestr('foo\\escaped', 'unsafe')))
write_fixture('duplicate', lambda d: (copy_base(d), d.writestr('extension.js', 'dup')))

def add_symlink(d, member_name, target):
    copy_base(d)
    zi = zipfile.ZipInfo(member_name)
    zi.create_system = 3
    zi.external_attr = (stat.S_IFLNK | 0o777) << 16
    d.writestr(zi, target)

write_fixture('symlink', lambda d: add_symlink(d, 'bad-link', '/etc/passwd'))
write_fixture('broken-symlink', lambda d: add_symlink(d, 'broken-link', '/nonexistent/target'))

def add_fifo(d):
    copy_base(d)
    zi = zipfile.ZipInfo('bad-fifo')
    zi.create_system = 3
    zi.external_attr = (stat.S_IFIFO | 0o644) << 16
    d.writestr(zi, b'')

write_fixture('fifo', add_fifo)

def add_many_members(d):
    copy_base(d)
    for i in range(1005):
        d.writestr(f'extra/f_{i}.txt', 'x')

write_fixture('too-many', add_many_members)

def add_bomb(d):
    copy_base(d)
    d.writestr('bomb.bin', b'\x00' * (65 * 1024 * 1024))

write_fixture('bomb', add_bomb)
write_fixture('missing-meta', lambda d: copy_base(d, skip=('metadata.json',)))

meta_raw = dict(base_entries)[next(i for i, _ in base_entries if i.filename == 'metadata.json')]
meta = json.loads(meta_raw)

bad_uuid = dict(meta, uuid='evil@attacker.local')
write_fixture('bad-uuid', lambda d: (copy_base(d, skip=('metadata.json',)), d.writestr('metadata.json', json.dumps(bad_uuid))))

bad_shell = dict(meta)
bad_shell['shell-version'] = ['40']
write_fixture('bad-shell', lambda d: (copy_base(d, skip=('metadata.json',)), d.writestr('metadata.json', json.dumps(bad_shell))))
PY

for fixture in traversal absolute backslash duplicate symlink broken-symlink fifo too-many bomb missing-meta bad-uuid bad-shell; do
    if out=$(bash install.sh --local "$winv_install_test/adv/${fixture}.zip" 2>&1); then
        printf 'FAIL: adversarial ZIP %s accepted\n' "$fixture" >&2
        exit 1
    fi
    printf '%s\n' "$out" >> "$cli_log"
    test "$before" = "$(sha256sum "$target/extension.js")"
done
test ! -f "$winv_install_test/escaped"
test ! -f "/tmp/abs-escaped"

# 4. Broken target symlink recovery
rm -rf "$target"
ln -s /nonexistent/winv-broken "$target"
out=$(bash install.sh --local "dist/$asset" 2>&1)
printf '%s\n' "$out" >> "$cli_log"
test -d "$target" && test ! -L "$target" && test -f "$target/extension.js"
find "$XDG_DATA_HOME/winv/backups" -type l | grep -q .

# 5. CLI flag validation & uniform English CLI output
out=$(bash install.sh --help 2>&1)
printf '%s\n' "$out" >> "$cli_log"
printf '%s\n' "$out" | grep -Fq 'Usage: bash install.sh'

check_flag_rejects() {
    if out=$(bash install.sh "$@" 2>&1); then
        printf 'FAIL: invalid CLI flags accepted: %s\n' "$*" >&2
        exit 1
    fi
    printf '%s\n' "$out" >> "$cli_log"
}
check_flag_rejects --checksum dist/SHA256SUMS
check_flag_rejects --local ""
check_flag_rejects --local=
check_flag_rejects --local "dist/$asset" --local "dist/$asset"
check_flag_rejects --local "dist/$asset" --checksum dist/SHA256SUMS --checksum dist/SHA256SUMS
check_flag_rejects --bogus

python3 - "$cli_log" <<'PY'
import pathlib, re, sys
text = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')
non_ascii = [ch for ch in text if ord(ch) > 127]
assert not non_ascii, f'Non-ASCII character in CLI output: {non_ascii[:5]}'
assert not re.search(r'\b(Erro|Histórico|Atalho|Área|Preferências)\b', text), 'Portuguese text leaked into installer CLI output'
PY

# 6. Mocked curl release install (bad checksum abort + valid SHA256SUMS install)
cat > "$winv_install_test/bin/curl" <<'CURL'
#!/usr/bin/env bash
set -eu
url=''
output=''
while [ "$#" -gt 0 ]; do
    case "$1" in
        https:*) url="$1" ;;
        --output) shift; output="$1" ;;
    esac
    shift
done
cp "$WINV_INSTALL_FIXTURE/${url##*/}" "$output"
CURL
chmod +x "$winv_install_test/bin/curl"
cp "dist/$asset" "$WINV_INSTALL_FIXTURE/$asset"
printf '%064d  %s\n' 0 "$asset" > "$WINV_INSTALL_FIXTURE/SHA256SUMS"
if PATH="$winv_install_test/bin:$PATH" bash install.sh > "$winv_install_test/rejection.log" 2>&1; then
    printf 'FAIL: invalid release checksum accepted\n' >&2; exit 1
fi
test "$before" = "$(sha256sum "$target/extension.js")"
cp dist/SHA256SUMS "$WINV_INSTALL_FIXTURE/SHA256SUMS"
PATH="$winv_install_test/bin:$PATH" bash install.sh
test -s "$target/locale/pt_BR/LC_MESSAGES/winv.mo"
test -s "$target/locale/zh_CN/LC_MESSAGES/winv.mo"
test -s "$target/i18n.js"
test -s "$target/locale/es/LC_MESSAGES/winv.mo"
printf 'PASS: sibling/explicit/standalone --local, tampered/malformed sums, 12 adversarial ZIPs, broken-symlink recovery, CLI flags/English, preserved history/settings, and release SHA-256\n'
