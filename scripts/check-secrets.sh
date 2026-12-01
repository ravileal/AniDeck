#!/usr/bin/env bash
# Committed-secret scan over the whole git history, through the official gitleaks image.
#
# Why history and not the working tree: a token deleted in the next commit is still in the
# object database and still valid until rotated. `--log-opts=--all` walks every ref, so a
# secret that only ever existed on a side branch is caught too.
#
# Why docker: the repo takes no new host dependency. The image is pinned by tag
# (GITLEAKS_IMAGE), so two machines run the same rule set; `latest` would make the gate
# change under us. The image is pulled on first run.
#
# Exit codes — the whole point of this script is that "cannot scan" is not "clean":
#   0  scanned, no findings                       (prints `SECRETS: CLEAN ...`)
#   1  scanned, at least one finding              (prints each finding, then `SECRETS: FOUND n`)
#   2  the scan could not run                     (no docker, daemon down, image/network
#      failure, gitleaks error, unreadable report, or a scan that walked 0 commits)
#
# The git-worktree trap: in a linked worktree `$REPO/.git` is a *file* holding
# `gitdir: …/.git/worktrees/<name>`. Mounting only the worktree into the container leaves
# that pointer dangling, and gitleaks then happily reports "0 commits scanned, no leaks
# found" — a green light for a scan that never happened. This script mounts the worktree and
# its common git dir at their real absolute paths, so git resolves inside the container
# exactly as it does outside, and it treats a 0-commit scan as exit 2.
#
# Usage:
#   bash scripts/check-secrets.sh                 # scan, print findings, exit per contract
#   SECRETS_SHOW_SECRETS=1 bash scripts/check-secrets.sh   # print the matched secret too
#   GITLEAKS_IMAGE=ghcr.io/gitleaks/gitleaks:v8.30.1 bash scripts/check-secrets.sh
#
# Environment:
#   GITLEAKS_IMAGE        image + tag to run (default ghcr.io/gitleaks/gitleaks:v8.30.1)
#   SECRETS_SHOW_SECRETS  any non-empty value un-redacts the matched secret in the output;
#                         leave it unset on CI, where logs are retained and shared
#   GITLEAKS_CONFIG       config file (default <repo>/.gitleaks.toml when it exists)
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

can_not_run() {
	printf 'SECRETS: ERROR %s\n' "$*" >&2
	printf 'SECRETS: ERROR the history was NOT scanned; this is not a pass\n' >&2
	exit 2
}

command -v docker >/dev/null 2>&1 ||
	can_not_run 'docker is not installed (gitleaks runs from its official image, not from the host)'
docker info >/dev/null 2>&1 || can_not_run 'the docker daemon is unreachable'

REPO_ROOT=$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null) ||
	can_not_run 'not inside a git repository'

# The common git dir is where the objects live. In a plain repo it is <root>/.git (already
# covered by mounting the root); in a linked worktree it is somewhere else entirely and has
# to be mounted at its own path, or the scan silently sees nothing.
GIT_COMMON=$(git -C "$REPO_ROOT" rev-parse --git-common-dir)
case "$GIT_COMMON" in
/*) ;;
*) GIT_COMMON="$REPO_ROOT/$GIT_COMMON" ;;
esac
GIT_COMMON=$(cd "$GIT_COMMON" && pwd -P)

GITLEAKS_IMAGE=${GITLEAKS_IMAGE:-ghcr.io/gitleaks/gitleaks:v8.30.1}
GITLEAKS_CONFIG=${GITLEAKS_CONFIG:-$REPO_ROOT/.gitleaks.toml}

TMP=$(mktemp -d)
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

mounts=(-v "$REPO_ROOT:$REPO_ROOT:ro")
case "$GIT_COMMON/" in
"$REPO_ROOT"/*) ;;
*) mounts+=(-v "$GIT_COMMON:$GIT_COMMON:ro") ;;
esac

gitleaks_args=(
	detect
	--source="$REPO_ROOT"
	--log-opts=--all
	--no-banner
	--no-color
	--exit-code=1
	--report-format=json
	--report-path=/report/gitleaks.json
)
if [ -f "$GITLEAKS_CONFIG" ]; then
	mounts+=(-v "$GITLEAKS_CONFIG:$GITLEAKS_CONFIG:ro")
	gitleaks_args+=(--config="$GITLEAKS_CONFIG")
fi
if [ -z "${SECRETS_SHOW_SECRETS:-}" ]; then
	gitleaks_args+=(--redact)
fi

set +e
docker run --rm \
	"${mounts[@]}" \
	-v "$TMP:/report" \
	-w "$REPO_ROOT" \
	-e GIT_CONFIG_COUNT=1 \
	-e GIT_CONFIG_KEY_0=safe.directory \
	-e GIT_CONFIG_VALUE_0='*' \
	"$GITLEAKS_IMAGE" "${gitleaks_args[@]}" \
	>"$TMP/stdout.log" 2>"$TMP/stderr.log"
rc=$?
set -e

# gitleaks colours its log even when stderr is a pipe, so strip ANSI before parsing and
# before echoing (a colourised log is unreadable in CI and breaks the commit count below).
ANSI=$(printf '\033')
strip_ansi() { sed -e "s/${ANSI}\\[[0-9;]*m//g"; }

strip_ansi <"$TMP/stderr.log" | sed -e 's/^[0-9][0-9]*:[0-9][0-9][AP]M //' -e 's/^ *//' >&2

