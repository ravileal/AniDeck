#!/usr/bin/env bash
# sandbox-executor.sh — build (or inspect) the hub-executor image the sandbox hub
# needs for `command` subscribers (task T5.1).
#
# The sandbox hub (infra/sandbox/docker-compose.yml) runs every `command` delivery
# in a disposable container of the image named by HUB_EXECUTOR_IMAGE. That image is
# built from the media-stack checkout's executor/ directory, and it carries NO script:
# the hub mounts a host directory read-only at /scripts, so a new command is a new
# file there and needs no rebuild. Build only when runner.py/Dockerfile change.
#
#   ./scripts/sandbox-executor.sh            # build (default)
#   ./scripts/sandbox-executor.sh build      # same
#   ./scripts/sandbox-executor.sh ls         # print the commands the current dir dispatches
#
# Env: MEDIA_STACK_DIR (default $HOME/projects/media-stack), HUB_EXECUTOR_IMAGE
#      (default hub-executor:local), HUB_SCRIPTS_DIR (overrides the default
#      $MEDIA_STACK_DIR/executor/scripts). Idempotent and cwd-independent: run it from
#      anywhere, the paths are resolved from this file.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
DEFAULT_MEDIA_STACK_DIR="$HOME/projects/media-stack"
MEDIA_STACK_DIR="${MEDIA_STACK_DIR:-$DEFAULT_MEDIA_STACK_DIR}"
HUB_SCRIPTS_DIR="${HUB_SCRIPTS_DIR:-$MEDIA_STACK_DIR/executor/scripts}"
IMAGE="${HUB_EXECUTOR_IMAGE:-hub-executor:local}"
ACTION="${1:-build}"

log() { printf '[sandbox-executor] %s\n' "$*"; }
die() { printf '[sandbox-executor] ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
	cat <<USAGE
usage: $(basename "$0") [build|ls]

  build  build \$MEDIA_STACK_DIR/executor as \$HUB_EXECUTOR_IMAGE (default)
  ls     list the commands the hub can dispatch from \$HUB_SCRIPTS_DIR

env: MEDIA_STACK_DIR (default $DEFAULT_MEDIA_STACK_DIR)
     HUB_EXECUTOR_IMAGE (default hub-executor:local)
     HUB_SCRIPTS_DIR (default $MEDIA_STACK_DIR/executor/scripts)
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
	log "building $IMAGE from $MEDIA_STACK_DIR/executor (the image carries no command)"
	docker build -t "$IMAGE" "$MEDIA_STACK_DIR/executor"
	log "done: $IMAGE (hub picks it up on the next delivery; no restart needed)"
	log "the commands themselves live in $HUB_SCRIPTS_DIR — new file = new command, no rebuild"
	;;
ls)
	require_image
	[ -d "$HUB_SCRIPTS_DIR" ] || die "commands dir $HUB_SCRIPTS_DIR does not exist (set HUB_SCRIPTS_DIR)"
	# `--list` prints the names the runner dispatches from the MOUNTED directory (bash, python or
	# node, decided by the file extension) — the same resolution path the hub uses, not a guess
	# over the file names, and the same bind mount the hub creates.
	log "commands in $HUB_SCRIPTS_DIR (mounted at /scripts in $IMAGE):"
	docker run --rm --entrypoint python3 -v "$HUB_SCRIPTS_DIR:/scripts:ro" \
		"$IMAGE" /runner.py --list | sed 's/^/  /'
	;;
-h | --help | help)
	usage
	;;
*)
	usage >&2
	exit 2
	;;
esac
