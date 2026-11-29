#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mode=dir
case "${1:-}" in --id) mode=id; shift ;; --needs) mode=needs; shift ;; esac
arg="${1:-}"
[ -n "$arg" ] || { echo "usage: unit-dir.sh <id> | unit-dir.sh --id <dir> | unit-dir.sh --needs <id>" >&2; exit 2; }
units="${UNITS_JSON:-$HERE/units.json}"
command -v bun >/dev/null || { echo "unit-dir: 3 — NOT COVERED: no bun" >&2; exit 3; }
[ -f "$units" ] || { echo "unit-dir: 3 — NOT COVERED: no $units" >&2; exit 3; }
bun -e 'const units = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const [mode, arg] = process.argv.slice(2); const key = mode === "id" ? arg.split("/").filter(Boolean).pop() ?? "" : arg; if (mode === "dir" && key === "tab-recap") { console.log("tab-recap"); process.exit(0); } if (!Object.hasOwn(units, key)) { process.exit(1); } console.log(mode === "id" ? key : mode === "needs" ? units[key].needs.join("\n") : units[key].dir);' "$units" "$mode" "$arg" \
    || { echo "unit-dir: 3 — NOT COVERED: '$arg' is not a unit in $units" >&2; exit 3; }
