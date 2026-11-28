#!/usr/bin/env bash
# Install the GitHub release, or a local candidate: bash install.sh --local FILE [--checksum SHA256SUMS].
set -euo pipefail

uuid='winv@peterson047.github.io'
repository='Peterson047/winv'
asset="$uuid.shell-extension.zip"
local_package=''
checksum_arg=''

usage() {
    printf 'Usage: bash install.sh [--local package.zip [--checksum SHA256SUMS]] [-h|--help]\n'
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --local)
            [ "$#" -ge 2 ] && [ -n "${2:-}" ] || { printf 'Error: --local requires a file path.\n' >&2; exit 1; }
            [ -z "$local_package" ] || { printf 'Error: --local specified multiple times.\n' >&2; exit 1; }
            local_package="$2"
            shift 2
            ;;
        --local=*)
            val="${1#*=}"
            [ -n "$val" ] || { printf 'Error: --local requires a file path.\n' >&2; exit 1; }
            [ -z "$local_package" ] || { printf 'Error: --local specified multiple times.\n' >&2; exit 1; }
            local_package="$val"
            shift
            ;;
        --checksum)
            [ "$#" -ge 2 ] && [ -n "${2:-}" ] || { printf 'Error: --checksum requires a file path.\n' >&2; exit 1; }
            [ -z "$checksum_arg" ] || { printf 'Error: --checksum specified multiple times.\n' >&2; exit 1; }
            checksum_arg="$2"
            shift 2
            ;;
        --checksum=*)
            val="${1#*=}"
            [ -n "$val" ] || { printf 'Error: --checksum requires a file path.\n' >&2; exit 1; }
            [ -z "$checksum_arg" ] || { printf 'Error: --checksum specified multiple times.\n' >&2; exit 1; }
            checksum_arg="$val"
            shift
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            printf 'Error: unknown argument: %s\n' "$1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

if [ -n "$checksum_arg" ] && [ -z "$local_package" ]; then
    printf 'Error: --checksum can only be used together with --local.\n' >&2
    exit 1
fi

if [ "$(id -u)" -eq 0 ]; then
    printf 'Error: run as your normal GNOME session user, without sudo.\n' >&2
    exit 1
fi

for dependency in python3 glib-compile-schemas gsettings gnome-shell; do
    command -v "$dependency" >/dev/null || { printf 'Error: missing required dependency: %s\n' "$dependency" >&2; exit 1; }
done

work_dir=''
staging_dir=''
trap 'rm -rf -- "${work_dir:-}" "${staging_dir:-}"' EXIT
work_dir=$(mktemp -d "${TMPDIR:-/tmp}/winv-install.XXXXXX")

checksum_file=''
if [ -n "$local_package" ]; then
    [ -f "$local_package" ] || { printf 'Error: package file not found: %s\n' "$local_package" >&2; exit 1; }
    cp -- "$local_package" "$work_dir/$asset"
    if [ -n "$checksum_arg" ]; then
        [ -f "$checksum_arg" ] || { printf 'Error: checksum file not found: %s\n' "$checksum_arg" >&2; exit 1; }
        checksum_file="$checksum_arg"
    else
        sibling_checksum="$(dirname -- "$local_package")/SHA256SUMS"
        if [ -f "$sibling_checksum" ]; then
            checksum_file="$sibling_checksum"
        else
            printf 'Note: no sibling SHA256SUMS found; skipping checksum verification for standalone local package.\n'
        fi
    fi
else
    for dependency in curl sha256sum; do
        command -v "$dependency" >/dev/null || { printf 'Error: missing required dependency: %s\n' "$dependency" >&2; exit 1; }
    done
    release_url="https://github.com/$repository/releases/latest/download"
    printf 'Downloading latest WinV release...\n'
    curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
        "$release_url/$asset" --output "$work_dir/$asset"
    curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
        "$release_url/SHA256SUMS" --output "$work_dir/SHA256SUMS"
    checksum_file="$work_dir/SHA256SUMS"
fi

if [ -n "$checksum_file" ]; then
    command -v sha256sum >/dev/null || { printf 'Error: missing required dependency: sha256sum\n' >&2; exit 1; }
    expected=$(python3 - "$checksum_file" "$asset" "${local_package:-}" <<'PY'
import os, re, sys

checksum_path, asset_name, local_path = sys.argv[1:4]
line_re = re.compile(r'^([a-f0-9]{64})[ \t][ *](.+)$')
entries = {}
with open(checksum_path, 'r', encoding='utf-8') as f:
    for raw in f:
        line = raw.rstrip('\r\n')
        if not line:
            continue
        m = line_re.match(line)
        if not m:
            raise SystemExit(f'Error: malformed line in SHA256SUMS: {line!r}')
        digest, name = m.groups()
        entries.setdefault(name, []).append(digest)

candidates = []
if local_path:
    local_name = os.path.basename(local_path)
    if local_name in entries:
        candidates = entries[local_name]
    elif asset_name in entries:
        candidates = entries[asset_name]
else:
    candidates = entries.get(asset_name, [])

if len(candidates) != 1:
    raise SystemExit('Error: missing or ambiguous SHA-256 entry in SHA256SUMS.')
print(candidates[0])
PY
    )
    actual=$(sha256sum -- "$work_dir/$asset")
    if [ "${actual%% *}" != "$expected" ]; then
        printf 'Error: SHA-256 mismatch. Installation aborted.\n' >&2
        exit 1
    fi
    printf 'SHA-256 checksum verified.\n'
fi

python3 - "$work_dir/$asset" "$work_dir/unpacked" "$uuid" <<'PY'
import json, os, pathlib, stat, subprocess, sys, zipfile

