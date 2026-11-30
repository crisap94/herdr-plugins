#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 3
case "${1:-}" in
    lint) ;;
    test) exec bun test ci/test ;;
    *) echo "usage: bash ci/gates/run.sh lint|test" >&2; exit 3 ;;
esac
tsgolint="$(ls -d "$(pwd)"/node_modules/@oxlint-tsgolint/*/tsgolint 2>/dev/null | head -n 1)"
[ -z "$tsgolint" ] || export OXLINT_TSGOLINT_PATH="$tsgolint"
[ -x node_modules/.bin/oxlint ] || { echo "root lint: 3 — NOT COVERED: run 'bun install' at the repository root" >&2; exit 3; }

failures=0
gate() {
    name="$1"
    shift
    echo "$name:"
    if "$@" 2>&1 | sed 's/^/  /'; then echo "  ok    $name"; else echo "  FAIL  $name"; failures=$((failures + 1)); fi
}

gate "oxlint (type-aware, over ci/: the house rules)" bun --bun node_modules/.bin/oxlint --type-aware ci
gate "the root linter bites (a seeded rule violation and a seeded floating promise fail oxlint)" bash ci/test/bite/lint-bite.sh

publish_bite() {
    bash ci/publish-bite.sh
    status=$?
    [ "$status" -ne 3 ] || { echo "publish-bite: 3 — NOT COVERED here (it needs node, npm and the registry): publish:dry-run and publish.yml run it"; return 0; }
    return "$status"
}
gate "the publish chain bites (the real packages pack and install, and every seeded fault is refused)" publish_bite

release_bite() {
    echo "the release scripts bite (what is right passes, what is wrong fails):"
    if bash ci/release-bite.sh 2>&1 | sed 's/^/  /'; then echo "  ok    release notes, versions, MR labels, release rules"; else echo "  FAIL  a release script accepted what it must reject, or rejected what it must accept"; return 1; fi
}
release_bite || failures=$((failures + 1))

[ "$failures" -eq 0 ] && { echo "root lint: clean"; exit 0; }
echo "root lint: $failures finding(s)"; exit 1