commits=$(strip_ansi <"$TMP/stderr.log" |
	sed -n 's/.* \([0-9][0-9]*\) commits scanned.*/\1/p' | tail -1)
commits=${commits:-0}

if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ]; then
	can_not_run "gitleaks exited $rc (image pull, docker or gitleaks failure — see the log above)"
fi

report="$TMP/gitleaks.json"
if [ ! -s "$report" ]; then
	can_not_run 'gitleaks wrote no report, so its verdict cannot be trusted'
fi

if [ "$commits" -eq 0 ]; then
	can_not_run 'the scan walked 0 commits — a worktree/ref problem, not an empty history'
fi

# A shallow clone (the CI default) holds only the fetched depth. The scan is still worth
# running, but "clean" over 1 commit must never look like "clean over the history".
if [ "$(git -C "$REPO_ROOT" rev-parse --is-shallow-repository 2>/dev/null || echo false)" = true ]; then
	printf 'SECRETS: WARNING shallow clone — only %s commits are present here; history before the clone depth was not scanned (git fetch --unshallow to check it)\n' \
		"$commits" >&2
fi

# The report is the source of truth for the verdict; the container exit code alone cannot
# tell "found something" from "died after starting". python3 renders it and is already a
# prerequisite of scripts/check-player-contract.sh, so it is not a new dependency here.
command -v python3 >/dev/null 2>&1 ||
	can_not_run 'python3 is not installed (it renders the findings from the gitleaks report)'

set +e
python3 - "$report" <<'PY'
import json
import sys

with open(sys.argv[1], encoding='utf-8') as handle:
    findings = json.load(handle)

for index, item in enumerate(findings, start=1):
    line = item.get('StartLine') or 0
    print(f"finding {index}/{len(findings)}")
    print(f"  rule:    {item.get('RuleID')}")
    print(f"  file:    {item.get('File')}:{line}")
    print(f"  commit:  {str(item.get('Commit'))[:12]}  ({item.get('Author')}, {str(item.get('Date'))[:10]})")
    print(f"  secret:  {item.get('Secret')}")
    print(f"  detail:  {str(item.get('Description') or '').strip()}")
    print()
PY
parse_rc=$?
set -e
if [ "$parse_rc" -ne 0 ]; then
	can_not_run 'the gitleaks report is not valid JSON'
fi

findings=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$report")

if [ "$findings" -eq 0 ]; then
	bytes=$(sed -n 's/.*scanned ~\([0-9][0-9]*\) bytes.*/\1/p' "$TMP/stderr.log" | tail -1)
	printf 'SECRETS: CLEAN %s commits scanned, %s bytes of history, 0 findings\n' \
		"$commits" "${bytes:-0}"
	exit 0
fi

printf 'SECRETS: FOUND %s finding(s) across %s commits — see above for rule, file and commit\n' \
	"$findings" "$commits"
printf 'SECRETS: a real credential there is compromised: rotate it, then rewrite history if needed\n' >&2
exit 1
