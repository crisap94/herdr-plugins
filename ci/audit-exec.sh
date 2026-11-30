#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node="${CI_NODE_INDEX:-1}"
total="${CI_NODE_TOTAL:-1}"
traces="$root/traces-$node"
mkdir -p "$traces"
: > "$root/manifest-$node.tsv"
: > "$root/bun-$node.log"
export BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
status=0
index=0
cd "$root/tab-recap" || exit 1
while IFS= read -r file; do
    index=$((index + 1))
    [ $(((index - 1) % total + 1)) -eq "$node" ] || continue
    trace="$traces/$index.log"
    strace -f --seccomp-bpf -qq -z -e trace=execve -o "$trace" bun test --timeout "${TEST_TIMEOUT_MS:-30000}" --isolate "./$file" >> "$root/bun-$node.log" 2>&1 || status=1
    printf 'tab-recap/%s\t%s\n' "$file" "$trace" >> "$root/manifest-$node.tsv"
done < <(find test -name '*.test.ts' -not -path '*/node_modules/*' | LC_ALL=C sort)
cat "$traces"/*.log > "$root/execve-$node.log" 2>/dev/null || true
bun "$root/ci/audit-exec-summary.ts" "$root/manifest-$node.tsv" | tee "$root/execve-summary-$node.txt"
exit "$status"
