#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

mode=${1:---desktop}
case "$mode" in
    --desktop|--headless) ;;
    *) printf 'Usage: bash tests/fedora51.sh [--desktop|--headless]\n' >&2; exit 2 ;;
esac

docker_command=(docker)
if [ -n "${WINV_DOCKER_CONTEXT:-}" ]; then
    docker_command+=(--context "$WINV_DOCKER_CONTEXT")
fi
"${docker_command[@]}" info >/dev/null

run_args=(--network none --memory 3g --cpus 2 --pids-limit 512 --ulimit core=0)
if [ "$mode" = --desktop ]; then
    host_display=${WAYLAND_DISPLAY:?A Wayland desktop is required for --desktop}
    if [[ "$host_display" != /* ]]; then
        host_display="${XDG_RUNTIME_DIR:?}/$host_display"
    fi
    if [ ! -S "$host_display" ]; then
        printf 'Wayland socket not found: %s\n' "$host_display" >&2
        exit 1
    fi
    run_args+=(--mount "type=bind,src=$host_display,dst=/run/host/wayland-0,readonly"
        -e WAYLAND_DISPLAY=/run/host/wayland-0)
fi

test_uid=$(id -u)
test_gid=$(id -g)
if [ "$test_uid" = 0 ]; then
    printf 'Run this launcher as your desktop user, with Docker access.\n' >&2
    exit 1
fi
image="winv-gnome51-test:fedora45-u${test_uid}-g${test_gid}"
"${docker_command[@]}" build --build-arg "TEST_UID=$test_uid" --build-arg "TEST_GID=$test_gid" \
    -f tests/fedora51/Dockerfile -t "$image" tests/fedora51
bash scripts/build.sh

output=$(mktemp -d /tmp/winv-fedora51.XXXXXX)
stage="$output/source"
mkdir -p "$stage"
cp -a ./*.js metadata.json emoji.json stylesheet.css schemas icons tests po dist "$stage/"
container=''
cleanup() {
    if [ -n "$container" ]; then
        "${docker_command[@]}" stop --time 5 "$container" >/dev/null 2>&1 || true
        "${docker_command[@]}" cp "$container:/home/tester/.local/state/." "$output/desktop-logs" 2>/dev/null || true
        if [ -f "$output/session.log" ]; then
            runtime_dir=$(sed -n 's/^Isolated runtime and screenshots (.*): //p' "$output/session.log" | tail -1)
            if [[ "$runtime_dir" == /tmp/winv-runtime.* ]]; then
                "${docker_command[@]}" cp "$container:$runtime_dir" "$output/runtime" 2>/dev/null || true
            fi
        fi
        "${docker_command[@]}" rm "$container" >/dev/null 2>&1 || true
    fi
    printf 'Fedora 45 / GNOME 51 logs: %s\n' "$output"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

container=$("${docker_command[@]}" create "${run_args[@]}" \
    -e WINV_KEEP_TMP=1 -e "WINV_TEST_LOCALES=${WINV_TEST_LOCALES:-C.UTF-8 en_US.UTF-8 pt_BR.UTF-8 es_ES.UTF-8 zh_CN.UTF-8 fr_FR.UTF-8}" \
    "$image" bash tests/fedora51/entry.sh "$mode")
"${docker_command[@]}" cp "$stage/." "$container:/work/"
printf 'Starting Fedora 45 / GNOME 51 (%s). Logs: %s\n' "$mode" "$output"
set +e
"${docker_command[@]}" start --attach "$container" 2>&1 | tee "$output/session.log"
status=${PIPESTATUS[0]}
set -e
exit "$status"
