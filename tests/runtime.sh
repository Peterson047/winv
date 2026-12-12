#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

export WINV_TEST_ROOT
WINV_TEST_ROOT=$(mktemp -d /tmp/winv-runtime.XXXXXX)
all_passed=0
cleanup() {
    if [ "${WINV_KEEP_TMP:-0}" = 0 ] && [ "$all_passed" = 1 ]; then
        rm -rf "$WINV_TEST_ROOT"
    fi
}
trap cleanup EXIT

export XDG_CONFIG_HOME="$WINV_TEST_ROOT/config"
export XDG_DATA_HOME="$WINV_TEST_ROOT/data"
export XDG_CACHE_HOME="$WINV_TEST_ROOT/cache"
export XDG_STATE_HOME="$WINV_TEST_ROOT/state"
export XDG_RUNTIME_DIR="$WINV_TEST_ROOT/runtime"
export GSETTINGS_BACKEND=keyfile
export GNOME_SHELL_SESSION_MODE="${WINV_TEST_SESSION_MODE:-user}"
export XDG_CURRENT_DESKTOP=GNOME
export LIBGL_ALWAYS_SOFTWARE=1
export SHELL_DEBUG=backtrace-warnings

uuid='winv@peterson047.github.io'
runner='winv-test@local'
extension_dir="$XDG_DATA_HOME/gnome-shell/extensions"
mkdir -p "$extension_dir/$uuid" "$extension_dir/$runner" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$WINV_TEST_ROOT/Desktop" "$WINV_TEST_ROOT/locpath"
printf 'XDG_DESKTOP_DIR="%s"\n' "$WINV_TEST_ROOT/Desktop" > "$XDG_CONFIG_HOME/user-dirs.dirs"
chmod 700 "$XDG_RUNTIME_DIR"

cp ./*.js metadata.json emoji.json stylesheet.css "$extension_dir/$uuid/"
cp -r schemas icons "$extension_dir/$uuid/"
glib-compile-schemas --strict "$extension_dir/$uuid/schemas"

# Compile .mo catalogs into the staged extension dir so Extension and ExtensionPreferences load translations.
mkdir -p "$extension_dir/$uuid/locale"
for lang in pt_BR es zh_CN; do
    mkdir -p "$extension_dir/$uuid/locale/$lang/LC_MESSAGES"
    if command -v msgfmt >/dev/null 2>&1; then
        msgfmt --check -o "$extension_dir/$uuid/locale/$lang/LC_MESSAGES/winv.mo" "po/$lang.po"
    elif command -v pybabel >/dev/null 2>&1; then
        pybabel compile -d "$extension_dir/$uuid/locale" -D winv -l "$lang" -i "po/$lang.po" >/dev/null
    else
        msgfmt_py=$(compgen -G "/usr/share/doc/python3*/examples/i18n/msgfmt.py" | head -n1 || true)
        test -n "$msgfmt_py"
        python3 "$msgfmt_py" -o "$extension_dir/$uuid/locale/$lang/LC_MESSAGES/winv.mo" "po/$lang.po"
    fi
done

# Generate isolated en_US.UTF-8 in LOCPATH so GLib's _g_dgettext_should_translate()
# stays enabled even when the host lacks system gnome-shell langpacks (e.g. es),
# allowing LANGUAGE=<loc> to resolve WinV's bundled .mo catalogs in headless Shell.
export LOCPATH="$WINV_TEST_ROOT/locpath"
if [ -f "/usr/share/i18n/locales/en_US" ]; then
    localedef -i en_US -f UTF-8 "$LOCPATH/en_US.UTF-8" >/dev/null 2>&1 || true
    ln -snf "en_US.UTF-8" "$LOCPATH/en_US.utf8" 2>/dev/null || true
fi

cp tests/runtime.js "$extension_dir/$runner/extension.js"
cp tests/clipboard-target.py "$WINV_TEST_ROOT/"
cp tests/prefs_check.js "$WINV_TEST_ROOT/"
if [ -n "${WINV_TEST_REFERENCE_IMAGE:-}" ]; then
    cp -- "$WINV_TEST_REFERENCE_IMAGE" "$WINV_TEST_ROOT/reference.png"
