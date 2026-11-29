#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARBALLS="${1:-}"
[ -n "$TARBALLS" ] && [ -d "$TARBALLS" ] || { echo "publish-smoke: 3 — NOT COVERED: usage: bash ci/publish-smoke.sh <tarball dir>" >&2; exit 3; }
TARBALLS="$(cd "$TARBALLS" && pwd)"
for tool in bun node tar; do
    command -v "$tool" >/dev/null 2>&1 || { echo "publish-smoke: 3 — NOT COVERED: no $tool on PATH" >&2; exit 3; }
done
NAMES=(session-ledger session-ledger-sqlite recap-view)
tarball_of() {
    local found=("$TARBALLS"/stateforge-labs-"$1"-[0-9]*.tgz)
    printf '%s' "${found[0]}"
}
for unit in "${NAMES[@]}"; do
    found=("$TARBALLS"/stateforge-labs-"$unit"-[0-9]*.tgz)
    [ -e "${found[0]}" ] && [ "${#found[@]}" -eq 1 ] || { echo "publish-smoke: 3 — NOT COVERED: wanted one $unit tarball in $TARBALLS" >&2; exit 3; }
done

if [ -n "${RUNNER_TEMP:-}" ]; then scratch="$(mktemp -d -p "$RUNNER_TEMP")"; else scratch="$(mktemp -d)"; fi
trap 'rm -rf "$scratch"' EXIT
fail() { echo "publish-smoke: 1 — $*" >&2; exit 1; }
if git -C "$scratch" rev-parse --git-dir >/dev/null 2>&1; then fail "the install folder $scratch is inside a git repository"; fi

cat > "$scratch/as-json.mjs" <<'JS'
console.log(JSON.stringify(process.argv.slice(2)));
JS
cat > "$scratch/pin.mjs" <<'JS'
const names = ['session-ledger', 'session-ledger-sqlite', 'recap-view'];
const paths = process.argv.slice(2);
const pinned = Object.fromEntries(names.map((name, i) => [`@stateforge-labs/${name}`, `file:${paths[i]}`]));
console.log(JSON.stringify({ name: 'publish-smoke', private: true, type: 'module', dependencies: pinned, overrides: pinned, devDependencies: { typescript: '6.0.3', '@types/bun': '1.4.4' } }, null, 2));
JS
cat > "$scratch/subpaths.mjs" <<'JS'
const manifest = JSON.parse(await Bun.stdin.text());
for (const key of Object.keys(manifest.exports)) console.log(key === '.' ? manifest.name : manifest.name + key.slice(1));
JS
cat > "$scratch/hygiene.mjs" <<'JS'
import { readFileSync } from 'node:fs';
const manifests = process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, 'utf8')));
const versions = new Map(manifests.map((manifest) => [manifest.name, manifest.version]));
let bad = 0;
const say = (message) => { console.error(message); bad++; };
for (const manifest of manifests) {
    for (const field of ['private', 'scripts', 'devDependencies', 'imports']) {
        if (field in manifest) say(`${manifest.name} still has ${field}`);
    }
    for (const key of Object.keys(manifest.exports ?? {})) {
        if (key === './testkit' || key.startsWith('./testkit/') || key.startsWith('./unstable/')) say(`${manifest.name} exports ${key}`);
    }
    for (const [name, range] of Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })) {
        if (String(range).startsWith('workspace:')) say(`${manifest.name} depends on ${name} at ${range}`);
        else if (versions.has(name) && !Bun.semver.satisfies(versions.get(name), range)) say(`${manifest.name} wants ${name} ${range}, the tarball is ${versions.get(name)}`);
    }
}
process.exit(bad === 0 ? 0 : 1);
JS
mkdir -p "$scratch/manifests"
for unit in "${NAMES[@]}"; do tar -xzOf "$(tarball_of "$unit")" package/package.json > "$scratch/manifests/$unit.json" || fail "cannot read the manifest of the $unit tarball"; done
bun "$scratch/hygiene.mjs" "$scratch"/manifests/*.json || fail "a staged manifest is not publishable"
for unit in "${NAMES[@]}"; do
    stray="$(tar -tzf "$(tarball_of "$unit")" | grep -v -E '^package/(package\.json|README\.md|LICENSE|dist/.*)?$')" || true
    [ -z "$stray" ] || fail "the $unit tarball holds files outside dist: $stray"
done
pin="$(bun "$scratch/pin.mjs" "$(tarball_of session-ledger)" "$(tarball_of session-ledger-sqlite)" "$(tarball_of recap-view)")" || fail "could not write the smoke package.json"
printf '%s\n' "$pin" > "$scratch/package.json"
(cd "$scratch" && bun install >install.log 2>&1) || { cat "$scratch/install.log" >&2; fail "bun install of the three tarballs failed"; }

subpaths() {
    local tarball="$1"
    tar -xzOf "$tarball" package/package.json | bun "$scratch/subpaths.mjs"
}
all=(); core=()
for unit in "${NAMES[@]}"; do
    while IFS= read -r spec; do
        all+=("$spec")
        [ "$unit" != session-ledger ] || core+=("$spec")
    done < <(subpaths "$(tarball_of "$unit")")
done
[ "${#all[@]}" -gt 0 ] || fail "the tarballs publish no subpath"

cat > "$scratch/check.mjs" <<'JS'
const [wanted, refused] = [JSON.parse(process.argv[2]), JSON.parse(process.argv[3])];
let bad = 0;
for (const spec of wanted) {
    try {
        const namespace = await import(spec);
        if (Object.keys(namespace).length === 0) {
            console.error(`empty namespace: ${spec}`);
            bad++;
        }
    } catch (error) {
        console.error(`cannot import ${spec}: ${error.message}`);
        bad++;
    }
}
for (const spec of refused) {
    try {
        await import(spec);
        console.error(`should be refused but imported: ${spec}`);
        bad++;
    } catch (error) {
        const resolution = error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || /not (exported|defined)|cannot find package/i.test(error.message);
        if (!resolution) {
            console.error(`refused for the wrong reason: ${spec}: ${error.message}`);
            bad++;
        }
    }
}
process.exit(bad === 0 ? 0 : 1);
JS
as_json() { bun "$scratch/as-json.mjs" "$@"; }
refused="$(as_json @stateforge-labs/session-ledger/testkit @stateforge-labs/session-ledger-sqlite/testkit @stateforge-labs/recap-view/testkit @stateforge-labs/recap-view/unstable/x @stateforge-labs/session-ledger-sqlite/unstable/x @stateforge-labs/session-ledger/src/index.ts)"
(cd "$scratch" && bun check.mjs "$(as_json "${all[@]}")" "$refused") || fail "under Bun, an import or a refusal went wrong"
(cd "$scratch" && node check.mjs "$(as_json "${core[@]}")" "$(as_json @stateforge-labs/session-ledger/testkit @stateforge-labs/session-ledger/src/index.ts)") || fail "under Node, an import or a refusal went wrong"

cp "$HERE/publish-smoke/uses.ts" "$scratch/uses.ts"
cat > "$scratch/tsconfig.json" <<'JSON'
{ "compilerOptions": { "module": "nodenext", "moduleResolution": "nodenext", "target": "es2023", "strict": true, "noEmit": true, "types": ["bun"] }, "files": ["uses.ts"] }
JSON
(cd "$scratch" && node_modules/.bin/tsc -p tsconfig.json) || fail "the type-check of a file using the public types failed"
echo "publish-smoke: ${#all[@]} subpath(s) import under Bun, ${#core[@]} under Node, testkit and unstable are refused, the public types check"
exit 0
