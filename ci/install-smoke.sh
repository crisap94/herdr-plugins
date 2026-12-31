#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
daemon=""
cleanup() {
    [ -z "$daemon" ] || kill "$daemon" 2>/dev/null || true
    rm -rf "$work"
}
trap cleanup EXIT
git clone --quiet "$ROOT" "$work/checkout"
cd "$work/checkout/tab-recap"
bun install --frozen-lockfile --production
for tool in node_modules/oxlint ../node_modules/oxlint; do
    [ ! -e "$tool" ] || { echo "install-smoke: 1 — a production install brought a dev tool ($tool)" >&2; exit 1; }
done
for sdk in node_modules/@anthropic-ai/claude-agent-sdk ../node_modules/@anthropic-ai/claude-agent-sdk; do
    [ ! -e "$sdk" ] || { echo "install-smoke: 1 — a production install brought an optional peer SDK ($sdk)" >&2; exit 1; }
done
mkdir -p "$work/home" "$work/state" "$work/config"
isolated() {
    env -i PATH="$PATH" HOME="$work/home" HERDR_PLUGIN_STATE_DIR="$work/state" HERDR_PLUGIN_CONFIG_DIR="$work/config" TAB_RECAP_SCOPE=off ${TAB_RECAP_FROM_SOURCE:+"TAB_RECAP_FROM_SOURCE=$TAB_RECAP_FROM_SOURCE"} "$@"
}
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' herdr-plugin.toml | head -n 1)"
isolated bun bin/tab-recap.mjs status
isolated bun bin/build.ts
[ -x dist/tab-recap ] && [ -f dist/tab-recap.stamp ] || { echo "install-smoke: 1 — the build left no binary or stamp" >&2; exit 1; }
runs() { isolated bun bin/run.ts status | sed -n 's/^bun  *\([^ ]*\) .*$/\1/p'; }
expect_binary() {
    case "$(runs)" in */dist/tab-recap) ;; *) echo "install-smoke: 1 — $1: bin/run.ts did not run the binary" >&2; exit 1 ;; esac
}
expect_source() {
    case "$(runs)" in */dist/tab-recap | '') echo "install-smoke: 1 — $1: bin/run.ts did not fall back to the source" >&2; exit 1 ;; esac
}
expect_binary "a fresh build"
[ "$(isolated bun bin/run.ts status | sed -n 's/^version  *//p')" = "$version" ] || { echo "install-smoke: 1 — the binary does not report the manifest's version $version" >&2; exit 1; }
TAB_RECAP_FROM_SOURCE=1 expect_source "TAB_RECAP_FROM_SOURCE=1"
touch src/host/install.mjs
expect_source "a source file newer than the binary"
isolated bun bin/build.ts
expect_binary "a rebuild over unchanged sources"
rm dist/tab-recap.stamp
expect_source "a missing stamp"
isolated bun bin/build.ts
expect_binary "a build after a missing stamp"
isolated bun bin/run.ts --help | grep -q 'hooks|pane' || { echo "install-smoke: 1 — the binary's command list lacks the commands behind the static slot map (hooks, pane)" >&2; exit 1; }
unknown=0
isolated bun bin/run.ts launch nope 2>/dev/null || unknown=$?
[ "$unknown" = 2 ] || { echo "install-smoke: 1 — launch nope exited $unknown, not 2" >&2; exit 1; }
isolated bun bin/run.ts ensure
for _ in $(seq 1 40); do [ -s "$work/state/daemon.pid" ] && break; sleep 0.5; done
[ -s "$work/state/daemon.pid" ] || { echo "install-smoke: 1 — the compiled daemon wrote no pidfile" >&2; exit 1; }
daemon="$(cat "$work/state/daemon.pid")"
if [ -r "/proc/$daemon/cmdline" ]; then command="$(tr '\0' ' ' < "/proc/$daemon/cmdline")"; else command="$(ps -ww -o command= -p "$daemon")"; fi
case "$command" in */dist/tab-recap\ launch\ daemon\ *) ;; *) echo "install-smoke: 1 — the daemon is not the binary's launch daemon: $command" >&2; exit 1 ;; esac
case "$command" in */daemon/launch.mjs*) ;; *) echo "install-smoke: 1 — the daemon's command line would not be found by a version before the binary: $command" >&2; exit 1 ;; esac
isolated bun bin/run.ts status | grep -q "^daemon  *pid $daemon " || { echo "install-smoke: 1 — status does not find the compiled daemon $daemon" >&2; exit 1; }
answered=""
for _ in $(seq 1 40); do
    if isolated bun bin/run.ts autocompact 2>/dev/null | grep -q 'autocompact decisions'; then answered=1; break; fi
    sleep 0.5
done
[ -n "$answered" ] || { echo "install-smoke: 1 — a command that opens the store did not answer from the compiled binary within 20 s of the daemon's start" >&2; exit 1; }
kill "$daemon"
for _ in $(seq 1 40); do kill -0 "$daemon" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$daemon" 2>/dev/null; then echo "install-smoke: 1 — the compiled daemon did not stop on SIGTERM" >&2; exit 1; fi
daemon=""
echo "install-smoke: ok ($(git -C "$work/checkout" rev-parse --short HEAD))"
