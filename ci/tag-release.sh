#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${PLUGIN_DIR:-$HERE/../tab-recap}"
unit=""
if [ ! -f "$dir/herdr-plugin.toml" ] && [ -f "$dir/package.json" ]; then
    unit="$(bash "$HERE/unit-dir.sh" --id "$dir")" || exit 3
    changelog="${CHANGELOG:-$(git -C "$dir" rev-parse --show-toplevel)/CHANGELOG.md}"
else
    changelog="${CHANGELOG:-$dir/../CHANGELOG.md}"
fi
[ -n "${RELEASE_TOKEN:-}" ] && [ -n "${CI_API_V4_URL:-}" ] && [ -n "${CI_PROJECT_ID:-}" ] && [ -n "${CI_COMMIT_SHA:-}" ] \
    || { echo "tag-release: 3 — NOT COVERED: RELEASE_TOKEN, CI_API_V4_URL, CI_PROJECT_ID or CI_COMMIT_SHA is not set" >&2; exit 3; }
if [ -n "$unit" ]; then
    [ -f "$changelog" ] || { echo "tag-release: 3 — NOT COVERED: no manifest or changelog" >&2; exit 3; }
    plugin="$unit"
    version="$(bun -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version ?? "")' "$dir/package.json")"
else
    [ -f "$dir/herdr-plugin.toml" ] && [ -f "$changelog" ] || { echo "tag-release: 3 — NOT COVERED: no manifest or changelog" >&2; exit 3; }
    plugin="$(sed -nE 's/^id = "([^"]+)".*/\1/p' "$dir/herdr-plugin.toml" | head -n 1)"
    version="$(sed -nE 's/^version = "([^"]+)".*/\1/p' "$dir/herdr-plugin.toml" | head -n 1)"
fi
[ -n "$plugin" ] && [ -n "$version" ] || { echo "tag-release: 3 — NOT COVERED: no id/version in the manifest" >&2; exit 3; }
tag="$plugin-v$version"
body="$(mktemp)"
notes="$(mktemp)"
trap 'rm -f "$body" "$notes"' EXIT
api() { "${CURL:-curl}" -s -o "$body" -w '%{http_code}' -H "PRIVATE-TOKEN: $RELEASE_TOKEN" "$@"; }
exists() { api "$CI_API_V4_URL/projects/$CI_PROJECT_ID/repository/tags/$tag"; }

escaped="${version//./\\.}"
grep -qE "^### \\[$escaped\\] — [0-9]{4}-[0-9]{2}-[0-9]{2}\$" "$changelog" \
    || { echo "no dated changelog section for $version: not a release, nothing to tag"; exit 0; }
case "$(exists)" in
    200) echo "$tag exists already: nothing to tag"; exit 0 ;;
    404) ;;
    *) echo "tag-release: 3 — NOT COVERED: asking whether $tag exists did not answer 200 or 404" >&2; exit 3 ;;
esac

num='(0|[1-9][0-9]*)'
by_version() { sort -t. -k1,1n -k2,2n -k3,3n; }
newest="$(git -C "$dir" tag -l "$plugin-v*" | grep -xE "$plugin-v$num\\.$num\\.$num" | sed "s/^$plugin-v//" | by_version | tail -n 1)"
if [ -n "$newest" ] && [ "$(printf '%s\n%s\n' "$newest" "$version" | by_version | tail -n 1)" != "$version" ]; then
    echo "tag-release: 1 — $version is not greater than the newest release $newest: no tag (fix the version with a new release)" >&2
    exit 1
fi
versions="$(PLUGIN_DIR="$dir" bash "$HERE/check-version.sh" 2>&1)" \
    || { echo "tag-release: 1 — the manifest and package.json do not agree on $version: no tag ($(printf '%s' "$versions" | head -n 1))" >&2; exit 1; }
grep -q "^\\[$escaped\\]: " "$changelog" \
    || { echo "tag-release: 1 — CHANGELOG has no '[$version]: …' link reference: no tag" >&2; exit 1; }
CHANGELOG="$changelog" bash "$HERE/release-notes.sh" "$plugin" "$version" >/dev/null 2>&1 \
    || { echo "tag-release: 1 — the CHANGELOG section for $version is missing or empty: no tag" >&2; exit 1; }

if [ -n "$unit" ]; then
    by_package="$(git -C "$dir" log -1 --format=%H "$CI_COMMIT_SHA" -- package.json)"
    by_changelog="$(git -C "$dir" log -1 --format=%H "$CI_COMMIT_SHA" -G "^\\[$escaped\\]: .*$plugin-v" -- "$changelog")"
    commit="$by_package"
    if [ -n "$by_package" ] && [ -n "$by_changelog" ] && git -C "$dir" merge-base --is-ancestor "$by_package" "$by_changelog"; then commit="$by_changelog"; fi
else
    commit="$(git -C "$dir" log -1 --format=%H "$CI_COMMIT_SHA" -- herdr-plugin.toml ../CHANGELOG.md)"
fi
[ -n "$commit" ] || { echo "tag-release: 3 — NOT COVERED: no commit that set version $version in the manifest (is the history shallow?)" >&2; exit 3; }
if [ -n "$newest" ]; then
    next_release() { if [ -n "${NEXT_RELEASE:-}" ]; then "$NEXT_RELEASE" "$@"; else bun "$HERE/next-release.ts" "$@"; fi; }
    computed="$(GITLAB_TOKEN="$RELEASE_TOKEN" PLUGIN="$plugin" next_release --previous "$plugin-v$newest" --to "$commit")" \
        || { echo "tag-release: 3 — NOT COVERED: could not work out which merge requests the release should list (an unlabelled merge request in the range? label it, then run the pipeline on main again)" >&2; exit 3; }
    computed_version="$(printf '%s' "$computed" | bun -e 'const j = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(j.version === null || j.version === undefined ? "" : String(j.version));')" \
        || { echo "tag-release: 3 — NOT COVERED: could not read the version the merge requests call for" >&2; exit 3; }
    if [ "$computed_version" != "$version" ]; then
        echo "tag-release: 1 — the merge requests merged call for ${computed_version:-no release} but the manifest says $version: no tag (fix the version in a normal merge request: the manifest, package.json, the CHANGELOG heading and its link; or tag by hand if no release is due after all)" >&2
        exit 1
    fi
    CHANGELOG="$changelog" bash "$HERE/release-notes.sh" "$plugin" "$version" > "$notes" 2>/dev/null
    missing="$(printf '%s' "$computed" | bun -e 'const fs = require("fs"); const j = JSON.parse(fs.readFileSync(0, "utf8")); const notes = fs.readFileSync(process.argv[1], "utf8"); const ids = [...String(j.section ?? "").matchAll(/\(!(\d+)\)/g)].map((m) => m[1]); process.stdout.write(ids.filter((id) => !notes.includes("(!" + id + ")")).map((id) => "!" + id).join(" "));' "$notes")" \
        || { echo "tag-release: 3 — NOT COVERED: could not compare the changelog section with the merge requests" >&2; exit 3; }
    if [ -n "$missing" ]; then
        echo "tag-release: 1 — the changelog section for $version lacks $missing, merged or relabelled since the changelog was written: no tag (add their lines to CHANGELOG.md in a normal merge request, or fix the version, and the next pipeline on main tags it)" >&2
        exit 1
    fi
fi
code="$(api --request POST --data-urlencode "tag_name=$tag" --data-urlencode "ref=$commit" \
    --data-urlencode "message=$plugin $version" "$CI_API_V4_URL/projects/$CI_PROJECT_ID/repository/tags")"
if [ "$code" != "201" ]; then
    [ "$(exists)" = "200" ] && { echo "$tag was created meanwhile: nothing to tag"; exit 0; }
    echo "tag-release: 3 — creating $tag answered HTTP $code (create it by hand at $commit)" >&2
    exit 3
fi
echo "tagged $tag at $commit"
