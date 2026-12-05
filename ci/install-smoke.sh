#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --quiet "$ROOT" "$work/checkout"
cd "$work/checkout/tab-recap"
bun install --frozen-lockfile --production
for tool in node_modules/oxlint ../node_modules/oxlint; do
    [ ! -e "$tool" ] || { echo "install-smoke: 1 — a production install brought a dev tool ($tool)" >&2; exit 1; }
done
export HERDR_PLUGIN_STATE_DIR="$work/state" HERDR_PLUGIN_CONFIG_DIR="$work/config"
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' herdr-plugin.toml | head -n 1)"
bun bin/tab-recap.mjs status
bun bin/build.ts
[ -x dist/tab-recap ] && [ -f dist/tab-recap.stamp ] || { echo "install-smoke: 1 — the build left no binary or stamp" >&2; exit 1; }
runs() { sh bin/run status | sed -n 's/^bun  *\([^ ]*\) .*$/\1/p'; }
expect_binary() {
    case "$(runs)" in */dist/tab-recap) ;; *) echo "install-smoke: 1 — $1: bin/run did not run the binary" >&2; exit 1 ;; esac
}
expect_source() {
    case "$(runs)" in */dist/tab-recap | '') echo "install-smoke: 1 — $1: bin/run did not fall back to the source" >&2; exit 1 ;; esac
}
expect_binary "a fresh build"
[ "$(sh bin/run status | sed -n 's/^version  *//p')" = "$version" ] || { echo "install-smoke: 1 — the binary does not report the manifest's version $version" >&2; exit 1; }
TAB_RECAP_FROM_SOURCE=1 expect_source "TAB_RECAP_FROM_SOURCE=1"
touch src/host/install.mjs
expect_source "a source file newer than the binary"
bun bin/build.ts
expect_binary "a rebuild over unchanged sources"
rm dist/tab-recap.stamp
expect_source "a missing stamp"
bun bin/build.ts
expect_binary "a build after a missing stamp"
echo "install-smoke: ok ($(git -C "$work/checkout" rev-parse --short HEAD))"
