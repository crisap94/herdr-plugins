#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
TEST_RUNNER_FLAGS=()
limits="$(pwd)"
while [ "$limits" != "/" ] && [ ! -f "$limits/ci/lib/host-limits.sh" ]; do limits="$(dirname "$limits")"; done
if [ -f "$limits/ci/lib/host-limits.sh" ]; then . "$limits/ci/lib/host-limits.sh"; fi
if [ "${CI_NODE_TOTAL:-1}" -gt 1 ]; then TEST_RUNNER_FLAGS+=("--shard=$CI_NODE_INDEX/$CI_NODE_TOTAL" "--timings=timings-$CI_NODE_INDEX.json" "--timings=gates/test-timings.json" "--update-timings"); fi
export BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
bun test --timeout "${TEST_TIMEOUT_MS:-30000}" --isolate ${TEST_RUNNER_FLAGS[@]+"${TEST_RUNNER_FLAGS[@]}"} test/
