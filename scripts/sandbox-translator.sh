#!/usr/bin/env bash
# sandbox-translator.sh — build (or inspect) the subtitle translator executor image the sandbox
# stack runs (stateless: the AniDeck control plane submits `POST /jobs` and the player's live
# cues arrive through AniDeck's `/api/v1/translator/cues`; task T13.3 / translation control plane).
#
# The sandbox compose declares the service by tag (`TRANSLATOR_IMAGE`, default
# `translator:latest`) and never by a cross-repo build context, because that Dockerfile
# downloads the Argos en->pb model and lives in the media-stack checkout. This script is the
# same pattern scripts/sandbox-executor.sh already uses for the executor: one command builds
# the image from $MEDIA_STACK_DIR, no host install.
#
#   ./scripts/sandbox-translator.sh          # build (default; no-op when the tag exists)
#   ./scripts/sandbox-translator.sh build    # build even if the tag exists
#   ./scripts/sandbox-translator.sh status   # print the image and its label
#
# Env: MEDIA_STACK_DIR (default $HOME/projects/media-stack), TRANSLATOR_IMAGE
#      (default translator:latest). Idempotent and cwd-independent.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEFAULT_MEDIA_STACK_DIR="$HOME/projects/media-stack"
MEDIA_STACK_DIR="${MEDIA_STACK_DIR:-$DEFAULT_MEDIA_STACK_DIR}"
IMAGE="${TRANSLATOR_IMAGE:-translator:latest}"
ACTION="${1:-auto}"

log() { printf '[sandbox-translator] %s\n' "$*"; }
die() { printf '[sandbox-translator] ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
	cat <<USAGE
usage: $(basename "$0") [build|auto|status]

  auto    build only when $IMAGE does not exist (default)
  build   always rebuild from \$MEDIA_STACK_DIR/translator
  status  print the image, its size and creation date

env: MEDIA_STACK_DIR (default $DEFAULT_MEDIA_STACK_DIR)
     TRANSLATOR_IMAGE (default translator:latest)
USAGE
}

require_media_stack() {
	[ -f "$MEDIA_STACK_DIR/translator/Dockerfile" ] ||
		die "missing $MEDIA_STACK_DIR/translator/Dockerfile (point MEDIA_STACK_DIR at the media-stack checkout)"
}

build() {
	require_media_stack
	log "building $IMAGE from $MEDIA_STACK_DIR (context: repo root, dockerfile: translator/Dockerfile)"
	# The Dockerfile copies scripts/translate-episode.sh and translator/app.py, so the context
	# has to be the repo root — the same context prod uses (docker-compose.jellyfin.yml).
	docker build -t "$IMAGE" -f "$MEDIA_STACK_DIR/translator/Dockerfile" "$MEDIA_STACK_DIR"
	# The build ends on a smoke test that translates a real sentence; a broken engine fails the
	# build instead of shipping.
	log "done: $IMAGE (the sandbox stack picks it up on the next container recreate)"
}

case "$ACTION" in
build)
	build
	;;
auto)
	if docker image inspect "$IMAGE" >/dev/null 2>&1; then
		log "$IMAGE already present — skipping the build (use 'build' to force it)"
	else
		build
	fi
	;;
status)
	docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE does not exist — run '$0 build'"
	docker image inspect "$IMAGE" \
		--format '{{.RepoTags}} created={{.Created}} size={{.Size}}'
	;;
-h | --help | help)
	usage
	;;
*)
	usage >&2
	exit 2
	;;
esac
