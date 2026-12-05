#!/usr/bin/env bash
set -euo pipefail

# Only session/power management is a fixture. Shell, Mutter, GTK, clipboard,
# virtual input and the extension are real Fedora packages and WinV code.
mkdir -p /run/dbus
dbus-daemon --system --fork --nopidfile
python3 -m dbusmock --system --template logind --logfile /tmp/logind-mock.log &
mock_pid=$!
trap 'kill "$mock_pid" 2>/dev/null || true' EXIT
python3 - "$(id -u tester)" <<'PY'
import dbus
import sys
import time

bus = dbus.SystemBus()
for attempt in range(100):
    if bus.name_has_owner('org.freedesktop.login1'):
        break
    time.sleep(0.05)
else:
    raise RuntimeError('Isolated logind fixture did not start')
obj = bus.get_object('org.freedesktop.login1', '/org/freedesktop/login1')
mock = dbus.Interface(obj, 'org.freedesktop.DBus.Mock')
mock.AddSession('c1', 'seat0', dbus.UInt32(int(sys.argv[1])), 'tester', True)
# dbusmock 0.38's GetUser implementation concatenates a uint and a string.
mock.AddMethod('org.freedesktop.login1.Manager', 'GetUser', 'u', 'o',
               'ret = "/org/freedesktop/login1/user/" + str(args[0])')
PY

export XDG_SESSION_ID=c1
shell_version=$(gnome-shell --version)
printf '%s\n' "$shell_version"
if [[ "$shell_version" != 'GNOME Shell 51.'* ]]; then
    printf 'This environment must run GNOME Shell 51.\n' >&2
    exit 1
fi
case "${1:---headless}" in
    --headless) runuser -u tester -- bash tests/runtime.sh ;;
    --desktop) runuser -u tester -- dbus-run-session -- bash tests/fedora51/desktop.sh ;;
    *) printf 'Unknown mode: %s\n' "$1" >&2; exit 2 ;;
esac
