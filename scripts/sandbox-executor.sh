#!/usr/bin/env bash
# sandbox-executor.sh — build (or inspect) the hub-executor image the sandbox hub
# needs for `command` subscribers (task T5.1).
#
# The sandbox hub (infra/sandbox/docker-compose.yml) runs every `command` delivery
# in a disposable container of the image named by HUB_EXECUTOR_IMAGE. That image is
# built from the media-stack checkout's executor/ directory, so this script only
# wraps `docker build` + a listing of the commands actually baked into the image.
#
#   ./scripts/sandbox-executor.sh            # build (default)
#   ./scripts/sandbox-executor.sh build      # same
#   ./scripts/sandbox-executor.sh ls         # print the commands inside the image
#
# Env: MEDIA_STACK_DIR (default $HOME/projects/media-stack), HUB_EXECUTOR_IMAGE
#      (default hub-executor:local). Idempotent and cwd-independent: run it from
#      anywhere, the paths are resolved from this file.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
DEFAULT_MEDIA_STACK_DIR="$HOME/projects/media-stack"
MEDIA_STACK_DIR="${MEDIA_STACK_DIR:-$DEFAULT_MEDIA_STACK_DIR}"
IMAGE="${HUB_EXECUTOR_IMAGE:-hub-executor:local}"
ACTION="${1:-build}"

log() { printf '[sandbox-executor] %s\n' "$*"; }
die() { printf '[sandbox-executor] ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
	cat <<USAGE
usage: $(basename "$0") [build|ls]

  build  build \$MEDIA_STACK_DIR/executor as \$HUB_EXECUTOR_IMAGE (default)
  ls     list the commands baked into the image (what the hub can dispatch)

env: MEDIA_STACK_DIR (default $DEFAULT_MEDIA_STACK_DIR)
     HUB_EXECUTOR_IMAGE (default hub-executor:local)
USAGE
}

require_media_stack() {
	[ -d "$MEDIA_STACK_DIR/executor" ] ||
		die "no executor/ under MEDIA_STACK_DIR=$MEDIA_STACK_DIR (point MEDIA_STACK_DIR at the media-stack checkout)"
	[ -f "$MEDIA_STACK_DIR/executor/Dockerfile" ] ||
		die "missing $MEDIA_STACK_DIR/executor/Dockerfile"
}

require_image() {
	docker image inspect "$IMAGE" >/dev/null 2>&1 ||
		die "image $IMAGE does not exist — run '$0 build' first"
}

case "$ACTION" in
build)
	require_media_stack
	log "building $IMAGE from $MEDIA_STACK_DIR/executor"
	docker build -t "$IMAGE" "$MEDIA_STACK_DIR/executor"
	log "done: $IMAGE (hub picks it up on the next delivery; no restart needed)"
	;;
ls)
	require_image
	# runner.py resolves the command name into /scripts and, on an unknown name,
	# prints the allowlist. Passing a name that never exists is the supported way
	# to ask the image what it can run — the same resolution path the hub uses.
	log "commands in $IMAGE (EVENT_HUB_SCRIPTS_DIR=/scripts):"
	set +e
	docker run --rm --entrypoint python3 \
		-e EVENT_HUB_SCRIPTS_DIR=/scripts \
		"$IMAGE" /runner.py __list__ 2>&1 | sed 's/^/  /'
	set -e
	;;
-h | --help | help)
	usage
	;;
*)
	usage >&2
	exit 2
	;;
esac
