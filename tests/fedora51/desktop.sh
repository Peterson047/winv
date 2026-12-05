#!/usr/bin/env bash
set -euo pipefail

export XDG_CONFIG_HOME="$HOME/.config"
export XDG_DATA_HOME="$HOME/.local/share"
export XDG_STATE_HOME="$HOME/.local/state"
export XDG_CACHE_HOME="$HOME/.cache"
export XDG_RUNTIME_DIR=/tmp/winv-fedora51-runtime
export GSETTINGS_BACKEND=keyfile
export GSK_RENDERER=cairo
export XDG_CURRENT_DESKTOP=GNOME
export GNOME_SHELL_SESSION_MODE=user
mkdir -p "$XDG_CONFIG_HOME" "$XDG_STATE_HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

uuid=winv@peterson047.github.io
extension_dir="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
mkdir -p "$extension_dir"
python3 -m zipfile -e "/work/dist/$uuid.shell-extension.zip" "$extension_dir"
gsettings set org.gnome.shell enabled-extensions "['$uuid']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version "$(gnome-shell --version | awk '{print $NF}')"
gsettings set org.gnome.desktop.session idle-delay 0

cat > "$HOME/Teste-WinV.txt" <<'EOF'
Teste do WinV — Fedora 45 / GNOME 51

Copie este texto e abra o histórico com Super+V.
Use Super+. para abrir os emojis.
Teste também as abas, favoritos, imagens, busca e preferências.
Você pode clicar no ícone de área de transferência no painel superior.

Texto para copiar: Olá do Fedora! 🚀
EOF

# The development kit transfers its virtual monitor through local PipeWire.
pipewire > "$XDG_STATE_HOME/pipewire.log" 2>&1 &
pipewire_pid=$!
for ((attempt = 0; attempt < 100; attempt++)); do
    if [ -S "$XDG_RUNTIME_DIR/pipewire-0" ]; then break; fi
    if ! kill -0 "$pipewire_pid" 2>/dev/null; then
        cat "$XDG_STATE_HOME/pipewire.log" >&2
        exit 1
    fi
    sleep 0.1
done

wireplumber > "$XDG_STATE_HOME/wireplumber.log" 2>&1 &
wireplumber_pid=$!

gnome-shell --mode=user --devkit --wayland --no-x11 \
    --wayland-display=winv-fedora51 --devkit-args='--monitor-size 1280x900' \
    > "$XDG_STATE_HOME/gnome-shell.log" 2>&1 &
shell_pid=$!
trap 'kill "$shell_pid" "$wireplumber_pid" "$pipewire_pid" 2>/dev/null || true' EXIT
for ((attempt = 0; attempt < 200; attempt++)); do
    if [ -S "$XDG_RUNTIME_DIR/winv-fedora51" ]; then break; fi
    if ! kill -0 "$shell_pid" 2>/dev/null; then
        cat "$XDG_STATE_HOME/gnome-shell.log" >&2
        wait "$shell_pid"
        exit 1
    fi
    sleep 0.1
done
if [ ! -S "$XDG_RUNTIME_DIR/winv-fedora51" ]; then
    printf 'GNOME 51 did not create its Wayland display.\n' >&2
    exit 1
fi

export WAYLAND_DISPLAY=winv-fedora51
dbus-update-activation-environment WAYLAND_DISPLAY XDG_RUNTIME_DIR \
    XDG_CURRENT_DESKTOP XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME \
    XDG_CACHE_HOME GSETTINGS_BACKEND GSK_RENDERER
gnome-text-editor "$HOME/Teste-WinV.txt" > "$XDG_STATE_HOME/text-editor.log" 2>&1 &
wait "$shell_pid"