archive, destination, uuid = sys.argv[1:]
MAX_MEMBERS = 1000
MAX_BYTES = 64 * 1024 * 1024
MAX_META_BYTES = 64 * 1024

with zipfile.ZipFile(archive) as package:
    members = package.infolist()
    if len(members) > MAX_MEMBERS or sum(i.file_size for i in members) > MAX_BYTES:
        raise SystemExit('Error: WinV package exceeds maximum allowed size.')

    seen = set()
    for member in members:
        name = member.filename
        if '\x00' in name or '\\' in name or name in seen:
            raise SystemExit(f'Error: invalid or duplicate path inside WinV package: {name!r}')
        seen.add(name)
        path = pathlib.PurePosixPath(name)
        if path.is_absolute() or '..' in path.parts:
            raise SystemExit(f'Error: unsafe path inside WinV package: {name!r}')
        mode = member.external_attr >> 16
        ftype = stat.S_IFMT(mode)
        if stat.S_ISLNK(mode) or ftype not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise SystemExit(f'Error: unsupported file type inside WinV package: {name!r}')
        if (member.is_dir() and ftype == stat.S_IFREG) or (not member.is_dir() and ftype == stat.S_IFDIR):
            raise SystemExit(f'Error: inconsistent directory entry inside WinV package: {name!r}')

    try:
        meta_info = package.getinfo('metadata.json')
    except KeyError:
        raise SystemExit('Error: required file missing: metadata.json')
    meta_ftype = stat.S_IFMT(meta_info.external_attr >> 16)
    if meta_info.is_dir() or meta_ftype not in (0, stat.S_IFREG) or meta_info.file_size > MAX_META_BYTES:
        raise SystemExit('Error: invalid metadata.json inside WinV package.')
    with package.open(meta_info) as mf:
        meta_raw = mf.read(MAX_META_BYTES + 1)
    if len(meta_raw) > MAX_META_BYTES:
        raise SystemExit('Error: metadata.json exceeds maximum allowed size.')
    metadata = json.loads(meta_raw)

    if metadata.get('uuid') != uuid:
        raise SystemExit('Error: invalid UUID in WinV package.')
    major = subprocess.check_output(['gnome-shell', '--version'], text=True).split()[-1].split('.')[0]
    if major not in metadata.get('shell-version', []):
        raise SystemExit(f'Error: this release does not support GNOME {major}.')
    for required in ('extension.js', 'prefs.js', 'stylesheet.css', 'schemas/org.gnome.shell.extensions.winv.gschema.xml'):
        if required not in seen:
            raise SystemExit(f'Error: required file missing: {required}')

    dest_root = pathlib.Path(destination).resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    total_written = 0
    for member in members:
        rel = pathlib.PurePosixPath(member.filename)
        if not rel.parts:
            continue
        target_path = (dest_root / rel).resolve()
        if target_path == dest_root or not target_path.is_relative_to(dest_root):
            raise SystemExit(f'Error: path traversal blocked during extraction: {member.filename!r}')
        if member.is_dir():
            target_path.mkdir(parents=True, exist_ok=True)
            os.chmod(target_path, 0o755)
        else:
            target_path.parent.mkdir(parents=True, exist_ok=True)
            with package.open(member, 'r') as src, open(target_path, 'wb') as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    total_written += len(chunk)
                    if total_written > MAX_BYTES:
                        raise SystemExit('Error: WinV package exceeds maximum extracted size.')
                    dst.write(chunk)
            os.chmod(target_path, 0o644)

    print('Package validated: WinV ' + str(metadata.get('version-name', metadata.get('version', 'unknown'))))
PY

glib-compile-schemas --strict "$work_dir/unpacked/schemas"

data_dir="${XDG_DATA_HOME:-$HOME/.local/share}"
extensions_dir="$data_dir/gnome-shell/extensions"
target="$extensions_dir/$uuid"
mkdir -p -- "$extensions_dir" "$data_dir/winv/backups"

# Stage on the destination filesystem before touching the installed version.
staging_dir=$(mktemp -d "$extensions_dir/.winv-stage.XXXXXX")
cp -a -- "$work_dir/unpacked/." "$staging_dir/"
chmod 0755 -- "$staging_dir"

backup=''
if [ -e "$target" ] || [ -L "$target" ]; then
    backup=$(mktemp -d "$data_dir/winv/backups/install.XXXXXX")
    mv -- "$target" "$backup/$uuid"
fi

if ! mv -- "$staging_dir" "$target"; then
    if [ -n "$backup" ]; then mv -- "$backup/$uuid" "$target"; fi
    printf 'Error: failed to install WinV. Previous version restored.\n' >&2
    exit 1
fi

python3 - "$uuid" <<'PY'
import ast, json, subprocess, sys
uuid = sys.argv[1]
for key, enable in [('enabled-extensions', True), ('disabled-extensions', False)]:
    raw = subprocess.check_output(['gsettings', 'get', 'org.gnome.shell', key], text=True).strip()
    values = ast.literal_eval(raw.removeprefix('@as '))
    if not isinstance(values, list):
        raise SystemExit(f'Error: unexpected GSettings list format for {key}')
    values = [value for value in values if value != uuid]
    if enable:
        values.append(uuid)
    subprocess.run(['gsettings', 'set', 'org.gnome.shell', key, json.dumps(values)], check=True)
PY

printf 'WinV installed. Clipboard history and preferences preserved.\n'
if [ -n "$backup" ]; then printf 'Previous extension backup: %s\n' "$backup/$uuid"; fi
printf 'Log out and log back in to load the updated extension, then press Super+V or Super+.\n'
