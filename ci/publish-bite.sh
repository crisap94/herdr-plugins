#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
for tool in bun node npm tar git; do
    command -v "$tool" >/dev/null 2>&1 || { echo "publish-bite: 3 — NOT COVERED: no $tool on PATH" >&2; exit 3; }
done
[ -x "$REPO/node_modules/.bin/tsc" ] || { echo "publish-bite: 3 — NOT COVERED: run 'bun install' at the repository root" >&2; exit 3; }
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export LC_ALL=C
wrong=0
UNITS=(session-ledger session-ledger-sqlite recap-view)
exits() {
    local want="$1" what="$2"; shift 2
    "$@" >"$scratch/last.log" 2>&1
    local got=$?
    [ "$got" -eq "$want" ] || { echo "bite: $what — wanted exit $want, got $got" >&2; head -n 8 "$scratch/last.log" >&2; wrong=$((wrong + 1)); }
}

good="$scratch/good"
cd "$REPO" || exit 3
for unit in "${UNITS[@]}"; do
    exits 0 "pack $unit" bun ci/pack-unit.ts "packages/$unit" --dry-run --out "$good"
done
exits 0 "the smoke test of the three real tarballs" bash ci/publish-smoke.sh "$good"

tampered() {
    local unit="$1" edit="$2" name="$3"
    local dir="$scratch/tamper-$name"
    mkdir -p "$dir/extract"
    cp "$good"/*.tgz "$dir/"
    local tarball=("$dir"/stateforge-labs-"$unit"-[0-9]*.tgz)
    tar -xzf "${tarball[0]}" -C "$dir/extract" && (cd "$dir/extract" && eval "$edit") && tar -czf "${tarball[0]}" -C "$dir/extract" package || return 3
    bash "$HERE/publish-smoke.sh" "$dir"
}
expect_refused() {
    local what="$1"; shift
    tampered "$@" >"$scratch/last.log" 2>&1
    local got=$?
    [ "$got" -eq 1 ] || { echo "bite: $what — wanted exit 1, got $got" >&2; head -n 8 "$scratch/last.log" >&2; wrong=$((wrong + 1)); }
}
expect_refused "a ./testkit export that survives" session-ledger "sed -i 's#\"./compaction-timing\": {#\"./testkit\": {\"import\": \"./dist/index.js\"}, \"./compaction-timing\": {#' package/package.json" testkit
expect_refused "an ./unstable/* export that survives" recap-view "sed -i 's#\"exports\": {#\"exports\": {\"./unstable/x\": \"./dist/index.js\",#' package/package.json" unstable
expect_refused "a workspace:* that survives" session-ledger-sqlite "sed -i 's#\"\\^0.1.0\"#\"workspace:*\"#' package/package.json" workspace
expect_refused "a dependent range that is not the core's version" recap-view "sed -i 's#\"\\^0.1.0\"#\"^9.9.9\"#' package/package.json" range
expect_refused "a private flag that survives" session-ledger "sed -i 's#\"type\": \"module\"#\"private\": true, \"type\": \"module\"#' package/package.json" private
expect_refused "a subpath missing from dist" session-ledger "rm package/dist/compaction-timing/index.js" missing
expect_refused "a declaration missing from dist" session-ledger-sqlite "rm package/dist/driver.d.ts" nodts
expect_refused "a stray test/ file in the tarball" session-ledger "mkdir -p package/test && echo x > package/test/a.test.ts" stray
empty="$scratch/empty"; mkdir -p "$empty"
exits 3 "a smoke test with no tarballs" bash "$HERE/publish-smoke.sh" "$empty"
exits 3 "a smoke test with no folder" bash "$HERE/publish-smoke.sh"

ws="$scratch/ws"
mkdir -p "$ws/node_modules"
ln -s "$REPO/node_modules/@types" "$ws/node_modules/@types"
unit() {
    local dir="$1" name="$2" version="$3" deps="$4" body="$5"
    mkdir -p "$ws/packages/$dir/src"
    printf '{"name":"@stateforge-labs/%s","version":"%s","private":true,"type":"module","license":"MIT","exports":{".":"./src/index.ts","./testkit":"./testkit/index.ts"},"dependencies":%s}\n' "$name" "$version" "$deps" > "$ws/packages/$dir/package.json"
    printf '%s\n' "$body" > "$ws/packages/$dir/src/index.ts"
    printf '# %s\n' "$name" > "$ws/packages/$dir/README.md"
    printf 'MIT\n' > "$ws/packages/$dir/LICENSE"
    cp "$REPO/packages/session-ledger/tsconfig.json" "$ws/packages/$dir/tsconfig.json"
}
unit demo-core demo-core 0.2.0 '{}' 'export const core = 1;'
unit demo-lib demo-lib 0.0.0 '{"@stateforge-labs/demo-core":"workspace:*"}' "import { core } from '@stateforge-labs/demo-core';
export const lib = core + 1;"
git -C "$ws" init --quiet
pack() { (cd "$ws" && bun "$REPO/ci/pack-unit.ts" "$@" --tsc "$REPO/node_modules/.bin/tsc" --out "$ws/out"); }
exits 0 "pack a good two-unit workspace" pack packages/demo-lib --dry-run
exits 1 "publish a unit at 0.0.0" pack packages/demo-lib --publish demo-lib-v0.0.0
exits 1 "publish a unit under a tag that names another version" pack packages/demo-core --publish demo-core-v0.3.0
exits 0 "publish a unit under its own tag" pack packages/demo-core --publish demo-core-v0.2.0
unit demo-lib demo-lib 0.1.0 '{"@stateforge-labs/demo-core":"workspace:*"}' "import { core } from '@stateforge-labs/demo-core';
export const lib = core + 1;"
exits 1 "publish a dependent whose core has no tag" pack packages/demo-lib --publish demo-lib-v0.1.0
git -C "$ws" -c user.name=bite -c user.email=bite@example.invalid commit --quiet --allow-empty -m bite
git -C "$ws" tag demo-core-v0.2.0
exits 0 "publish a dependent whose core is tagged" pack packages/demo-lib --publish demo-lib-v0.1.0
printf "export { x } from '../testkit/index.ts';\n" > "$ws/packages/demo-core/src/index.ts"
exits 1 "a src file importing testkit" pack packages/demo-core --dry-run
printf "import { x } from '#test/x.ts';\nexport { x };\n" > "$ws/packages/demo-core/src/index.ts"
exits 1 "a src file importing #test" pack packages/demo-core --dry-run
printf "export const broken: number = 'a';\n" > "$ws/packages/demo-core/src/index.ts"
exits 1 "a src file that does not type-check" pack packages/demo-core --dry-run
rm -rf "$ws/packages/demo-core/src"
exits 3 "a unit with no src" pack packages/demo-core --dry-run
exits 3 "no unit named" pack --dry-run

[ "$wrong" -eq 0 ] && { echo "publish-bite: the packer and the smoke test accept the real packages and refuse every seeded fault"; exit 0; }
echo "publish-bite: $wrong probe(s) answered wrongly" >&2
exit 1