fi
shell_version=$(gnome-shell --version)
shell_major=${shell_version##* }
shell_major=${shell_major%%.*}
[[ "$shell_major" =~ ^[0-9]+$ ]]
printf '{"uuid":"winv-test@local","name":"WinV runtime tests","description":"Isolated tests","shell-version":["%s"],"version":1}\n' \
    "$shell_major" > "$extension_dir/$runner/metadata.json"

shell_command=(gnome-shell "--mode=${WINV_TEST_SESSION_MODE:-user}" --headless --wayland --no-x11 --virtual-monitor=1280x900 --virtual-monitor=1280x900)
if [ "${WINV_TEST_GDB:-0}" = 1 ]; then
    shell_command=(gdb --batch -ex run -ex 'bt 30' --args "${shell_command[@]}")
fi

printf 'Isolated runtime and screenshots (%s): %s\n' "${WINV_TEST_SESSION_MODE:-user}" "$WINV_TEST_ROOT"

check_runtime_log() {
    local log_file="$1"
    local ext_path="$2"
    python3 - "$log_file" "$ext_path" <<'PY'
import pathlib, re, sys

log_path = pathlib.Path(sys.argv[1])
ext_path = sys.argv[2]
lines = log_path.read_text(encoding='utf-8', errors='replace').splitlines()

# Group SHELL_DEBUG=backtrace-warnings stack traces with their preceding header line.
blocks = []
current = []
for line in lines:
    if re.match(r'^(?:\(.*?\):\s+.*?\*\*:|JS ERROR:|Unhandled promise rejection|== Stack trace)', line):
        if current:
            blocks.append('\n'.join(current))
        current = [line]
    elif current and (line.startswith(' ') or line.startswith('\t') or '@' in line):
        current.append(line)
    else:
        if current:
            blocks.append('\n'.join(current))
            current = []
        blocks.append(line)
if current:
    blocks.append('\n'.join(current))

sev_re = re.compile(r'(?:\bCRITICAL\b|\bWARNING\b|\bJS ERROR\b|Unhandled promise rejection)')
winv_re = re.compile(
    r'(?:winv@peterson047\.github\.io|winv-test@local|WinVConfirmDialog|WinVHistoryRow|WinVEmojiCell|WinVIndicator|\bWinV:\b|'
    + re.escape(ext_path) + r')'
)

bad = []
for block in blocks:
    if 'WINV-TEST' in block and 'WINV-TEST FAIL' not in block:
        continue
    if 'WINV-TEST FAIL' in block:
        bad.append(block)
        continue
    if sev_re.search(block) and winv_re.search(block):
        bad.append(block)

if bad:
    sys.stderr.write(f'FAIL: WinV warnings/criticals/errors found in {log_path}:\n')
    for item in bad[:10]:
        sys.stderr.write(item + '\n---\n')
    sys.exit(1)
PY
}

run_shell_phase() {
    local phase="$1"
    local locale="$2"
    local log_file="$WINV_TEST_ROOT/runtime-${phase}-${locale}.log"
    local status=0

    rm -rf "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile" "$XDG_CACHE_HOME/$uuid" \
        "$WINV_TEST_ROOT/PASS" "$WINV_TEST_ROOT/command.json" "$WINV_TEST_ROOT/target.json"
    mkdir -p "$XDG_CONFIG_HOME/glib-2.0/settings" "$XDG_CACHE_HOME"

    gsettings set org.gnome.shell enabled-extensions "['$runner', '$uuid']"
    gsettings set org.gnome.shell disabled-extensions '[]'
    gsettings set org.gnome.shell disable-user-extensions false
    gsettings set org.gnome.shell welcome-dialog-last-shown-version "${shell_version##* }"

    local eff_locale="C.UTF-8"
    local lang_override=""
    local base_loc="${locale%%.*}"
    if [ "$base_loc" != "C" ] && [ "$base_loc" != "POSIX" ]; then
        eff_locale="en_US.UTF-8"
        lang_override="${base_loc}:${base_loc%%_*}"
    fi

    timeout 90s dbus-run-session -- env \
        WINV_TEST_LOCALE="$locale" LOCPATH="$LOCPATH" \
        LANG="$eff_locale" LC_ALL="$eff_locale" LC_MESSAGES="$eff_locale" LANGUAGE="$lang_override" \
        WINV_TEST_PHASE="$phase" \
        "${shell_command[@]}" > "$log_file" 2>&1 || status=$?

    grep 'WINV-TEST' "$log_file" || true
    if [ ! -f "$WINV_TEST_ROOT/PASS" ]; then
        printf 'FAIL [%s %s] (Shell exit %s). See %s\n' "$phase" "$locale" "$status" "$log_file" >&2
        exit 1
    fi
    check_runtime_log "$log_file" "$extension_dir/$uuid"
    printf 'PASS [%s %s]: zero WinV warnings/criticals in %s\n' "$phase" "$locale" "$(basename "$log_file")"
}

if [ "${WINV_TEST_SKIP_FULL:-0}" != 1 ]; then
    run_shell_phase full en_US.UTF-8
fi

locales_list="${WINV_TEST_LOCALES:-C.UTF-8 en_US.UTF-8 pt_BR.UTF-8 es_ES.UTF-8 zh_CN.UTF-8 fr_FR.UTF-8}"
for loc in $locales_list; do
    run_shell_phase i18n "$loc"
done

all_passed=1
printf 'PASS: all runtime phases (%s) completed cleanly\n' "${WINV_TEST_SESSION_MODE:-user}"
